// compliance-drive — pushes Compliance (ISO) procedures and evidence into a
// Google Drive folder the service account can write to.
//
// Actions: check_folder, list_folder, upload.
//
// Auth: a signed-in portal user (or service role) via requireStaff. The source
// was previously deployed without being committed and only checked that an
// Authorization header existed, which the public anon key satisfies.

import { requireStaff, callerDomain } from "../_shared/auth.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const EVIDENCE_BUCKET = "compliance-evidence";
const MAX_BYTES = 50 * 1024 * 1024;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

// ── Google Service Account JWT (mirrors google-drive function) ────────────────
function pemToBytes(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const binary = atob(b64);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
function b64url(obj: object): string {
  return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
async function getGoogleAccessToken(email: string, privateKeyPem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: email,
    scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const sigInput = `${b64url(header)}.${b64url(claims)}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToBytes(privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBytes = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(sigInput),
  );
  const sig = btoa(String.fromCharCode(...new Uint8Array(sigBytes)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  const jwt = `${sigInput}.${sig}`;
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
  });
  const data = await resp.json();
  if (!data.access_token) throw new Error("Google auth failed");
  return data.access_token;
}

function escapeQ(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,}$/;

// ── Drive helpers ─────────────────────────────────────────────────────────────
async function driveCheckFolder(token: string, folderId: string): Promise<{ ok: boolean; name?: string; error?: string }> {
  const resp = await fetch(
    `https://www.googleapis.com/drive/v3/files/${folderId}?supportsAllDrives=true&fields=id,name,mimeType,trashed`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) return { ok: false, error: `Drive ${resp.status}` };
  const data = await resp.json();
  if (data.trashed) return { ok: false, error: "folder is trashed" };
  if (data.mimeType !== "application/vnd.google-apps.folder") return { ok: false, error: "id is not a folder" };
  return { ok: true, name: data.name };
}

type DriveFile = { id: string; name: string; mimeType: string; size?: string; webViewLink: string; modifiedTime?: string };

async function driveListInFolder(token: string, folderId: string): Promise<{ files: DriveFile[]; complete: boolean }> {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const files: DriveFile[] = [];
  let pageToken = "";
  for (let page = 0; page < 20; page++) {
    const resp = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,size,webViewLink,modifiedTime)&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives&pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!resp.ok) throw new Error(`Drive list failed: ${resp.status}`);
    const data = await resp.json();
    files.push(...((data.files ?? []) as DriveFile[]));
    pageToken = data.nextPageToken ?? "";
    if (!pageToken) return { files, complete: true };
  }
  return { files, complete: false };
}

async function driveFindByName(token: string, folderId: string, filename: string): Promise<string | null> {
  const q = encodeURIComponent(`'${folderId}' in parents and name='${escapeQ(filename)}' and trashed=false`);
  const resp = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!resp.ok) throw new Error(`Drive lookup failed: ${resp.status}`);
  const data = await resp.json();
  return (data.files?.[0]?.id as string | undefined) ?? null;
}

