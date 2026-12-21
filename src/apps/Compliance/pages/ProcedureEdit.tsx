import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAuth as usePortalAuth } from '@portal/context/AuthContext';
import { AREAS, BODY_TEMPLATE, useProcedureMutations, useProcedures, type ProcedureInput } from '../lib/procedures';

const EMPTY: ProcedureInput = {
  code: '', title: '', area: AREAS[0], summary: '', owner: '', iso_clause: '', body: BODY_TEMPLATE, change_note: '',
};

export default function ProcedureEdit() {
  const { code } = useParams();
  const navigate = useNavigate();
  const { user } = usePortalAuth();
  const { data: procedures, isLoading } = useProcedures();
  const { save, remove } = useProcedureMutations();
  const existing = code ? procedures?.find((p) => p.code === code) : undefined;
  const [form, setForm] = useState<ProcedureInput>(EMPTY);
  const [loadedId, setLoadedId] = useState<string | null>(null);

  // Load the procedure into the form once; later refetches must not overwrite typing.
  useEffect(() => {
    if (existing && loadedId !== existing.id) {
      const { code: c, title, area, summary, owner, iso_clause, body, change_note } = existing;
      setForm({ code: c, title, area, summary, owner, iso_clause, body, change_note });
      setLoadedId(existing.id);
    }
  }, [existing, loadedId]);

  if (code && isLoading) return <p className="p-8 text-sm text-muted-foreground">Loading…</p>;
  if (code && !existing) return <p className="p-8 text-sm text-muted-foreground">No procedure with the code {code}.</p>;

  const set = (k: keyof ProcedureInput) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const by = user?.email ?? 'unknown';
  // Once a version has been approved, every change must say what changed.
  const needsNote = !!existing && existing.version > 0;
  const codeTaken = !!procedures?.some((p) => p.code.toLowerCase() === form.code.trim().toLowerCase() && p.id !== existing?.id);
  const problem =
    !form.code.trim() ? 'Give the procedure a code'
    : codeTaken ? 'That code is already used'
    : !form.title.trim() ? 'Give the procedure a title'
    : !form.body.trim() ? 'Write the procedure'
    : needsNote && !form.change_note.trim() ? 'Say what changed'
    : null;

  const submit = () => {
    if (problem) { toast.error(problem); return; }
    const input = { ...form, code: form.code.trim(), title: form.title.trim(), change_note: form.change_note.trim() };
    save.mutate({ id: existing?.id, input, by }, {
      onSuccess: (savedCode) => {
        toast.success('Saved as a draft — approve it to make it current');
        navigate(`/compliance/p/${encodeURIComponent(savedCode)}`);
      },
      onError: (e) => toast.error((e as Error).message),
    });
  };

  const back = existing ? `/compliance/p/${encodeURIComponent(existing.code)}` : '/compliance';

  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto max-w-4xl px-6 py-8">
        <div className="mb-6 flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => navigate(back)}>
            <ArrowLeft className="mr-1.5 h-4 w-4" /> Cancel
          </Button>
          <h1 className="flex-1 text-lg font-bold text-foreground">{existing ? `Edit ${existing.code}` : 'New procedure'}</h1>
          {existing && existing.version === 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={remove.isPending}
              onClick={() => {
                if (!window.confirm(`Delete ${existing.code}? It has never been approved, so no history is kept.`)) return;
                remove.mutate(existing.id, {
                  onSuccess: () => { toast.success(`${existing.code} deleted`); navigate('/compliance'); },
                  onError: (e) => toast.error((e as Error).message),
                });
              }}
            >
              <Trash2 className="mr-1.5 h-4 w-4" /> Delete
            </Button>
          )}
          <Button size="sm" onClick={submit} disabled={save.isPending}>
            <Save className="mr-1.5 h-4 w-4" /> Save draft
          </Button>
        </div>

        <div className="grid gap-4 sm:grid-cols-[140px_1fr]">
          <div>
            <Label htmlFor="p-code">Code</Label>
            <Input id="p-code" value={form.code} onChange={set('code')} placeholder="WHS-01" />
          </div>
          <div>
            <Label htmlFor="p-title">Title</Label>
            <Input id="p-title" value={form.title} onChange={set('title')} />
          </div>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div>
            <Label htmlFor="p-area">Area</Label>
            <Input id="p-area" list="p-areas" value={form.area} onChange={set('area')} />
            <datalist id="p-areas">{AREAS.map((a) => <option key={a} value={a} />)}</datalist>
          </div>
          <div>
            <Label htmlFor="p-owner">Owner</Label>
            <Input id="p-owner" value={form.owner} onChange={set('owner')} placeholder="Role responsible" />
          </div>
          <div>
            <Label htmlFor="p-clause">ISO 9001 clause</Label>
            <Input id="p-clause" value={form.iso_clause} onChange={set('iso_clause')} placeholder="8.7" />
          </div>
        </div>

        <div className="mt-4">
          <Label htmlFor="p-summary">Summary</Label>
          <Input id="p-summary" value={form.summary} onChange={set('summary')} placeholder="One line shown in the list" />
        </div>

        <div className="mt-4">
          <Label htmlFor="p-body">Procedure</Label>
          <Textarea id="p-body" value={form.body} onChange={set('body')} rows={26} className="font-mono text-xs leading-relaxed" />
        </div>

        {needsNote && (
          <div className="mt-4">
            <Label htmlFor="p-note">What changed</Label>
            <Input id="p-note" value={form.change_note} onChange={set('change_note')} placeholder="Recorded in the version history" />
          </div>
        )}
      </main>
    </div>
  );
}
