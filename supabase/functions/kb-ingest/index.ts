import { requireStaff, callerDomain } from '../_shared/auth.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

const MAX_FETCH_BYTES = 2_000_000; // ~2 MB of page source
const MAX_CONTENT_CHARS = 60_000;
const MAX_REDIRECTS = 5;
const ALLOWED_TYPES = new Set(['website', 'document', 'text']);

function blockedIpv4(a: number, b: number): boolean {
  return (
    a === 0 ||                              // 0.0.0.0/8 (loopback alias on Linux)
    a === 127 ||                            // 127.0.0.0/8
    a === 10 ||                             // 10.0.0.0/8
    (a === 100 && b >= 64 && b <= 127) ||   // 100.64.0.0/10 (CGNAT)
    (a === 172 && b >= 16 && b <= 31) ||    // 172.16.0.0/12
    (a === 192 && b === 168) ||             // 192.168.0.0/16
    (a === 169 && b === 254) ||             // 169.254.0.0/16 (link-local / metadata)
    a >= 224                                // multicast / reserved
  );
}

function ipv4Blocked(host: string): boolean | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null; // not a dotted-quad literal
  return blockedIpv4(Number(m[1]), Number(m[2]));
}

function ipv6Blocked(host: string): boolean {
  const h = host.toLowerCase();
  if (h === '::1' || h === '::') return true;
  if (h.startsWith('fe8') || h.startsWith('fe9') || h.startsWith('fea') || h.startsWith('feb')) return true; // fe80::/10
  if (h.startsWith('fc') || h.startsWith('fd')) return true; // fc00::/7
  // IPv4-mapped / -compatible / NAT64: ::ffff:a.b.c.d, ::ffff:hhhh:hhhh, ::a.b.c.d, 64:ff9b::…
  const dotted = h.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return ipv4Blocked(dotted[1]) !== false;
  const mapped = h.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/) || h.match(/^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    void lo;
    return blockedIpv4(hi >> 8, hi & 0xff);
  }
  return false;
}

// SSRF guard: only allow public http/https URLs — reject IP-literals in
// private/reserved ranges (incl. IPv4-mapped IPv6) and internal hostnames.
function blockedUrlReason(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'Invalid URL';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http/https URLs are allowed';
  if (u.username || u.password) return 'URLs with credentials are not allowed';
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return 'Invalid URL';
  if (
    host === 'localhost' || host.endsWith('.localhost') ||
    host === 'internal' || host.endsWith('.internal') || host.endsWith('.local')
  ) return 'Blocked hostname';
  if (host.includes(':')) return ipv6Blocked(host) ? 'Blocked IP address' : null;
  const v4 = ipv4Blocked(host);
  if (v4 === true) return 'Blocked IP address';
  // Bare integers / hex ("2130706433", "0x7f000001") are IPv4 in disguise.
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return 'Blocked IP address';
  return null;
}

// Resolve the hostname and reject it when any address is private/reserved, so a
// public-looking name that points at an internal address is refused too.
async function blockedByDns(raw: string): Promise<string | null> {
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
  if (host.includes(':') || ipv4Blocked(host) !== null) return null; // literal — already checked
  for (const kind of ['A', 'AAAA'] as const) {
    try {
      const addrs = await Deno.resolveDns(host, kind);
      for (const addr of addrs) {
        if (kind === 'A' ? ipv4Blocked(addr) !== false : ipv6Blocked(addr)) return 'Blocked hostname (resolves to a private address)';
      }
    } catch {
      // No record of this kind / resolver unavailable — the literal checks still apply.
    }
  }
  return null;
}

// Fetch following redirects by hand so every hop is re-validated.
async function safeFetch(startUrl: string): Promise<Response> {
  let current = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const blocked = blockedUrlReason(current) ?? await blockedByDns(current);
    if (blocked) throw new Error(hop === 0 ? blocked : `Redirect target not allowed: ${blocked}`);
    const res = await fetch(current, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; KnowledgeBot/1.0)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      try { await res.body?.cancel(); } catch { /* ignore */ }
      if (!location) throw new Error(`Redirect (${res.status}) with no location`);
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects');
}

