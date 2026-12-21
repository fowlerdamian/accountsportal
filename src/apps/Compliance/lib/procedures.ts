import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@portal/lib/supabase';

export interface Procedure {
  id: string;
  code: string;
  title: string;
  area: string;
  summary: string;
  owner: string;
  iso_clause: string;
  body: string;
  status: 'draft' | 'approved';
  version: number;
  approved_by: string | null;
  approved_at: string | null;
  review_due: string | null;
  change_note: string;
  sort_order: number;
  updated_by: string | null;
  updated_at: string;
}

export type ProcedureInput = Pick<Procedure, 'code' | 'title' | 'area' | 'summary' | 'owner' | 'iso_clause' | 'body' | 'change_note'>;

// Display order of the library. A procedure whose area is not listed here still
// shows, after these.
export const AREAS = [
  'Sales & Orders',
  'Warehouse & Dispatch',
  'Customer Service',
  'Purchasing & Suppliers',
  'Product & Engineering',
  'Quality',
  'People',
];

export const BODY_TEMPLATE = `## Purpose

## When to use it

## Who

## Steps

1.
2.
3.

## If something goes wrong

## Records
`;

const KEY = ['compliance-procedures'];

export function useProcedures() {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('compliance_procedures')
        .select('*')
        .order('sort_order')
        .order('code');
      if (error) throw error;
      return (data ?? []) as Procedure[];
    },
    staleTime: 60_000,
  });
}

export function useProcedureMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: KEY });

  // Any content change returns the procedure to draft: the approved version is
  // only ever the text someone signed off.
  const save = useMutation({
    mutationFn: async ({ id, input, by }: { id?: string; input: ProcedureInput; by: string }) => {
      const row = { ...input, status: 'draft', updated_by: by, updated_at: new Date().toISOString() };
      const q = id
        ? supabase.from('compliance_procedures').update(row).eq('id', id).select('code')
        : supabase.from('compliance_procedures').insert(row).select('code');
      const { data, error } = await q;
      if (error) throw error;
      if (!data?.length) throw new Error('Nothing was saved');
      return data[0].code as string;
    },
    onSuccess: done,
  });

  const approve = useMutation({
    mutationFn: async ({ procedure, by }: { procedure: Procedure; by: string }) => {
      const now = new Date();
      const review = new Date(now);
      review.setFullYear(review.getFullYear() + 1);
      const { data, error } = await supabase
        .from('compliance_procedures')
        .update({
          status: 'approved',
          version: procedure.version + 1,
          approved_by: by,
          approved_at: now.toISOString(),
          review_due: review.toISOString().slice(0, 10),
        })
        .eq('id', procedure.id)
        // Guard: only approve the text that was on screen.
        .eq('updated_at', procedure.updated_at)
        .select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('This procedure changed since you opened it — reload and try again');
    },
    onSuccess: done,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase.from('compliance_procedures').delete().eq('id', id).eq('version', 0).select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('Nothing was deleted');
    },
    onSuccess: done,
  });

  return { save, approve, remove };
}

export function versionLabel(p: Pick<Procedure, 'status' | 'version'>): string {
  if (p.status === 'approved') return `v${p.version}`;
  return p.version > 0 ? `Draft (v${p.version} approved)` : 'Draft';
}

export function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

// ── Version history ──────────────────────────────────────────────────────────

export interface ProcedureVersion {
  id: string;
  procedure_id: string;
  version: number;
  title: string;
  area: string;
  summary: string;
  owner: string;
  iso_clause: string;
  body: string;
  change_note: string;
  edited_by: string | null;
  approved_by: string | null;
  approved_at: string;
}

export function useProcedureVersions(procedureId: string | undefined) {
  return useQuery({
    queryKey: [...KEY, 'versions', procedureId],
    enabled: !!procedureId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('compliance_procedure_versions')
        .select('*')
        .eq('procedure_id', procedureId!)
        .order('version', { ascending: false });
      if (error) throw error;
      return (data ?? []) as ProcedureVersion[];
    },
  });
}

export interface DiffLine { kind: 'same' | 'add' | 'del'; text: string }

