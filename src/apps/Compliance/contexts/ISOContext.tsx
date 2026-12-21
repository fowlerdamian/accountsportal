import { createContext, useContext, useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, ReactNode } from 'react';
import { ISODocument, ISO_DOCUMENTS, ChatMessage, AuditResult, stampVersionRow } from '../lib/iso-documents';
import {
  CompanyProfile, CompanyOverrides,
  deriveCompanyProfile, profileSnapshot, PUSHABLE_FIELDS,
} from '../lib/company-profile';
import { supabase as portalSupabase } from '@portal/lib/supabase';
import { toast } from 'sonner';
import { useAuth as usePortalAuth } from '@portal/context/AuthContext';

const DOCS_KEY = 'compliance_documents';
const SIGNATURE_KEY = 'compliance_director_signature';
const OVERRIDES_KEY = 'compliance_company_overrides';
const LOGO_KEY = 'compliance_company_logo';
const AUDITED_KEY = 'compliance_audited_docs';
const FIELDS_AT_KEY = 'compliance_fields_at';
const DRIVE_KEY = 'compliance_drive_folder_id';
const SYNC_TOAST_ID = 'compliance-sync-error';
const STATE_DOMAIN_KEY = 'compliance_state_owner_domain';
const BACKUP_KEY_PREFIX = 'compliance_pre_sync_backup_';
const REMOTE_TABLE = 'compliance_app_state';

interface PushResult {
  docsScanned: number;
  docsUpdated: number;
  replacements: number;
}

interface ISOContextType {
  documents: ISODocument[];
  updateDocument: (id: string, updates: Partial<ISODocument>) => void;
  addMessage: (docId: string, message: ChatMessage) => void;
  getDocument: (id: string) => ISODocument | undefined;
  auditResults: AuditResult[] | null;
  setAuditResults: (results: AuditResult[] | null) => void;
  auditedDocIds: Set<string>;
  markDocAudited: (id: string) => void;
  approveDocument: (id: string, approvedBy: string) => void;
  completedCount: number;
  totalCount: number;
  companyProfile: CompanyProfile | null;
  directorSignature: string | null;
  setDirectorSignature: (dataUrl: string | null) => void;
  companyOverrides: CompanyOverrides;
  setCompanyOverrides: (overrides: CompanyOverrides) => void;
  companyLogo: string | null;
  setCompanyLogo: (dataUrl: string | null) => void;
  driveFolderId: string | null;
  setDriveFolderId: (id: string | null) => void;
  snapshotProfileFor: (docId: string) => void;
  /** Pass the overrides being saved in the same click — state has not committed yet. */
  pushProfileToDocuments: (overridesOverride?: CompanyOverrides) => PushResult;
  syncState: 'idle' | 'loading' | 'saving' | 'error';
  /** True once the initial remote load has settled (success or failure). Pages must
   *  not write system messages into documents before this, or they stamp an empty
   *  local copy as newer than the real remote one. */
  remoteReady: boolean;
}

const ISOContext = createContext<ISOContextType | undefined>(undefined);

// ───────── localStorage helpers ─────────
function loadDocuments(): ISODocument[] {
  try {
    const saved = localStorage.getItem(DOCS_KEY);
    if (saved) {
      const parsed: DocStateSlim[] = JSON.parse(saved);
      return ISO_DOCUMENTS.map((doc) => {
        const s = parsed.find((d) => d.id === doc.id);
        return s
          ? { ...doc, status: s.status as ISODocument['status'], progress: s.progress, messages: s.messages ?? [], generatedContent: s.generatedContent, profileSnapshot: s.profileSnapshot, approvedContent: s.approvedContent, approvedAt: s.approvedAt, approvedBy: s.approvedBy, version: s.version, updatedAt: s.updatedAt, rev: s.rev, relatedDocuments: s.relatedDocuments, auditedAt: s.auditedAt }
          : { ...doc, status: 'not_started' as const, progress: 0, messages: [] };
      });
    }
  } catch {}
  return ISO_DOCUMENTS.map((doc) => ({ ...doc, status: 'not_started' as const, progress: 0, messages: [] }));
}

function loadSignature(): string | null { try { return localStorage.getItem(SIGNATURE_KEY); } catch { return null; } }
function loadOverrides(): CompanyOverrides { try { const raw = localStorage.getItem(OVERRIDES_KEY); return raw ? JSON.parse(raw) : {}; } catch { return {}; } }
function loadLogo(): string | null { try { return localStorage.getItem(LOGO_KEY); } catch { return null; } }
function loadAuditedDocs(): Set<string> { try { const raw = localStorage.getItem(AUDITED_KEY); return new Set(raw ? JSON.parse(raw) : []); } catch { return new Set(); } }

