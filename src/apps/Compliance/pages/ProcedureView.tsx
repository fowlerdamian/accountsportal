import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowLeft, CheckCircle2, Eye, History, Pencil, Printer, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useAuth as usePortalAuth } from '@portal/context/AuthContext';
import {
  diffLines, formatDate, hasAcked, reviewOverdue, useAcknowledge, useAcks, useProcedureMutations,
  useProcedureVersions, useProcedures, useStaff, versionLabel,
} from '../lib/procedures';

const PRINT_CSS = `
  body { font: 11pt/1.5 Arial, Helvetica, sans-serif; color: #111; margin: 18mm; }
  h1 { font-size: 18pt; margin: 0 0 2mm; }
  h2 { font-size: 12pt; margin: 6mm 0 2mm; border-bottom: 1px solid #bbb; padding-bottom: 1mm; }
  h3 { font-size: 11pt; margin: 4mm 0 1mm; }
  .meta { font-size: 9pt; color: #444; margin-bottom: 6mm; }
  ol, ul { padding-left: 6mm; } li { margin: 1mm 0; }
  ol { counter-reset: step; list-style: none; padding-left: 0; }
  ol > li { counter-increment: step; display: flex; gap: 3mm; }
  ol > li::before { content: counter(step) "."; font-weight: bold; min-width: 6mm; }
  table { border-collapse: collapse; width: 100%; font-size: 10pt; }
  th, td { border: 1px solid #999; padding: 1.5mm 2mm; text-align: left; vertical-align: top; }
  input[type=checkbox], .step-no { display: none; }
  .flag { border: 1px solid #111; padding: 1mm 2mm; display: inline-block; font-weight: bold; }
`;

// Whether the nearest list is numbered — only numbered steps get a tick box.
const OrderedCtx = createContext(false);

