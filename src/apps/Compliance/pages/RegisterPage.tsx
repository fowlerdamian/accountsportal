import { useMemo, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@portal/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import ComplianceNav from '../components/ComplianceNav';
import { formatDate } from '../lib/procedures';
import { REGISTERS, registerByKey, type Field, type RegisterConfig, type Row, type Tone } from '../lib/registers';

const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground';
const TONES: Record<Tone, string> = {
  good: 'border-success/40 bg-success/10 text-foreground',
  bad: 'border-destructive/50 bg-destructive/15 text-foreground',
  warn: 'border-warning/40 bg-warning/10 text-foreground',
  muted: 'border-border bg-card text-muted-foreground',
};

function useRegisterRows(config: RegisterConfig | undefined) {
  return useQuery({
    queryKey: ['compliance-register', config?.key],
    enabled: !!config,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from(config!.table)
        .select('*')
        .order(config!.orderBy.column, { ascending: config!.orderBy.ascending, nullsFirst: false });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
  });
}

function display(field: Field, value: unknown, refLabel: (id: unknown) => string): string {
  if (value === null || value === undefined || value === '') return '';
  if (field.type === 'date') return formatDate(String(value));
  if (field.type === 'select') return field.options?.find(([v]) => v === value)?.[1] ?? String(value);
  if (field.type === 'ref') return refLabel(value);
  if (field.type === 'checkbox') return value ? 'Yes' : '';
  return String(value);
}

/** People × tasks grid for the training register. */
function TrainingMatrix({ rows }: { rows: Row[] }) {
  const people = [...new Set(rows.map((r) => String(r.person)))].sort();
  const tasks = [...new Set(rows.map((r) => String(r.task)))].sort();
  if (people.length < 1 || tasks.length < 2) return null;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="mb-6 overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr>
            <th className="border-b border-border px-3 py-2 font-semibold text-muted-foreground">Person</th>
            {tasks.map((t) => <th key={t} className="border-b border-l border-border px-3 py-2 font-semibold text-muted-foreground">{t}</th>)}
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p}>
              <td className="border-b border-border px-3 py-2 font-medium text-foreground">{p}</td>
              {tasks.map((t) => {
                const r = rows.find((x) => x.person === p && x.task === t);
                const expired = !!r?.expires_on && String(r.expires_on) < today;
                return (
                  <td key={t} className="border-b border-l border-border px-3 py-2">
                    {!r ? <span className="text-muted-foreground">—</span>
                      : r.status !== 'signed_off' ? <span className="text-foreground">In training</span>
                      : expired ? <span className="font-semibold text-destructive">Expired</span>
                      : <span className="text-success">Signed off</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RegisterPage() {
  const { key } = useParams();
  const config = registerByKey(key);
  const qc = useQueryClient();
  const { data: rows, isLoading, error } = useRegisterRows(config);
  // Registers this one points at (e.g. scorecards → suppliers), for labels and badges.
  const refConfig = registerByKey(config?.fields.find((f) => f.type === 'ref')?.ref?.register);
  const { data: refRows } = useRegisterRows(refConfig);
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [query, setQuery] = useState('');

  const refs = useMemo(() => Object.fromEntries((refRows ?? []).map((r) => [r.id, r])), [refRows]);
  const refField = config?.fields.find((f) => f.type === 'ref');
  const refLabel = (id: unknown) => String(refs[String(id)]?.[refField?.ref?.labelKey ?? ''] ?? '—');

  const saveRow = useMutation({
    mutationFn: async () => {
      if (!config) return;
      const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const f of config.fields) {
        const v = form[f.key];
        // Empty dates/numbers/refs must go to the database as null, not ''.
        row[f.key] = f.type === 'checkbox' ? !!v
          : f.type === 'date' || f.type === 'number' || f.type === 'ref' ? (v === '' || v === undefined ? null : v)
          : typeof v === 'string' ? v.trim() : v ?? '';
      }
      const q = editing && editing !== 'new'
        ? supabase.from(config.table).update(row).eq('id', editing.id).select('id')
        : supabase.from(config.table).insert(row).select('id');
      const { data, error: e } = await q;
      if (e) throw e;
      if (!data?.length) throw new Error('Nothing was saved');
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compliance-register', config?.key] }); toast.success('Saved'); setEditing(null); },
    onError: (e) => toast.error(/duplicate key/.test((e as Error).message) ? 'That entry already exists' : (e as Error).message),
  });

  const removeRow = useMutation({
    mutationFn: async (id: string) => {
      const { data, error: e } = await supabase.from(config!.table).delete().eq('id', id).select('id');
      if (e) throw e;
      if (!data?.length) throw new Error('Nothing was deleted');
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['compliance-register'] }); toast.success('Deleted'); setEditing(null); },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!config) return <Navigate to="/compliance" replace />;

  const open = (row: Row | 'new') => {
    setEditing(row);
    setForm(row === 'new' ? { ...config.defaults } : Object.fromEntries(config.fields.map((f) => [f.key, row[f.key] ?? ''])));
  };

  const submit = () => {
    const missing = config.fields.find((f) => f.required && (form[f.key] === undefined || form[f.key] === null || String(form[f.key]).trim() === ''));
    if (missing) { toast.error(`${missing.label} is required`); return; }
    const problem = config.validate?.(form);
    if (problem) { toast.error(problem); return; }
    saveRow.mutate();
  };

  const titleField = config.fields.find((f) => f.key === config.titleKey)!;
  const listFields = config.fields.filter((f) => f.list);
  const siblings = REGISTERS.filter((r) => r.group === config.group);
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = (rows ?? []).filter((r) => {
    if (!terms.length) return true;
    const hay = config.fields.map((f) => display(f, r[f.key], refLabel)).join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });

  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto max-w-5xl px-6 py-8">
        <ComplianceNav />

        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-foreground">{config.title}</h1>
            {rows && <p className="text-sm text-muted-foreground">{rows.length} recorded</p>}
          </div>
          <Button onClick={() => open('new')} disabled={!!refConfig && !refRows?.length}>
            <Plus className="mr-1.5 h-4 w-4" /> New {config.singular}
          </Button>
        </div>

        {siblings.length > 1 && (
          <div className="mb-4 flex flex-wrap gap-2">
            {siblings.map((s) => (
              <Link
                key={s.key}
                to={`/compliance/r/${s.key}`}
                aria-current={s.key === config.key ? 'page' : undefined}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  s.key === config.key ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:text-foreground'
                }`}
              >
                {s.title}
              </Link>
            ))}
          </div>
        )}

        {rows && rows.length > 8 && (
          <Input className="mb-4" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${config.title.toLowerCase()}`} aria-label="Search" />
        )}

        {config.key === 'training' && rows && <TrainingMatrix rows={rows} />}

        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-destructive">Could not load: {(error as Error).message}</p>}
        {refConfig && refRows && refRows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Add to <Link className="text-primary underline" to={`/compliance/r/${refConfig.key}`}>{refConfig.title.toLowerCase()}</Link> first.
          </p>
        )}
        {rows && visible.length === 0 && !(refConfig && refRows?.length === 0) && (
          <p className="text-sm text-muted-foreground">{rows.length ? 'Nothing matches.' : 'Nothing recorded yet.'}</p>
        )}

        {visible.length > 0 && (
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {visible.map((r) => {
              const badge = config.badge?.(r, refs);
              const secondary = listFields
                .map((f) => { const v = display(f, r[f.key], refLabel); return v ? `${f.label}: ${v}` : ''; })
                .filter(Boolean)
                .join(' · ');
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => open(r)}
                  className="flex w-full items-center gap-4 px-4 py-3 text-left transition-colors hover:bg-accent/40"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{display(titleField, r[titleField.key], refLabel) || '—'}</span>
                    {secondary && <span className="block truncate text-xs text-muted-foreground">{secondary}</span>}
                  </span>
                  {badge && <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONES[badge.tone]}`}>{badge.label}</span>}
                </button>
              );
            })}
          </div>
        )}
      </main>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? `New ${config.singular}` : `Edit ${config.singular}`}</DialogTitle>
          </DialogHeader>
          {config.fields.map((f) => {
            const id = `reg-${f.key}`;
            const value = form[f.key];
            const set = (v: unknown) => setForm((prev) => ({ ...prev, [f.key]: v }));
            if (f.type === 'checkbox') {
              return (
                <label key={f.key} className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} /> {f.label}
                </label>
              );
            }
            return (
              <div key={f.key}>
                <Label htmlFor={id}>{f.label}</Label>
                {f.type === 'textarea' ? (
                  <Textarea id={id} rows={4} value={String(value ?? '')} onChange={(e) => set(e.target.value)} />
                ) : f.type === 'select' ? (
                  <select id={id} className={selectClass} value={String(value ?? '')} onChange={(e) => set(e.target.value)}>
                    {f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                ) : f.type === 'ref' ? (
                  <select id={id} className={selectClass} value={String(value ?? '')} onChange={(e) => set(e.target.value)}>
                    <option value="">Choose…</option>
                    {(refRows ?? []).map((r) => <option key={r.id} value={r.id}>{String(r[f.ref!.labelKey])}</option>)}
                  </select>
                ) : (
                  <Input
                    id={id}
                    type={f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text'}
                    step={f.type === 'number' ? 'any' : undefined}
                    value={String(value ?? '')}
                    placeholder={f.placeholder}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
              </div>
            );
          })}
          <DialogFooter>
            {editing && editing !== 'new' && (
              <Button
                variant="ghost"
                className="mr-auto"
                disabled={removeRow.isPending}
                onClick={() => { if (window.confirm(`Delete this ${config.singular}? This cannot be undone.`)) removeRow.mutate(editing.id); }}
              >
                <Trash2 className="mr-1.5 h-4 w-4" /> Delete
              </Button>
            )}
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={submit} disabled={saveRow.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