function escapeRegex(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Serializable subset of doc state stored in Supabase + localStorage
type DocStateSlim = Pick<ISODocument, 'id' | 'status' | 'progress' | 'messages' | 'generatedContent' | 'profileSnapshot' | 'approvedContent' | 'approvedAt' | 'approvedBy' | 'version' | 'updatedAt' | 'rev' | 'relatedDocuments' | 'auditedAt'>;

const nowISO = () => new Date().toISOString();

interface SharedState {
  documents: DocStateSlim[];
  overrides: CompanyOverrides;
  logo: string | null;
  signature: string | null;
  driveFolderId?: string | null;
  /** When each non-document field was last set (ISO). Lets an edit or a REMOVAL
   *  win over an older value instead of "non-empty always wins". */
  fieldsAt?: FieldsAt;
}

type StampedField = 'overrides' | 'logo' | 'signature' | 'driveFolderId';
type FieldsAt = Partial<Record<StampedField, string>>;

function loadFieldsAt(): FieldsAt { try { const raw = localStorage.getItem(FIELDS_AT_KEY); return raw ? JSON.parse(raw) : {}; } catch { return {}; } }

function docsToSlim(documents: ISODocument[]): DocStateSlim[] {
  return documents.map((d) => ({
    id: d.id,
    status: d.status,
    progress: d.progress,
    messages: d.messages,
    generatedContent: d.generatedContent,
    profileSnapshot: d.profileSnapshot,
    approvedContent: d.approvedContent,
    approvedAt: d.approvedAt,
    approvedBy: d.approvedBy,
    version: d.version,
    updatedAt: d.updatedAt,
    rev: d.rev,
    relatedDocuments: d.relatedDocuments,
    auditedAt: d.auditedAt,
  }));
}

function slimToDocs(slim: DocStateSlim[] | undefined | null): ISODocument[] {
  const list = Array.isArray(slim) ? slim : [];
  return ISO_DOCUMENTS.map((doc) => {
    const s = list.find((d) => d.id === doc.id);
    return s
      ? { ...doc, status: s.status as ISODocument['status'], progress: s.progress ?? 0, messages: s.messages ?? [], generatedContent: s.generatedContent, profileSnapshot: s.profileSnapshot, approvedContent: s.approvedContent, approvedAt: s.approvedAt, approvedBy: s.approvedBy, version: s.version, updatedAt: s.updatedAt, rev: s.rev, relatedDocuments: s.relatedDocuments, auditedAt: s.auditedAt }
      : { ...doc, status: 'not_started' as const, progress: 0, messages: [] };
  });
}

// True iff the state has any user-entered content worth protecting.
function hasMeaningfulData(s: SharedState | null | undefined): boolean {
  if (!s) return false;
  if (s.signature && s.signature.length > 0) return true;
  if (s.logo && s.logo.length > 0) return true;
  if (s.driveFolderId && s.driveFolderId.length > 0) return true;
  if (s.overrides && Object.keys(s.overrides).length > 0) return true;
  if (Array.isArray(s.documents)) {
    for (const d of s.documents) {
      if (d.status && d.status !== 'not_started') return true;
      if (d.messages && d.messages.length > 0) return true;
      if (d.generatedContent && d.generatedContent.length > 0) return true;
    }
  }
  return false;
}

// Deep-equal that is stable under jsonb key reordering — Postgres jsonb does NOT
// preserve object key order, so a naive JSON.stringify comparison of local state
// vs a round-tripped remote row is effectively always false (breaking own-echo
// detection and causing redundant pushes). Sort keys recursively before comparing.
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify((v as Record<string, unknown>)[k])).join(',') + '}';
}
// Normalise through a JSON round-trip first: in-memory snapshots carry
// `key: undefined` entries (and possibly Dates) that the jsonb copy does not, so
// comparing raw values never matched and every realtime echo was re-pushed.
const jsonNormalise = (v: unknown) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const canonical = (v: unknown) => stableStringify(jsonNormalise(v));
function sameJson(a: unknown, b: unknown): boolean {
  try { return canonical(a) === canonical(b); } catch { return false; }
}

// ───────── Merge logic — never lose work ─────────
// Conflict resolution for one document id, in priority order:
//   1. CONTENT PRESERVATION — a version WITH generated content always beats an
//      empty/cleared one. We never drop a written document to a blank version.
//   2. RECENCY — otherwise the version with the newer `updatedAt` wins (newest
//      edit, even if it is SHORTER). This is what stops "revert to earlier".
//   3. LEGACY FALLBACK — for old records that predate `updatedAt`, fall back to
//      richness (status > messages > content length).
// Approval metadata + the newest sync stamp are always carried onto the winner.
const docHasContent = (d: DocStateSlim) => !!(d.generatedContent && d.generatedContent.length > 0);
const docRecency = (d: DocStateSlim) => (d.updatedAt ? Date.parse(d.updatedAt) || 0 : 0);