export default function ProcedureView() {
  const { code } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = usePortalAuth();
  const email = (user?.email ?? '').toLowerCase();
  const { data: procedures, isLoading, error } = useProcedures();
  const procedure = procedures?.find((p) => p.code === code);
  const { data: versions } = useProcedureVersions(procedure?.id);
  const { data: acks } = useAcks();
  const { data: staff } = useStaff(email.split('@')[1]);
  const { approve, save } = useProcedureMutations();
  const acknowledge = useAcknowledge();
  const bodyRef = useRef<HTMLDivElement>(null);
  // Tick-off state for the numbered steps — a working aid for this visit only.
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [showDiff, setShowDiff] = useState(false);

  const viewing = params.get('v') ? Number(params.get('v')) : null;
  const past = viewing != null ? versions?.find((v) => v.version === viewing) : undefined;
  // Text shown: a past approved version, or the current one.
  const shown = past ?? procedure;
  const previous = useMemo(() => {
    if (!versions || !procedure) return undefined;
    if (past) return versions.find((v) => v.version === past.version - 1);
    // Current text vs the last approved text (itself, when nothing is pending).
    return versions.find((v) => v.version === (procedure.status === 'draft' ? procedure.version : procedure.version - 1));
  }, [versions, procedure, past]);
  const diff = useMemo(
    () => (showDiff && shown && previous ? diffLines(previous.body, shown.body) : null),
    [showDiff, shown, previous],
  );

  if (isLoading) return <p className="p-8 text-sm text-muted-foreground">Loading…</p>;
  if (error) return <p className="p-8 text-sm text-destructive">Could not load: {(error as Error).message}</p>;
  if (!procedure || !shown) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        No procedure with the code {code}. <Link className="text-primary underline" to="/compliance">Back to procedures</Link>
      </div>
    );
  }

  const isCurrent = !past;
  const mineAcked = hasAcked(acks, procedure, email);
  const currentAcks = (acks ?? []).filter((a) => a.procedure_id === procedure.id && a.version === procedure.version);
  const outstanding = (staff ?? []).filter((s) => !currentAcks.some((a) => a.user_email === s.email));
  const nameOf = (e: string) => staff?.find((s) => s.email === e)?.name ?? e;

  const meta: [string, string][] = past
    ? [
        ['Owner', past.owner || '—'],
        ['Version', `v${past.version} (superseded)`],
        ['Approved', `${formatDate(past.approved_at)} by ${past.approved_by ?? '—'}`],
        ['Change', past.change_note || '—'],
      ]
    : [
        ['Owner', procedure.owner || '—'],
        ['Version', versionLabel(procedure)],
        ['Approved', procedure.approved_at ? `${formatDate(procedure.approved_at)} by ${procedure.approved_by ?? '—'}` : 'Not yet approved'],
        ['Review due', `${formatDate(procedure.review_due)}${reviewOverdue(procedure) ? ' — overdue' : ''}`],
        ['Last changed', `${formatDate(procedure.updated_at)}${procedure.updated_by ? ` by ${procedure.updated_by}` : ''}`],
        ...(procedure.iso_clause ? [['ISO 9001 clause', procedure.iso_clause] as [string, string]] : []),
      ];

  const print = () => {
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w || !bodyRef.current) { toast.error('Allow pop-ups to print'); return; }
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    const flag = past ? `SUPERSEDED — v${past.version}` : procedure.status === 'draft' ? 'DRAFT — NOT APPROVED' : '';
    w.document.write(
      `<!doctype html><html><head><title>${esc(procedure.code)} ${esc(shown.title)}</title><style>${PRINT_CSS}</style></head><body>` +
      `<h1>${esc(procedure.code)} — ${esc(shown.title)}</h1>` +
      `<div class="meta">${meta.map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' &nbsp;·&nbsp; ')}` +
      `<br>Printed ${esc(formatDate(new Date().toISOString()))} — printed copies are uncontrolled; the portal holds the current version.` +
      `${flag ? `<br><span class="flag">${flag}</span>` : ''}</div>` +
      `${bodyRef.current.innerHTML}</body></html>`,
    );
    w.document.close();
    w.focus();
    w.print();
  };

  const restore = () => {
    if (!past) return;
    save.mutate({
      id: procedure.id,
      by: email || 'unknown',
      input: {
        code: procedure.code, title: past.title, area: past.area, summary: past.summary, owner: past.owner,
        iso_clause: past.iso_clause, body: past.body, change_note: `Restored from v${past.version}`,
      },
    }, {
      onSuccess: () => { toast.success(`v${past.version} restored as a draft — approve it to make it current`); setParams({}); },
      onError: (e) => toast.error((e as Error).message),
    });
  };

  const Step = ({ id, children }: { id: string; children?: ReactNode }) => {
    const done = ticked.has(id);
    return (
      <li className="flex gap-3 py-1.5 [counter-increment:step]">
        <input
          type="checkbox"
          checked={done}
          onChange={() => setTicked((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
          aria-label="Step done"
          className="mt-1 h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
        />
        <span className="step-no w-5 shrink-0 text-right font-mono text-xs leading-6 text-muted-foreground before:content-[counter(step)]" />
        <div className={`min-w-0 flex-1 ${done ? 'text-muted-foreground line-through' : ''}`}>{children}</div>
      </li>
    );
  };

  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => navigate('/compliance')}>
            <ArrowLeft className="mr-1.5 h-4 w-4" /> Procedures
          </Button>
          <div className="flex-1" />
          {ticked.size > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setTicked(new Set())}>
              <RotateCcw className="mr-1.5 h-4 w-4" /> Clear ticks
            </Button>
          )}
          {previous && (
            <Button variant={showDiff ? 'secondary' : 'outline'} size="sm" onClick={() => setShowDiff((v) => !v)}>
              <Eye className="mr-1.5 h-4 w-4" /> {showDiff ? 'Hide changes' : `Changes since v${previous.version}`}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={print} disabled={showDiff}>
            <Printer className="mr-1.5 h-4 w-4" /> Print
          </Button>
          {isCurrent && (
            <Button variant="outline" size="sm" onClick={() => navigate(`/compliance/p/${encodeURIComponent(procedure.code)}/edit`)}>
              <Pencil className="mr-1.5 h-4 w-4" /> Edit
            </Button>
          )}
          {isCurrent && procedure.status === 'draft' && (
            <Button
              size="sm"
              disabled={approve.isPending}
              onClick={() => approve.mutate({ procedure, by: email || 'unknown' }, {
                onSuccess: () => toast.success(`${procedure.code} approved as v${procedure.version + 1}`),
                onError: (e) => toast.error((e as Error).message),
              })}
            >
              <CheckCircle2 className="mr-1.5 h-4 w-4" /> Approve
            </Button>
          )}
          {past && (
            <Button size="sm" disabled={save.isPending} onClick={restore}>
              <History className="mr-1.5 h-4 w-4" /> Restore as draft
            </Button>
          )}
        </div>

        {past && (
          <div className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
            You are reading v{past.version}, which has been superseded.{' '}
            <button type="button" className="text-primary underline" onClick={() => setParams({})}>Go to the current version</button>
          </div>
        )}
        {isCurrent && procedure.status === 'draft' && (
          <div className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
            Draft — not approved.
            {procedure.version > 0 && (
              <> The approved text is{' '}
                <button type="button" className="text-primary underline" onClick={() => setParams({ v: String(procedure.version) })}>v{procedure.version}</button>.
              </>
            )}
            {procedure.change_note && <> Change: {procedure.change_note}</>}
          </div>
        )}

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_260px]">
          <article>
            <div className="mb-1 flex items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">{procedure.code}</span>
              <span className="text-xs text-muted-foreground">· {shown.area}</span>
              <Badge variant={isCurrent && procedure.status === 'approved' ? 'secondary' : 'outline'}>
                {past ? `v${past.version}` : versionLabel(procedure)}
              </Badge>
            </div>
            <h1 className="text-2xl font-bold text-foreground">{shown.title}</h1>
            {shown.summary && <p className="mt-1 text-sm text-muted-foreground">{shown.summary}</p>}

            {diff ? (
              <pre className="mt-6 overflow-x-auto whitespace-pre-wrap rounded-lg border border-border bg-card p-4 font-mono text-xs leading-relaxed">
                {diff.every((l) => l.kind === 'same') && <span className="text-muted-foreground">No changes to the text.{'\n\n'}</span>}
                {diff.map((l, i) => (
                  <span
                    key={i}
                    className={l.kind === 'add' ? 'block bg-success/15 text-foreground' : l.kind === 'del' ? 'block bg-destructive/15 text-muted-foreground line-through' : 'block text-muted-foreground'}
                  >
                    {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '- ' : '  '}{l.text || ' '}
                  </span>
                ))}
              </pre>
            ) : (
              <div ref={bodyRef} className="mt-6 text-sm leading-relaxed text-foreground">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    h2: ({ children }) => <h2 className="mb-2 mt-7 border-b border-border pb-1 text-base font-semibold">{children}</h2>,
                    h3: ({ children }) => <h3 className="mb-1 mt-5 text-sm font-semibold">{children}</h3>,
                    p: ({ children }) => <p className="my-2">{children}</p>,
                    ul: ({ children }) => (
                      <OrderedCtx.Provider value={false}><ul className="my-2 list-disc space-y-1 pl-5">{children}</ul></OrderedCtx.Provider>
                    ),
                    ol: ({ children }) => (
                      <OrderedCtx.Provider value={true}>
                        <ol className="my-2 [counter-reset:step] divide-y divide-border rounded-lg border border-border bg-card px-3">{children}</ol>
                      </OrderedCtx.Provider>
                    ),
                    li: function Li({ node, children }) {
                      const ordered = useContext(OrderedCtx);
                      const id = String(node?.position?.start.offset ?? '');
                      return ordered ? <Step id={id}>{children}</Step> : <li>{children}</li>;
                    },
                    a: ({ href, children }) => href?.startsWith('/') ? <Link to={href} className="text-primary underline">{children}</Link> : <a href={href} className="text-primary underline" target={href?.startsWith('http') ? '_blank' : undefined} rel="noreferrer">{children}</a>,
                    table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-left text-sm">{children}</table></div>,
                    th: ({ children }) => <th className="border border-border bg-card px-3 py-1.5 font-semibold">{children}</th>,
                    td: ({ children }) => <td className="border border-border px-3 py-1.5 align-top">{children}</td>,
                    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                  }}
                >
                  {shown.body}
                </ReactMarkdown>
              </div>
            )}

            {isCurrent && procedure.status === 'approved' && (
              <div className="mt-8 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm">
                {mineAcked ? (
                  <span className="flex items-center gap-2 text-muted-foreground">
                    <CheckCircle2 className="h-4 w-4 text-success" /> You have read and understood v{procedure.version}.
                  </span>
                ) : (
                  <>
                    <span className="flex-1 text-foreground">Confirm you have read and understood v{procedure.version}.</span>
                    <Button
                      size="sm"
                      disabled={acknowledge.isPending}
                      onClick={() => acknowledge.mutate(procedure, { onError: (e) => toast.error((e as Error).message) })}
                    >
                      I have read this
                    </Button>
                  </>
                )}
              </div>
            )}
          </article>

          <aside className="space-y-4 text-sm">
            <div className="rounded-lg border border-border bg-card p-4">
              <dl className="space-y-3">
                {meta.map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-xs uppercase tracking-wider text-muted-foreground">{k}</dt>
                    <dd className="break-words text-foreground">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="rounded-lg border border-border bg-card p-4">
              <h2 className="mb-2 text-xs uppercase tracking-wider text-muted-foreground">Version history</h2>
              {!versions?.length && <p className="text-muted-foreground">No approved version yet.</p>}
              <ul className="space-y-2">
                {versions?.map((v) => {
                  const current = procedure.status === 'approved' && v.version === procedure.version;
                  const active = past ? past.version === v.version : current;
                  return (
                    <li key={v.id}>
                      <button
                        type="button"
                        onClick={() => { setShowDiff(false); setParams(current ? {} : { v: String(v.version) }); }}
                        className={`w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/40 ${active ? 'bg-accent/40' : ''}`}
                      >
                        <span className="font-medium text-foreground">v{v.version}{current ? ' · current' : ''}</span>
                        <span className="block text-xs text-muted-foreground">{formatDate(v.approved_at)} · {nameOf(v.approved_by ?? '—')}</span>
                        {v.change_note && <span className="block text-xs text-muted-foreground">{v.change_note}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            {isCurrent && procedure.status === 'approved' && (
              <div className="rounded-lg border border-border bg-card p-4">
                <h2 className="mb-2 text-xs uppercase tracking-wider text-muted-foreground">
                  Read v{procedure.version} · {currentAcks.length}{staff ? ` of ${staff.length}` : ''}
                </h2>
                <ul className="space-y-1">
                  {currentAcks.map((a) => (
                    <li key={a.user_email} className="flex justify-between gap-2">
                      <span className="truncate text-foreground">{nameOf(a.user_email)}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatDate(a.acked_at)}</span>
                    </li>
                  ))}
                  {outstanding.map((s) => (
                    <li key={s.email} className="flex justify-between gap-2 text-muted-foreground">
                      <span className="truncate">{s.name}</span>
                      <span className="shrink-0 text-xs">Not yet</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}