/** Line diff (longest common subsequence) of two procedure bodies. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: 'same', text: a[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ kind: 'del', text: a[i++] });
    else out.push({ kind: 'add', text: b[j++] });
  }
  while (i < a.length) out.push({ kind: 'del', text: a[i++] });
  while (j < b.length) out.push({ kind: 'add', text: b[j++] });
  return out;
}

// ── Read & acknowledge ───────────────────────────────────────────────────────

export interface Ack { procedure_id: string; version: number; user_email: string; acked_at: string }

export function useAcks() {
  return useQuery({
    queryKey: [...KEY, 'acks'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('compliance_procedure_acks')
        .select('procedure_id, version, user_email, acked_at');
      if (error) throw error;
      return (data ?? []) as Ack[];
    },
    staleTime: 60_000,
  });
}

export function useAcknowledge() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: Pick<Procedure, 'id' | 'version'>) => {
      const { error } = await supabase
        .from('compliance_procedure_acks')
        .insert({ procedure_id: p.id, version: p.version });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [...KEY, 'acks'] }),
  });
}

export interface StaffMember { email: string; name: string }

/** Portal users on the caller's email domain — the people expected to read procedures. */
export function useStaff(domain: string | undefined) {
  return useQuery({
    queryKey: [...KEY, 'staff', domain],
    enabled: !!domain,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('email, full_name')
        .ilike('email', `%@${domain}`);
      if (error) throw error;
      return (data ?? [])
        .filter((r) => r.email)
        .map((r) => ({ email: String(r.email).toLowerCase(), name: r.full_name || r.email }))
        .sort((x, y) => x.name.localeCompare(y.name)) as StaffMember[];
    },
  });
}

export function hasAcked(acks: Ack[] | undefined, p: Pick<Procedure, 'id' | 'version'>, email: string): boolean {
  return !!acks?.some((a) => a.procedure_id === p.id && a.version === p.version && a.user_email === email);
}

export function reviewOverdue(p: Pick<Procedure, 'status' | 'review_due'>): boolean {
  return p.status === 'approved' && !!p.review_due && p.review_due < new Date().toISOString().slice(0, 10);
}

// ── Quality log ──────────────────────────────────────────────────────────────

export const LOG_TYPES = {
  nonconformance: { label: 'Nonconformance', prefix: 'NCR' },
  corrective_action: { label: 'Corrective action', prefix: 'CAR' },
  improvement: { label: 'Improvement', prefix: 'IMP' },
  audit_finding: { label: 'Audit finding', prefix: 'AUD' },
  risk: { label: 'Risk', prefix: 'RSK' },
  review_action: { label: 'Review action', prefix: 'ACT' },
} as const;
export type LogType = keyof typeof LOG_TYPES;

export interface LogEntry {
  id: string;
  seq: number;
  type: LogType;
  title: string;
  details: string;
  source: string;
  severity: 'low' | 'medium' | 'high';
  owner: string;
  due_date: string | null;
  root_cause: string;
  action_taken: string;
  verification: string;
  status: 'open' | 'in_progress' | 'closed';
  procedure_code: string;
  raised_by: string | null;
  created_at: string;
  closed_at: string | null;
  closed_by: string | null;
}

export type LogInput = Pick<LogEntry, 'type' | 'title' | 'details' | 'source' | 'severity' | 'owner' | 'due_date'
  | 'root_cause' | 'action_taken' | 'verification' | 'status' | 'procedure_code'>;

export const logRef = (e: Pick<LogEntry, 'type' | 'seq'>) => `${LOG_TYPES[e.type].prefix}-${String(e.seq).padStart(3, '0')}`;

const LOG_KEY = ['compliance-quality-log'];

export function useQualityLog() {
  return useQuery({
    queryKey: LOG_KEY,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('compliance_quality_log')
        .select('*')
        .order('created_at', { ascending: false });
      if (error) throw error;
      return (data ?? []) as LogEntry[];
    },
    staleTime: 60_000,
  });
}

export function useSaveLogEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input, by, wasClosed }: { id?: string; input: LogInput; by: string; wasClosed: boolean }) => {
      const now = new Date().toISOString();
      const closing = input.status === 'closed' && !wasClosed;
      const reopening = input.status !== 'closed' && wasClosed;
      const row = {
        ...input,
        updated_at: now,
        ...(closing ? { closed_at: now, closed_by: by } : {}),
        ...(reopening ? { closed_at: null, closed_by: null } : {}),
      };
      const q = id
        ? supabase.from('compliance_quality_log').update(row).eq('id', id).select('id')
        : supabase.from('compliance_quality_log').insert({ ...row, raised_by: by }).select('id');
      const { data, error } = await q;
      if (error) throw error;
      if (!data?.length) throw new Error('Nothing was saved');
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: LOG_KEY }),
  });
}