// Replace the CONTENT of an existing file. Nothing is deleted: Drive keeps the
// previous bytes as a revision, so a failed or mistaken sync is recoverable.
// (The old behaviour hard-deleted every same-named file in the folder BEFORE
// uploading, losing the only copy whenever the upload then failed.)
async function driveUpdateContent(token: string, fileId: string, mimeType: string, bytes: Uint8Array): Promise<{ id: string; webViewLink: string }> {
  const resp = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,webViewLink&supportsAllDrives=true`,
    {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": mimeType || "application/octet-stream" },
      body: bytes,
    },
  );
  const data = await resp.json();
  if (!resp.ok || !data.id) throw new Error(`Drive update failed: ${resp.status}`);
  return { id: data.id, webViewLink: data.webViewLink };
}

async function driveUploadMultipart(
  token: string,
  folderId: string,
  filename: string,
  mimeType: string,
  bytes: Uint8Array,
): Promise<{ id: string; webViewLink: string }> {
  const boundary = `drive_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata = JSON.stringify({ name: filename, parents: [folderId] });
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [
    enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`),
    enc.encode(`--${boundary}\r\nContent-Type: ${mimeType || "application/octet-stream"}\r\n\r\n`),
    bytes,
    enc.encode(`\r\n--${boundary}--`),
  ];
  const body = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let off = 0;
  for (const p of parts) { body.set(p, off); off += p.byteLength; }
  const resp = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink&supportsAllDrives=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  const data = await resp.json();
  if (!resp.ok || !data.id) throw new Error(`Drive upload failed: ${resp.status}`);
  return { id: data.id, webViewLink: data.webViewLink };
}

// The only URL this function will fetch on a caller's behalf: a signed URL for
// an object in the evidence bucket of THIS project, under the caller's own
// company-domain folder. Anything else would be a server-side request forgery.
function allowedEvidenceUrl(raw: string, domain: string): boolean {
  let u: URL;
  let base: URL;
  try {
    u = new URL(raw);
    base = new URL(Deno.env.get("SUPABASE_URL") ?? "");
  } catch { return false; }
  if (u.protocol !== "https:" || u.host !== base.host) return false;
  const prefix = `/storage/v1/object/sign/${EVIDENCE_BUCKET}/`;
  if (!u.pathname.startsWith(prefix)) return false;
  if (!domain) return true; // service-role caller
  let rest: string;
  try { rest = decodeURIComponent(u.pathname.slice(prefix.length)); } catch { return false; }
  return rest.startsWith(`${domain}/`) && !rest.includes("..");
}

// ── Handler ───────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });

  const auth = await requireStaff(req, cors);
  if (!auth.ok) return auth.response;
  const domain = callerDomain(auth);

  try {
    const { action, ...payload } = await req.json();

    const serviceEmail = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_EMAIL");
    const privateKeyPem = (Deno.env.get("GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY") ?? "").replace(/\\n/g, "\n");
    if (!serviceEmail || !privateKeyPem) return json({ error: "Google Drive not configured" }, 503);

    const folderId = String((payload as { folder_id?: string }).folder_id ?? "");
    if (!folderId) return json({ error: "folder_id required" }, 400);
    if (!DRIVE_ID_RE.test(folderId)) return json({ error: "folder_id is not a valid Drive id" }, 400);

    const gtoken = await getGoogleAccessToken(serviceEmail, privateKeyPem);

    // ── check_folder ─────────────────────────────────────────
    if (action === "check_folder") {
      const r = await driveCheckFolder(gtoken, folderId);
      if (!r.ok) return json({ ok: false, error: r.error }, 200);
      return json({ ok: true, folder_id: folderId, name: r.name, folder_url: `https://drive.google.com/drive/folders/${folderId}` });
    }

    // ── list_folder ──────────────────────────────────────────
    if (action === "list_folder") {
      const { files, complete } = await driveListInFolder(gtoken, folderId);
      return json({ folder_id: folderId, folder_url: `https://drive.google.com/drive/folders/${folderId}`, files, complete });
    }

    // ── upload ───────────────────────────────────────────────
    // Accepts EITHER file_url (evidence bucket signed URL) OR base64.
    // replace_existing=true updates a same-named file in place instead of
    // creating a duplicate.
    if (action === "upload") {
      const { filename, mime_type, file_url, base64, replace_existing } = payload as {
        filename: string; mime_type?: string;
        file_url?: string; base64?: string; replace_existing?: boolean;
      };
      if (!filename) return json({ error: "filename required" }, 400);
      const cleanName = String(filename).replace(/[\u0000-\u001f\\/]/g, "_").slice(0, 240);

      const folder = await driveCheckFolder(gtoken, folderId);
      if (!folder.ok) return json({ error: `Drive folder not usable: ${folder.error}` }, 400);

      let bytes: Uint8Array;
      let mime = mime_type || "";
      if (base64) {
        if (base64.length > MAX_BYTES * 1.4) return json({ error: "File too large" }, 413);
        const bin = atob(base64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } else if (file_url) {
        if (!allowedEvidenceUrl(file_url, domain)) {
          return json({ error: "file_url must be a signed URL for your company's compliance evidence" }, 400);
        }
        const fileResp = await fetch(file_url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
        if (!fileResp.ok) return json({ error: `Failed to fetch source: ${fileResp.status}` }, 502);
        bytes = new Uint8Array(await fileResp.arrayBuffer());
        if (!mime) mime = fileResp.headers.get("content-type") ?? "";
      } else {
        return json({ error: "either file_url or base64 required" }, 400);
      }
      if (bytes.byteLength === 0) return json({ error: "Source file is empty" }, 400);
      if (bytes.byteLength > MAX_BYTES) return json({ error: "File too large" }, 413);
      mime = mime || "application/octet-stream";

      const existingId = replace_existing ? await driveFindByName(gtoken, folderId, cleanName) : null;
      const driveFile = existingId
        ? await driveUpdateContent(gtoken, existingId, mime, bytes)
        : await driveUploadMultipart(gtoken, folderId, cleanName, mime, bytes);
      return json({ drive_file_id: driveFile.id, drive_file_url: driveFile.webViewLink, replaced: !!existingId });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[compliance-drive]", msg);
    return json({ error: msg }, 500);
  }
});