function pickRicherDoc(a: DocStateSlim | undefined, b: DocStateSlim | undefined): DocStateSlim | undefined {
  if (!a) return b;
  if (!b) return a;

  let winner: DocStateSlim;
  const aHas = docHasContent(a);
  const bHas = docHasContent(b);

  if (aHas !== bHas) {
    // (1) Never lose document content to a STALE empty/cleared copy — but a
    // stamped clear that is NEWER than the content side is an intentional
    // user action ("Reset" / "Edit Answers") and must win, or resets revert.
    const empty = aHas ? b : a;
    const full = aHas ? a : b;
    const intentionalClear = (empty.rev ?? 0) > 0 && docRecency(empty) > docRecency(full);
    winner = intentionalClear ? empty : full;
  } else {
    const ra = docRecency(a);
    const rb = docRecency(b);
    if (ra !== rb) {
      // (2) Newest edit wins — even if shorter.
      winner = ra > rb ? a : b;
    } else {
      // (3) Legacy / identical-timestamp fallback.
      const statusRank = (s: string | undefined) => s === 'complete' ? 2 : s === 'in_progress' ? 1 : 0;
      const sa = statusRank(a.status), sb = statusRank(b.status);
      const ma = a.messages?.length ?? 0, mb = b.messages?.length ?? 0;
      const la = a.generatedContent?.length ?? 0, lb = b.generatedContent?.length ?? 0;
      if (sa !== sb) winner = sa > sb ? a : b;
      else if (ma !== mb) winner = ma > mb ? a : b;
      else if (la !== lb) winner = la > lb ? a : b;
      // Deterministic tie-break (NOT "local first") so two clients merging the
      // same pair always pick the same winner and cannot ping-pong.
      else winner = canonical(a) >= canonical(b) ? a : b;
    }
  }

  // Preserve the most recent approval across both sides — approval can live on the
  // side that did NOT win the content/recency contest.
  const latestApproval =
    a.approvedAt && b.approvedAt ? (a.approvedAt >= b.approvedAt ? a : b)
    : a.approvedAt ? a : b.approvedAt ? b : (a.approvedContent ? a : b);
  // Carry the newest stamp so the merged doc reads as recent in later merges.
  const newerStamp = docRecency(a) >= docRecency(b) ? a : b;

  return {
    ...winner,
    approvedContent: latestApproval.approvedContent,
    approvedAt: latestApproval.approvedAt,
    approvedBy: latestApproval.approvedBy,
    version: latestApproval.version ?? winner.version,
    updatedAt: newerStamp.updatedAt ?? winner.updatedAt,
    rev: Math.max(a.rev ?? 0, b.rev ?? 0) || winner.rev,
    // "Audited" describes the content, so when both sides hold the same content
    // it survives whichever side wins the tie.
    auditedAt: winner.auditedAt ?? ((a.generatedContent ?? '') === (b.generatedContent ?? '') ? (a.auditedAt ?? b.auditedAt) : undefined),
  };
}

// Merge two SharedStates field-by-field. NEVER deletes data: for each doc id,
// take the side with more progress; for overrides, union (non-empty wins);
// for logo/signature, take whichever side has data.
function mergeStates(a: SharedState, b: SharedState): SharedState {
  const byId = new Map<string, DocStateSlim>();
  const collect = (list: DocStateSlim[] | undefined) => {
    if (!Array.isArray(list)) return;
    for (const d of list) {
      const existing = byId.get(d.id);
      const winner = pickRicherDoc(existing, d);
      if (winner) byId.set(d.id, winner);
    }
  };
  collect(a.documents);
  collect(b.documents);

  // Non-document fields: last writer wins by stamp, so edits AND removals
  // propagate. A stamped side beats an unstamped (legacy) side; with no stamps
  // at all fall back to the old "keep whatever has data" union.
  const at = (s: SharedState, f: StampedField) => { const t = s.fieldsAt?.[f]; return t ? Date.parse(t) || 0 : 0; };
  const fieldsAt: FieldsAt = {};
  function pick<T>(f: StampedField, av: T, bv: T, legacy: () => T): T {
    const ta = at(a, f), tb = at(b, f);
    if (!ta && !tb) return legacy();
    // Equal stamps: prefer the side that actually holds a value (a stamp can be
    // cached locally without its value, e.g. after a storage-quota failure),
    // then fall back to a deterministic order so both clients agree.
    const has = (v: unknown) => v != null && v !== '' && !(typeof v === 'object' && Object.keys(v as object).length === 0);
    const winner = ta !== tb ? (ta > tb ? a : b)
      : has(av) !== has(bv) ? (has(av) ? a : b)
      : (canonical(av) >= canonical(bv) ? a : b);
    fieldsAt[f] = winner.fieldsAt![f]!;
    return winner === a ? av : bv;
  }

  const overrides = pick<CompanyOverrides>('overrides', a.overrides ?? {}, b.overrides ?? {}, () => {
    const o: CompanyOverrides = { ...(a.overrides ?? {}) };
    for (const [k, v] of Object.entries(b.overrides ?? {})) {
      if (typeof v === 'string' && v.trim().length > 0 && !o[k as keyof CompanyOverrides]) (o as any)[k] = v;
    }
    return o;
  });
  const logo = pick<string | null>('logo', a.logo ?? null, b.logo ?? null, () => a.logo || b.logo || null);
  const signature = pick<string | null>('signature', a.signature ?? null, b.signature ?? null, () => a.signature || b.signature || null);
  const driveFolderId = pick<string | null>('driveFolderId', a.driveFolderId ?? null, b.driveFolderId ?? null, () => a.driveFolderId || b.driveFolderId || null);

  return { documents: Array.from(byId.values()), overrides, logo, signature, driveFolderId, fieldsAt };
}
// Snapshot the current local state to a timestamped backup key. Keeps the last 3,
// trims BEFORE writing (a full store used to throw before the trim ever ran and
// stay full forever), and leaves out the base64 logo/signature.
function backupLocal(state: SharedState, reason: string) {
  const backupKeys = () => Object.keys(localStorage).filter(k => k.startsWith(BACKUP_KEY_PREFIX)).sort();
  try {
    const keys = backupKeys();
    while (keys.length >= 3) { const stale = keys.shift(); if (stale) localStorage.removeItem(stale); }
    const key = `${BACKUP_KEY_PREFIX}${new Date().toISOString()}_${reason}`;
    const payload = JSON.stringify({ ...state, logo: null, signature: null });
    try {
      localStorage.setItem(key, payload);
    } catch {
      // Quota: drop every older backup and try once more.
      backupKeys().forEach(k => localStorage.removeItem(k));
      localStorage.setItem(key, payload);
    }
  } catch {}
}