// Read at most MAX_FETCH_BYTES of the body.
async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_FETCH_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  try { await reader.cancel(); } catch { /* ignore */ }
  const buf = new Uint8Array(Math.min(total, MAX_FETCH_BYTES));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.byteLength - off);
    buf.set(c.subarray(0, take), off);
    off += take;
    if (off >= buf.byteLength) break;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', copy: '©', reg: '®',
  trade: '™', bull: '•', middot: '·', times: '×', deg: '°',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
      try { return String.fromCodePoint(code); } catch { return ' '; }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function htmlToText(html: string): string {
  // Prefer the main content region when the page marks one.
  const main = html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ?? html.match(/<article\b[\s\S]*?<\/article>/i)?.[0];
  let body = main && main.length > 500 ? main : (html.match(/<body\b[\s\S]*<\/body>/i)?.[0] ?? html);
  body = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|nav|header|footer|form|select|button|dialog)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(body)
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const auth = await requireStaff(req, corsHeaders);
  if (!auth.ok) return auth.response;

  try {
    const { type, title, content, url, fileName, companyDomain: bodyDomain } = await req.json();

    // The company a user writes to is decided by their own sign-in, never by the
    // request body. Only service-role callers (no email) may name a domain.
    const companyDomain = callerDomain(auth) ||
      (auth.userId ? '' : String(bodyDomain ?? '').trim().toLowerCase());
    if (!companyDomain) return json({ error: 'Could not determine your company domain' }, 400);

    if (!ALLOWED_TYPES.has(type)) return json({ error: 'type must be website, document or text' }, 400);

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    let finalContent: string = typeof content === 'string' ? content : '';
    let finalTitle: string = typeof title === 'string' ? title.trim() : '';

    if (type === 'website') {
      if (!url || typeof url !== 'string') return json({ error: 'url is required for a website' }, 400);
      let res: Response;
      try {
        res = await safeFetch(url);
      } catch (e: any) {
        return json({ error: `Failed to fetch URL: ${e?.message || 'request failed'}` }, 400);
      }
      if (!res.ok) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        return json({ error: `The page returned an error (HTTP ${res.status}), so nothing was saved.` }, 400);
      }
      const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
      if (ctype && !/^(text\/|application\/(xhtml\+xml|xml|json))/.test(ctype)) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        return json({ error: `That URL is not a web page (${ctype.split(';')[0]}). Upload the file as a document instead.` }, 400);
      }
      let html: string;
      try {
        html = await readCapped(res);
      } catch (e: any) {
        return json({ error: `Failed to read the page: ${e?.message || 'read failed'}` }, 400);
      }

      if (!finalTitle) {
        const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        finalTitle = decodeEntities(titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim() || url;
      }
      finalContent = /^text\/plain/.test(ctype) ? html.trim() : htmlToText(html);
      if (finalContent.length < 200) {
        return json({
          error: 'Almost no readable text was found on that page (it may be built with JavaScript or need a login). Nothing was saved — try a different page or upload a document instead.',
        }, 422);
      }
    }

    // Postgres text cannot hold NUL (pdf.js emits it) — it made the insert fail.
    finalContent = finalContent.replace(/\u0000/g, '').trim().slice(0, MAX_CONTENT_CHARS);
    finalTitle = finalTitle.replace(/\u0000/g, '');
    if (!finalContent) return json({ error: 'No content to store' }, 400);

    const row = {
      company_domain: companyDomain,
      type,
      title: (finalTitle || 'Untitled').slice(0, 300),
      content: finalContent,
      url: type === 'website' ? url : null,
      file_name: typeof fileName === 'string' && fileName ? fileName.slice(0, 300) : null,
    };

    const res = await fetch(`${supabaseUrl}/rest/v1/compliance_kb_items`, {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(row),
    });

    const data = await res.json().catch(() => null);
    const item = Array.isArray(data) ? data[0] : data;
    if (!res.ok || !item?.id) {
      console.error('[kb-ingest] insert failed:', res.status, JSON.stringify(data)?.slice(0, 500));
      return json({ error: `Could not save to the knowledge base: ${data?.message || `HTTP ${res.status}`}` }, 500);
    }

    return json(item);
  } catch (err: any) {
    return json({ error: err?.message || 'Unexpected error' }, 500);
  }
});
