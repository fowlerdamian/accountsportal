import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useAuth as usePortalAuth } from '@portal/context/AuthContext';
import {
  LOG_TYPES, formatDate, logRef, useProcedures, useQualityLog, useSaveLogEntry,
  type LogEntry, type LogInput, type LogType,
} from '../lib/procedures';

const EMPTY: LogInput = {
  type: 'nonconformance', title: '', details: '', source: '', severity: 'medium', owner: '', due_date: null,
  root_cause: '', action_taken: '', verification: '', status: 'open', procedure_code: '',
};
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', closed: 'Closed' } as const;
const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground';
const today = () => new Date().toISOString().slice(0, 10);

export default function QualityLog() {
  const navigate = useNavigate();
  const { user } = usePortalAuth();
  const { data: entries, isLoading, error } = useQualityLog();
  const { data: procedures } = useProcedures();
  const saveEntry = useSaveLogEntry();
  const [type, setType] = useState<LogType | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [editing, setEditing] = useState<LogEntry | 'new' | null>(null);
  const [form, setForm] = useState<LogInput>(EMPTY);

  const open = (e: LogEntry | 'new') => {
    setEditing(e);
    if (e === 'new') { setForm({ ...EMPTY, type: type ?? 'nonconformance' }); return; }
    const { type: t, title, details, source, severity, owner, due_date, root_cause, action_taken, verification, status, procedure_code } = e;
    setForm({ type: t, title, details, source, severity, owner, due_date, root_cause, action_taken, verification, status, procedure_code });
  };
  const set = (k: keyof LogInput) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: k === 'due_date' ? e.target.value || null : e.target.value }));

  const submit = () => {
    if (!form.title.trim()) { toast.error('Give it a title'); return; }
    // A record cannot be closed without saying what was done and how it was checked.
    if (form.status === 'closed' && form.type !== 'risk' && (!form.action_taken.trim() || !form.verification.trim())) {
      toast.error('Record the action taken and how it was verified before closing');
      return;
    }
    saveEntry.mutate({
      id: editing !== 'new' && editing ? editing.id : undefined,
      input: { ...form, title: form.title.trim() },
      by: user?.email ?? 'unknown',
      wasClosed: editing !== 'new' && editing?.status === 'closed',
    }, {
      onSuccess: () => { toast.success('Saved'); setEditing(null); },
      onError: (e) => toast.error((e as Error).message),
    });
  };

  const visible = (entries ?? []).filter((e) => (!type || e.type === type) && (showClosed || e.status !== 'closed'));
  const openCount = (entries ?? []).filter((e) => e.status !== 'closed').length;

  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => navigate('/compliance')}>
            <ArrowLeft className="mr-1.5 h-4 w-4" /> Procedures
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-foreground">Quality log</h1>
            {entries && <p className="text-sm text-muted-foreground">{openCount} open</p>}
          </div>
          <Button onClick={() => open('new')}><Plus className="mr-1.5 h-4 w-4" /> New record</Button>
        </div>

        <div className="mb-6 flex flex-wrap items-center gap-2">
          {[null, ...(Object.keys(LOG_TYPES) as LogType[])].map((t) => (
            <button
              key={t ?? 'all'}
              type="button"
              onClick={() => setType(t)}
              aria-pressed={type === t}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                type === t ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:text-foreground'
              }`}
            >
              {t ? LOG_TYPES[t].label : 'All'}
            </button>
          ))}
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show closed
          </label>
        </div>

        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-destructive">Could not load the log: {(error as Error).message}</p>}
        {entries && visible.length === 0 && <p className="text-sm text-muted-foreground">Nothing to show.</p>}

        {visible.length > 0 && (
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {visible.map((e) => {
              const overdue = e.status !== 'closed' && !!e.due_date && e.due_date < today();
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => open(e)}
                  className="flex w-full items-center gap-4 px-4 py-3 text-left transition-colors hover:bg-accent/40"
                >
                  <span className="w-20 shrink-0 font-mono text-xs text-muted-foreground">{logRef(e)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{e.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {LOG_TYPES[e.type].label} · raised {formatDate(e.created_at)}{e.owner && ` · ${e.owner}`}
                    </span>
                  </span>
                  {e.due_date && e.status !== 'closed' && (
                    <span className={`hidden shrink-0 text-xs sm:block ${overdue ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>
                      {overdue ? 'Overdue' : 'Due'} {formatDate(e.due_date)}
                    </span>
                  )}
                  {e.severity === 'high' && e.status !== 'closed' && <Badge variant="destructive" className="shrink-0">High</Badge>}
                  <Badge variant={e.status === 'closed' ? 'secondary' : 'outline'} className="shrink-0">{STATUS_LABEL[e.status]}</Badge>
                </button>
              );
            })}
          </div>
        )}
      </main>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing && editing !== 'new' ? logRef(editing) : 'New record'}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <Label htmlFor="q-type">Type</Label>
              <select id="q-type" className={selectClass} value={form.type} onChange={set('type')} disabled={editing !== 'new'}>
                {(Object.keys(LOG_TYPES) as LogType[]).map((t) => <option key={t} value={t}>{LOG_TYPES[t].label}</option>)}
              </select>
            </div>
            <div>
              <Label htmlFor="q-sev">Severity</Label>
              <select id="q-sev" className={selectClass} value={form.severity} onChange={set('severity')}>
                <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
              </select>
            </div>
            <div>
              <Label htmlFor="q-status">Status</Label>
              <select id="q-status" className={selectClass} value={form.status} onChange={set('status')}>
                <option value="open">Open</option><option value="in_progress">In progress</option><option value="closed">Closed</option>
              </select>
            </div>
          </div>
          <div>
            <Label htmlFor="q-title">Title</Label>
            <Input id="q-title" value={form.title} onChange={set('title')} />
          </div>
          <div>
            <Label htmlFor="q-details">What happened</Label>
            <Textarea id="q-details" rows={3} value={form.details} onChange={set('details')} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <Label htmlFor="q-source">Source</Label>
              <Input id="q-source" value={form.source} onChange={set('source')} placeholder="Order, case, PO, supplier" />
            </div>
            <div>
              <Label htmlFor="q-owner">Owner</Label>
              <Input id="q-owner" value={form.owner} onChange={set('owner')} />
            </div>
            <div>
              <Label htmlFor="q-due">Due</Label>
              <Input id="q-due" type="date" value={form.due_date ?? ''} onChange={set('due_date')} />
            </div>
          </div>
          <div>
            <Label htmlFor="q-cause">Root cause</Label>
            <Textarea id="q-cause" rows={2} value={form.root_cause} onChange={set('root_cause')} />
          </div>
          <div>
            <Label htmlFor="q-action">Action taken</Label>
            <Textarea id="q-action" rows={2} value={form.action_taken} onChange={set('action_taken')} />
          </div>
          <div>
            <Label htmlFor="q-verify">How it was verified</Label>
            <Textarea id="q-verify" rows={2} value={form.verification} onChange={set('verification')} />
          </div>
          <div>
            <Label htmlFor="q-proc">Related procedure</Label>
            <select id="q-proc" className={selectClass} value={form.procedure_code} onChange={set('procedure_code')}>
              <option value="">None</option>
              {procedures?.map((p) => <option key={p.id} value={p.code}>{p.code} — {p.title}</option>)}
            </select>
            {form.procedure_code && (
              <Link className="mt-1 inline-block text-xs text-primary underline" to={`/compliance/p/${encodeURIComponent(form.procedure_code)}`}>
                Open {form.procedure_code}
              </Link>
            )}
          </div>
          {editing && editing !== 'new' && (
            <p className="text-xs text-muted-foreground">
              Raised {formatDate(editing.created_at)} by {editing.raised_by ?? '—'}
              {editing.closed_at && ` · closed ${formatDate(editing.closed_at)} by ${editing.closed_by ?? '—'}`}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={submit} disabled={saveEntry.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
