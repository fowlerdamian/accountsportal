import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ClipboardList, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { useAuth as usePortalAuth } from '@portal/context/AuthContext';
import { AREAS, hasAcked, reviewOverdue, useAcks, useProcedures, useQualityLog, versionLabel, type Procedure } from '../lib/procedures';

type Attention = 'unread' | 'draft' | 'review';

function matches(p: Procedure, terms: string[]): boolean {
  if (!terms.length) return true;
  const hay = `${p.code} ${p.title} ${p.summary} ${p.owner} ${p.area} ${p.body}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export default function ProceduresHome() {
  const { data: procedures, isLoading, error } = useProcedures();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [area, setArea] = useState<string | null>(null);
  const [attention, setAttention] = useState<Attention | null>(null);
  const { user } = usePortalAuth();
  const email = (user?.email ?? '').toLowerCase();
  const { data: acks } = useAcks();
  const { data: log } = useQualityLog();
  const openLog = (log ?? []).filter((e) => e.status !== 'closed').length;

  // What needs someone's attention: approved versions I have not read, drafts
  // waiting for approval, and approved procedures past their review date.
  const needs: Record<Attention, (p: Procedure) => boolean> = {
    unread: (p) => p.status === 'approved' && !!acks && !hasAcked(acks, p, email),
    draft: (p) => p.status === 'draft',
    review: (p) => reviewOverdue(p),
  };
  const attentionLabels: [Attention, string][] = [['unread', 'For me to read'], ['draft', 'Awaiting approval'], ['review', 'Review overdue']];

  const areas = useMemo(() => {
    const present = new Set((procedures ?? []).map((p) => p.area));
    return [...AREAS.filter((a) => present.has(a)), ...[...present].filter((a) => !AREAS.includes(a)).sort()];
  }, [procedures]);

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = (procedures ?? []).filter((p) => (!area || p.area === area) && (!attention || needs[attention](p)) && matches(p, terms));

  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-foreground">Procedures</h1>
            {procedures && (
              <p className="text-sm text-muted-foreground">
                {procedures.length} procedure{procedures.length === 1 ? '' : 's'}
              </p>
            )}
          </div>
          <Button variant="outline" onClick={() => navigate('/compliance/log')}>
            <ClipboardList className="mr-1.5 h-4 w-4" /> Quality log{openLog > 0 ? ` · ${openLog} open` : ''}
          </Button>
          <Button onClick={() => navigate('/compliance/new')}>
            <Plus className="mr-1.5 h-4 w-4" /> New procedure
          </Button>
        </div>

        <div className="relative mb-4">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search procedures"
            aria-label="Search procedures"
            className="pl-9"
          />
        </div>

        {procedures && (
          <div className="mb-3 flex flex-wrap gap-2">
            {attentionLabels.map(([key, label]) => {
              const n = procedures.filter(needs[key]).length;
              if (!n) return null;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setAttention(attention === key ? null : key)}
                  aria-pressed={attention === key}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    attention === key ? 'border-warning bg-warning/20 text-foreground' : 'border-warning/40 bg-warning/5 text-foreground hover:bg-warning/10'
                  }`}
                >
                  {label} · {n}
                </button>
              );
            })}
          </div>
        )}

        {areas.length > 1 && (
          <div className="mb-6 flex flex-wrap gap-2">
            {[null, ...areas].map((a) => (
              <button
                key={a ?? 'all'}
                type="button"
                onClick={() => setArea(a)}
                aria-pressed={area === a}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  area === a
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground'
                }`}
              >
                {a ?? 'All'}
              </button>
            ))}
          </div>
        )}

        {isLoading && <p className="text-sm text-muted-foreground">Loading procedures…</p>}
        {error && <p className="text-sm text-destructive">Could not load procedures: {(error as Error).message}</p>}
        {procedures && procedures.length === 0 && (
          <p className="text-sm text-muted-foreground">No procedures yet.</p>
        )}
        {procedures && procedures.length > 0 && visible.length === 0 && (
          <p className="text-sm text-muted-foreground">No procedure matches.</p>
        )}

        {areas
          .filter((a) => visible.some((p) => p.area === a))
          .map((a) => (
            <section key={a} className="mb-8">
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{a}</h2>
              <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                {visible
                  .filter((p) => p.area === a)
                  .map((p) => (
                    <Link
                      key={p.id}
                      to={`/compliance/p/${encodeURIComponent(p.code)}`}
                      className="flex items-center gap-4 px-4 py-3 transition-colors hover:bg-accent/40"
                    >
                      <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{p.code}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">{p.title}</span>
                        {p.summary && <span className="block truncate text-xs text-muted-foreground">{p.summary}</span>}
                      </span>
                      {p.owner && <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">{p.owner}</span>}
                      <Badge variant={p.status === 'approved' ? 'secondary' : 'outline'} className="shrink-0">
                        {versionLabel(p)}
                      </Badge>
                    </Link>
                  ))}
              </div>
            </section>
          ))}
      </main>
    </div>
  );
}