// localStorage is global to the browser profile. If the cached Compliance state
// belongs to a different company domain than the signed-in user, back it up and
// clear it. Runs synchronously BEFORE the state initialisers read the cache.
function clearCacheIfOtherOwner(companyDomain: string): boolean {
  if (!companyDomain) return false;
  try {
    const owner = localStorage.getItem(STATE_DOMAIN_KEY);
    if (!owner || owner === companyDomain) { localStorage.setItem(STATE_DOMAIN_KEY, companyDomain); return false; }
    console.warn(`[Compliance] local state belongs to "${owner}" but user is "${companyDomain}" — resetting local cache`);
    let docs: DocStateSlim[] = [];
    try { docs = JSON.parse(localStorage.getItem(DOCS_KEY) || '[]'); } catch {}
    backupLocal({ documents: docs, overrides: loadOverrides(), logo: null, signature: null }, `owner_mismatch_${owner}`);
    [DOCS_KEY, OVERRIDES_KEY, LOGO_KEY, SIGNATURE_KEY, AUDITED_KEY, FIELDS_AT_KEY, DRIVE_KEY].forEach(k => localStorage.removeItem(k));
    localStorage.setItem(STATE_DOMAIN_KEY, companyDomain);
    return true;
  } catch { return false; }
}

// One-time migration: "audited" used to live only in this browser's localStorage.
function loadDocumentsWithLegacyAudit(): ISODocument[] {
  const docs = loadDocuments();
  const legacy = loadAuditedDocs();
  if (legacy.size === 0) return docs;
  // Migrate once: left in place, the old set would re-mark a document as
  // audited on every reload, even after its content changed.
  try { localStorage.removeItem(AUDITED_KEY); } catch {}
  return docs.map((d) => (legacy.has(d.id) && !d.auditedAt && d.generatedContent ? { ...d, auditedAt: d.updatedAt ?? nowISO() } : d));
}
export function ISOProvider({ children }: { children: ReactNode }) {
  const { user } = usePortalAuth();
  const companyDomain = (user?.email ?? '').split('@')[1]?.toLowerCase() ?? '';
  // Must be the first state hook: clears another company's cache before the
  // initialisers below read it.
  useState(() => clearCacheIfOtherOwner(companyDomain));
  const [documents, setDocuments] = useState<ISODocument[]>(loadDocumentsWithLegacyAudit);
  const [auditResults, setAuditResults] = useState<AuditResult[] | null>(null);
  const [fieldsAt, setFieldsAt] = useState<FieldsAt>(loadFieldsAt);
  const [remoteReady, setRemoteReady] = useState(false);
  const [writesEnabled, setWritesEnabled] = useState(false);
  const [directorSignature, setDirectorSignatureState] = useState<string | null>(loadSignature);
  const [companyOverrides, setCompanyOverridesState] = useState<CompanyOverrides>(loadOverrides);
  const [companyLogo, setCompanyLogoState] = useState<string | null>(loadLogo);
  // Cached like the other fields: its stamp is cached, so starting from null made
  // "null, stamped" beat the real remote value and unlinked the folder on reload.
  const [driveFolderId, setDriveFolderIdState] = useState<string | null>(() => { try { return localStorage.getItem(DRIVE_KEY); } catch { return null; } });
  const [loadNonce, setLoadNonce] = useState(0);
  const [brand, setBrand] = useState<any>(null);
  const [profileFullName, setProfileFullName] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<ISOContextType['syncState']>('idle');

  // ───────── refs for sync state ─────────
  const remoteLoadedRef = useRef(false);    // false until initial fetch succeeds
  const writesEnabledRef = useRef(false);   // false until we know it's safe to write
  const lastPushedRef = useRef<SharedState | null>(null); // dedupe own-echoes from realtime
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pushFailuresRef = useRef(0);

  // Latest local — exposed to realtime callback via ref so we read fresh values
  const latestRef = useRef<SharedState>({
    documents: docsToSlim(documents),
    overrides: companyOverrides,
    logo: companyLogo,
    signature: directorSignature,
    driveFolderId,
    fieldsAt,
  });

  // Layout effect (not passive) so latestRef is current the instant a render
  // commits — before any incoming realtime websocket message can read it and
  // merge against a stale snapshot of the user's in-progress edits.
  useLayoutEffect(() => {
    latestRef.current = {
      documents: docsToSlim(documents),
      overrides: companyOverrides,
      logo: companyLogo,
      signature: directorSignature,
      driveFolderId,
      fieldsAt,
    };
  }, [documents, companyOverrides, companyLogo, directorSignature, driveFolderId, fieldsAt]);

  const stampField = useCallback((f: StampedField) => {
    setFieldsAt((prev) => {
      const next = { ...prev, [f]: nowISO() };
      try { localStorage.setItem(FIELDS_AT_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  // ───────── localStorage caches (offline + first-load) ─────────
  // try/catch: this state (logos/signatures are base64, docs hold full chat
  // histories) can exceed the storage quota — a throw here would escape the
  // effect and unmount the whole app.
  useEffect(() => {
    try {
      localStorage.setItem(DOCS_KEY, JSON.stringify(docsToSlim(documents)));
    } catch (e) {
      console.warn('[Compliance] local cache write failed (quota?)', e);
    }
  }, [documents]);

  // ───────── Cross-tenant guard (account switch without a reload) ─────────
  // The first-render case is handled synchronously by clearCacheIfOtherOwner.
  const guardedDomainRef = useRef(companyDomain);
  useEffect(() => {
    if (!companyDomain || guardedDomainRef.current === companyDomain) {
      if (companyDomain) guardedDomainRef.current = companyDomain;
      return;
    }
    guardedDomainRef.current = companyDomain;
    if (!clearCacheIfOtherOwner(companyDomain)) return;
    const empty: SharedState = { documents: [], overrides: {}, logo: null, signature: null, driveFolderId: null, fieldsAt: {} };
    latestRef.current = empty;
    lastPushedRef.current = null;
    setDocuments(slimToDocs([]));
    setCompanyOverridesState({});
    setCompanyLogoState(null);
    setDirectorSignatureState(null);
    setDriveFolderIdState(null);
    setFieldsAt({});
  }, [companyDomain]);
  // ───────── Brand + profile lookup (read-only, portal-wide) ─────────
  useEffect(() => {
    let cancelled = false;
    const userEmail = user?.email ?? '';
    const userId = (user as any)?.id as string | undefined;

    (async () => {
      const domain = userEmail.split('@')[1]?.toLowerCase();
      const [{ data: brandRows }, { data: profileRow }] = await Promise.all([
        domain
          ? portalSupabase.from('brands').select('name, domain, logo_url, support_phone, support_email').ilike('domain', `%${domain}%`).limit(1)
          : Promise.resolve({ data: null as any }),
        userId
          ? portalSupabase.from('profiles').select('full_name').eq('id', userId).maybeSingle()
          : Promise.resolve({ data: null as any }),
      ]);
      if (cancelled) return;
      setBrand(brandRows && brandRows[0] ? brandRows[0] : null);
      setProfileFullName((profileRow as any)?.full_name ?? null);
    })();

    return () => { cancelled = true; };
  }, [user?.email, (user as any)?.id]);

  // Replace local state with remote. Always backs up local first.
  const applyRemoteState = useCallback((next: SharedState, reason: string) => {
    backupLocal(latestRef.current, `before_${reason}`);

    // HARD GUARD (independent of the merge): never let an apply blank out a
    // document that currently has content locally. If `next` would drop content
    // for an id we still hold, keep the local content. Last line of defence.
    const localById = new Map((latestRef.current.documents ?? []).map((d) => [d.id, d]));
    const guardedDocs = (next.documents ?? []).map((d) => {
      const local = localById.get(d.id);
      const incomingIsIntentionalClear = (d.rev ?? 0) > 0 && docRecency(d) > docRecency(local ?? d);
      if (local && docHasContent(local) && !docHasContent(d) && !incomingIsIntentionalClear) {
        console.warn(`[Compliance] sync guard: kept local content for "${d.id}" (${reason} would have blanked it)`);
        return {
          ...d,
          status: local.status,
          progress: local.progress,
          messages: local.messages,
          generatedContent: local.generatedContent,
          profileSnapshot: local.profileSnapshot,
          version: local.version,
          updatedAt: local.updatedAt,
          rev: local.rev,
          auditedAt: local.auditedAt,
        } as DocStateSlim;
      }
      return d;
    });
    const docs = guardedDocs;

    setDocuments(slimToDocs(docs));
    setCompanyOverridesState(next.overrides ?? {});
    setCompanyLogoState(next.logo ?? null);
    setDirectorSignatureState(next.signature ?? null);
    setDriveFolderIdState(next.driveFolderId ?? null);
    setFieldsAt(next.fieldsAt ?? {});
    // Keep the ref in step immediately so a second realtime event arriving
    // before the re-render merges against what we just applied.
    latestRef.current = { ...next, documents: docs };
    try {
      localStorage.setItem(FIELDS_AT_KEY, JSON.stringify(next.fieldsAt ?? {}));
      if (next.driveFolderId) localStorage.setItem(DRIVE_KEY, next.driveFolderId); else localStorage.removeItem(DRIVE_KEY);
      localStorage.setItem(DOCS_KEY, JSON.stringify(docs));
      localStorage.setItem(OVERRIDES_KEY, JSON.stringify(next.overrides ?? {}));
      if (next.logo) localStorage.setItem(LOGO_KEY, next.logo); else localStorage.removeItem(LOGO_KEY);
      if (next.signature) localStorage.setItem(SIGNATURE_KEY, next.signature); else localStorage.removeItem(SIGNATURE_KEY);
    } catch {}
  }, []);

  const pushLocalToRemote = useCallback(async (snapshot: SharedState, reason: string): Promise<boolean> => {
    if (!companyDomain) return false;
    setSyncState('saving');
    let errMsg: string | null = null;
    try {
      const { error } = await portalSupabase
        .from(REMOTE_TABLE)
        .upsert({ company_domain: companyDomain, state: snapshot as any }, { onConflict: 'company_domain' });
      if (error) errMsg = error.message;
    } catch (e: any) {
      errMsg = e?.message ?? 'network error';
    }
    if (errMsg) {
      setSyncState('error');
      console.warn(`[Compliance] sync save failed (${reason})`, errMsg);
      // Retry with backoff — sending the latest local state, not this snapshot.
      pushFailuresRef.current += 1;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (pushFailuresRef.current <= 6) {
        const delay = Math.min(60_000, 3000 * 2 ** (pushFailuresRef.current - 1));
        retryTimerRef.current = setTimeout(() => { void pushRef.current(latestRef.current, 'retry'); }, delay);
      }
      return false;
    }
    pushFailuresRef.current = 0;
    lastPushedRef.current = snapshot;
    setSyncState('idle');
    return true;
  }, [companyDomain]);
  const pushRef = useRef(pushLocalToRemote);
  pushRef.current = pushLocalToRemote;

  // Make a sync failure visible — it used to be console-only, so a whole session
  // could go unsaved without the user knowing.
  useEffect(() => {
    if (syncState === 'error') {
      toast.error('Compliance changes are not syncing', {
        id: SYNC_TOAST_ID,
        duration: Infinity,
        description: 'Your work is kept in this browser and syncing is being retried. Check your connection before closing the tab.',
      });
    } else if (syncState === 'idle') {
      toast.dismiss(SYNC_TOAST_ID);
    }
  }, [syncState]);
  useEffect(() => () => { toast.dismiss(SYNC_TOAST_ID); }, []);
  // ───────── Initial fetch + realtime subscription ─────────
  useEffect(() => {
    if (!companyDomain) return;
    let cancelled = false;
    let loadRetryTimer: ReturnType<typeof setTimeout> | null = null;
    setSyncState('loading');

    setRemoteReady(false);
    setWritesEnabled(false);
    writesEnabledRef.current = false;

    (async () => {
      // Up to 3 attempts — one transient failure used to disable saving for the
      // whole session.
      let data: any = null, error: any = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          ({ data, error } = await portalSupabase
            .from(REMOTE_TABLE)
            .select('state')
            .eq('company_domain', companyDomain)
            .maybeSingle());
        } catch (e: any) { error = e; }
        if (!error || cancelled) break;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }

      if (cancelled) return;

      if (error) {
        // Fetch failed — we don't know what's on the server, so REFUSE TO WRITE.
        // Local data stays intact; user can keep working offline.
        // Pages stay read-only (remoteReady false) and the load is retried.
        console.warn('[Compliance] sync load failed — retrying in 15s', error.message);
        setSyncState('error');
        writesEnabledRef.current = false;
        loadRetryTimer = setTimeout(() => setLoadNonce((n) => n + 1), 15_000);
        return;
      }

      const remote = (data?.state ?? null) as SharedState | null;
      const local: SharedState = latestRef.current;
      const localHasData = hasMeaningfulData(local);
      const remoteHasData = hasMeaningfulData(remote);

      // MERGE — never replace. Per document: content preservation then recency;
      // per company field: newest stamp wins.
      const merged = mergeStates(local, remote ?? { documents: [], overrides: {}, logo: null, signature: null });

      let seeded = true;
      if (remoteHasData || localHasData) {
        applyRemoteState(merged, 'merge_on_load');
        // Push merged back up only if it adds something the server lacks.
        if (!sameJson(merged, remote)) {
          seeded = await pushLocalToRemote(merged, 'merge_seed');
        } else {
          lastPushedRef.current = merged;
        }
      }
      if (cancelled) return;

      remoteLoadedRef.current = true;
      writesEnabledRef.current = true;
      setWritesEnabled(true); // state, so the save effect re-runs for edits made meanwhile
      setRemoteReady(true);
      if (seeded) setSyncState('idle');
    })();
    // Live updates from other users in the same company.
    const channel = portalSupabase
      .channel(`compliance-state-${companyDomain}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: REMOTE_TABLE, filter: `company_domain=eq.${companyDomain}` },
        (payload: any) => {
          const incoming = payload?.new?.state as SharedState | undefined;
          if (!incoming) return;

          // Ignore the echo of our own most-recent push.
          if (sameJson(incoming, lastPushedRef.current)) return;

          const local = latestRef.current;
          // Merge incoming with our local — never overwrite our own work.
          const merged = mergeStates(local, incoming);
          if (!sameJson(merged, local)) {
            applyRemoteState(merged, 'realtime_merge');
          }
          // Push back only when our side genuinely adds something the remote
          // lacks — and never the same payload twice (loop guard).
          if (sameJson(merged, incoming)) {
            lastPushedRef.current = incoming;
          } else if (writesEnabledRef.current && !sameJson(merged, lastPushedRef.current)) {
            void pushLocalToRemote(merged, 'realtime_recover');
          }
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      portalSupabase.removeChannel(channel);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (loadRetryTimer) clearTimeout(loadRetryTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyDomain, loadNonce]);

  // ───────── Debounced save to remote whenever local state changes ─────────
  useEffect(() => {
    if (!companyDomain || !writesEnabled) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      // Nothing new since the last push / applied remote → no write, no echo.
      if (sameJson(latestRef.current, lastPushedRef.current)) return;
      void pushLocalToRemote(latestRef.current, 'mutation');
    }, 400);
  }, [documents, companyOverrides, companyLogo, directorSignature, driveFolderId, fieldsAt, companyDomain, writesEnabled, pushLocalToRemote]);

  // Flush a pending save when leaving Compliance or closing the tab — the
  // debounce used to be cancelled on unmount, dropping the last edit.
  useEffect(() => {
    const flush = () => {
      if (!saveTimerRef.current) return;
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      if (writesEnabledRef.current && !sameJson(latestRef.current, lastPushedRef.current)) {
        void pushRef.current(latestRef.current, 'flush');
      }
    };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, []);
  // ───────── Derived profile ─────────
  const companyProfile = deriveCompanyProfile(
    brand,
    { email: user?.email ?? '', fullName: profileFullName },
    { signatureDataUrl: directorSignature },
    companyOverrides,
    { logoDataUrl: companyLogo },
  );

  // ───────── Setters ─────────
  const setDirectorSignature = useCallback((dataUrl: string | null) => {
    setDirectorSignatureState(dataUrl);
    stampField('signature');
    try {
      if (dataUrl) localStorage.setItem(SIGNATURE_KEY, dataUrl);
      else localStorage.removeItem(SIGNATURE_KEY);
    } catch {}
  }, [stampField]);

  const setCompanyOverrides = useCallback((overrides: CompanyOverrides) => {
    setCompanyOverridesState(overrides);
    stampField('overrides');
    try { localStorage.setItem(OVERRIDES_KEY, JSON.stringify(overrides)); } catch {}
  }, [stampField]);

  const setCompanyLogo = useCallback((dataUrl: string | null) => {
    setCompanyLogoState(dataUrl);
    stampField('logo');
    try {
      if (dataUrl) localStorage.setItem(LOGO_KEY, dataUrl);
      else localStorage.removeItem(LOGO_KEY);
    } catch {}
  }, [stampField]);

  const setDriveFolderId = useCallback((id: string | null) => {
    setDriveFolderIdState(id);
    stampField('driveFolderId');
    try { if (id) localStorage.setItem(DRIVE_KEY, id); else localStorage.removeItem(DRIVE_KEY); } catch {}
  }, [stampField]);

  // "Audited" lives on the document (auditedAt) so it syncs to every user and
  // device; it used to be a per-browser localStorage set.
  const markDocAudited = useCallback((id: string) => {
    setDocuments((prev) => prev.map((doc) => (doc.id === id && !doc.auditedAt ? { ...doc, auditedAt: nowISO(), updatedAt: nowISO(), rev: (doc.rev ?? 0) + 1 } : doc)));
    try { localStorage.removeItem(AUDITED_KEY); } catch {}
  }, []);

  const updateDocument = useCallback((id: string, updates: Partial<ISODocument>) => {
    // A content change invalidates any prior audit — flip the doc back to "needs audit".
    const clearAudit = 'generatedContent' in updates ? { auditedAt: undefined } : {};
    setDocuments((prev) => prev.map((doc) => (doc.id === id ? { ...doc, ...clearAudit, ...updates, updatedAt: nowISO(), rev: (doc.rev ?? 0) + 1 } : doc)));
  }, []);
  const approveDocument = useCallback((id: string, approvedBy: string) => {
    setDocuments((prev) => prev.map((doc) => {
      if (doc.id !== id || !doc.generatedContent) return doc;
      // Version advances only here — bump, then stamp the number into the content
      // so the approved snapshot and live content carry the same version.
      const version = (doc.version ?? 0) + 1;
      const stamped = stampVersionRow(doc.generatedContent, `${version}.0`);
      return {
        ...doc,
        version,
        generatedContent: stamped,
        approvedContent: stamped,
        approvedAt: nowISO(),
        approvedBy,
        updatedAt: nowISO(),
        rev: (doc.rev ?? 0) + 1,
      };
    }));
  }, []);

  const addMessage = useCallback((docId: string, message: ChatMessage) => {
    setDocuments((prev) =>
      prev.map((doc) => doc.id === docId ? { ...doc, messages: [...doc.messages, message], updatedAt: nowISO(), rev: (doc.rev ?? 0) + 1 } : doc)
    );
  }, []);

  const getDocument = useCallback(
    (id: string) => documents.find((d) => d.id === id),
    [documents]
  );

  const snapshotProfileFor = useCallback((docId: string) => {
    setDocuments((prev) => prev.map((doc) =>
      doc.id === docId ? { ...doc, profileSnapshot: profileSnapshot(companyProfile), updatedAt: nowISO(), rev: (doc.rev ?? 0) + 1 } : doc
    ));
  }, [companyProfile]);

  const pushProfileToDocuments = useCallback((overridesOverride?: CompanyOverrides): PushResult => {
    // Compute the transform OUTSIDE the React updater — state updaters must be
    // pure (StrictMode double-invokes them, and deferred runs made the returned
    // counts read as 0 and skipped the audited-flag invalidation).
    const effectiveProfile = overridesOverride
      ? deriveCompanyProfile(brand, { email: user?.email ?? '', fullName: profileFullName }, { signatureDataUrl: directorSignature }, overridesOverride, { logoDataUrl: companyLogo })
      : companyProfile;
    const current = profileSnapshot(effectiveProfile);
    let docsUpdated = 0;
    let replacements = 0;
    let docsScanned = 0;
    const newContentById = new Map<string, string>();

    for (const doc of latestRef.current.documents) {
      if (!doc.generatedContent) continue;
      docsScanned++;
      let content = doc.generatedContent;
      const oldSnap = doc.profileSnapshot ?? {};
      let touched = false;
      for (const key of PUSHABLE_FIELDS) {
        const oldValue = oldSnap[key as string];
        const newValue = current[key as string];
        if (!oldValue || !newValue || oldValue === newValue) continue;
        const re = new RegExp(escapeRegex(oldValue), 'g');
        const before = content;
        content = content.replace(re, newValue);
        if (content !== before) {
          const matches = before.match(re);
          replacements += matches ? matches.length : 0;
          touched = true;
        }
      }
      if (touched) {
        docsUpdated++;
        newContentById.set(doc.id, content);
      }
    }

    setDocuments((prev) => prev.map((doc) => {
      if (!doc.generatedContent) return doc;
      const newContent = newContentById.get(doc.id);
      if (newContent !== undefined) {
        return { ...doc, generatedContent: newContent, profileSnapshot: current, auditedAt: undefined, updatedAt: nowISO(), rev: (doc.rev ?? 0) + 1 };
      }
      return { ...doc, profileSnapshot: current };
    }));

    return { docsScanned, docsUpdated, replacements };
  }, [companyProfile, brand, user?.email, profileFullName, directorSignature, companyLogo]);

  const auditedDocIds = useMemo(() => new Set(documents.filter((d) => d.auditedAt).map((d) => d.id)), [documents]);

  const completedCount = documents.filter((d) => d.status === 'complete').length;
  const totalCount = documents.length;

  return (
    <ISOContext.Provider value={{
      documents,
      updateDocument,
      addMessage,
      getDocument,
      auditResults,
      setAuditResults,
      auditedDocIds,
      markDocAudited,
      approveDocument,
      completedCount,
      totalCount,
      companyProfile,
      directorSignature,
      setDirectorSignature,
      companyOverrides,
      setCompanyOverrides,
      companyLogo,
      setCompanyLogo,
      driveFolderId,
      setDriveFolderId,
      snapshotProfileFor,
      pushProfileToDocuments,
      syncState,
      remoteReady,
    }}>
      {children}
    </ISOContext.Provider>
  );
}

export function useISO() {
  const context = useContext(ISOContext);
  if (!context) throw new Error('useISO must be used within ISOProvider');
  return context;
}
