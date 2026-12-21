import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useISO } from '../contexts/ISOContext';
import { AuditResult } from '../lib/iso-documents';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, CheckCircle2, XCircle, AlertTriangle, Loader2, Wrench, Upload } from 'lucide-react';
import { ShieldCheck, CheckedIcon, TriangleAlertIcon } from '@portal/components/icons';
import { Button } from '@/components/ui/button';
import { auditSupabase } from '../client';
import { supabase as portalSupabase } from '@portal/lib/supabase';
import { renderMarkdownToImages } from '../lib/render-preview';
import { toast } from 'sonner';

// "Required evidence not uploaded" findings are injected by the server for every
// missing record. Rewriting the document cannot fix them — only an upload can —
// so they are kept out of Apply Fix (they used to be badged "Fixed" and then
// came straight back on the next audit).
const isEvidenceFinding = (r: AuditResult) =>
  (r as any).kind === 'evidence' || /^\s*Required evidence not uploaded/i.test(r.finding || '');

// Read a function response without assuming it is JSON (a gateway timeout is HTML).
async function readJsonResponse(res: Response, what: string): Promise<any> {
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    throw new Error(data?.error || (res.status === 504 || res.status === 546
      ? `${what} timed out (${res.status}). Please try again.`
      : `${what} failed (${res.status}). Please try again.`));
  }
  if (!data) throw new Error(`${what} returned an unreadable response. Please try again.`);
  if (data.error) throw new Error(data.error);
  return data;
}

export default function ComplianceSelfAudit() {
  const navigate = useNavigate();
  const { docId } = useParams<{ docId: string }>();
  const { documents, auditResults, setAuditResults, updateDocument, companyProfile, snapshotProfileFor, markDocAudited } = useISO();
  const [isAuditing, setIsAuditing] = useState(false);
  const [fixingIds, setFixingIds] = useState<Set<string>>(new Set());
  const [fixingDocIds, setFixingDocIds] = useState<Set<string>>(new Set());
  const [fixedIds, setFixedIds] = useState<Set<string>>(new Set());
  const [auditProgress, setAuditProgress] = useState({ current: 0, total: 0 });

  // Single-document audit — only the document selected from the dashboard is audited.
  const targetDoc = documents.find((d) => d.id === docId);
  const completedDocs = targetDoc && targetDoc.status === 'complete' ? [targetDoc] : [];
  const findingKey = (result: AuditResult, index: number) => `${result.documentId}-${index}`;

  // Each audit run gets a token. Results from a run that is no longer current
  // (another document was opened, or the page was left) are discarded instead
  // of landing under the wrong document's header.
  const runTokenRef = useRef(0);

  // Start fresh whenever a different document is opened for audit.
  useEffect(() => {
    runTokenRef.current++;
    setAuditResults(null);
    setFixedIds(new Set());
    setIsAuditing(false);
    setAuditProgress({ current: 0, total: 0 });
    return () => { runTokenRef.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  const runAudit = async () => {
    if (isAuditing || fixingIds.size > 0) return;
    const myRun = ++runTokenRef.current;
    const auditedDocId = docId;
    const isCurrent = () => runTokenRef.current === myRun;
    setIsAuditing(true);
    setFixedIds(new Set());
    try {
      // Fetch supporting docs — non-critical, audit continues with empty data if it fails
      let supportingDocs: { document_id: string; title: string; status: string }[] = [];
      try {
        const { data } = await auditSupabase.from('compliance_supporting_docs').select('document_id, title, status');
        supportingDocs = data || [];
      } catch {
        // silently ignore — audit still runs without evidence status
      }

      const allDocTitles = documents.map((d) => d.title);

      const BATCH_SIZE = 3;
      const allResults: AuditResult[] = [];
      const batches: typeof completedDocs[] = [];
      for (let i = 0; i < completedDocs.length; i += BATCH_SIZE) batches.push(completedDocs.slice(i, i + BATCH_SIZE));

      setAuditProgress({ current: 0, total: completedDocs.length });

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      // iso-audit is staff-only (requireStaff): send the user's JWT, not the public key.
      const { data: { session } } = await portalSupabase.auth.getSession();
      if (!session) throw new Error('Your session has expired — sign in again.');

      let imagesCaptured = 0;
      for (let b = 0; b < batches.length; b++) {
        // Render each document to an image so the auditor can visually check formatting.
        const documentsPayload = await Promise.all(
          batches[b].map(async (d) => {
            // Page-sized slices keep long documents legible; the first slice is
            // also sent under the old single-image field for an older server.
            const renderedImages = await renderMarkdownToImages(d.generatedContent || '');
            const renderedImage = renderedImages[0] ?? null;
            if (renderedImage) imagesCaptured++;
            return {
              id: d.id, title: d.title, clause: d.clause, generatedContent: d.generatedContent,
              messages: d.messages.map((m) => ({ role: m.role, content: m.content })),
              requiredEvidence: supportingDocs
                .filter((sd) => sd.document_id === d.id)
                .map((sd) => ({ title: sd.title, uploaded: sd.status === 'uploaded' })),
              renderedImage,
              renderedImages,
            };
          })
        );
        if (!isCurrent()) return;
        const res = await fetch(`${supabaseUrl}/functions/v1/iso-audit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`,
            'apikey': supabaseKey,
          },
          body: JSON.stringify({ allDocTitles, documents: documentsPayload }),
        });
        const data = await readJsonResponse(res, 'The audit');
        if (!isCurrent()) return;
        // An audit that returns no result list is a failed audit, not a clean pass.
        if (!Array.isArray(data.results)) throw new Error('The audit returned no result list. Please try again.');
        // Never trust the echoed id: pin every finding to a document in this batch.
        const batchIds = new Set(batches[b].map((d) => d.id));
        for (const r of data.results as AuditResult[]) {
          if (!batchIds.has(r.documentId)) r.documentId = batches[b][0].id;
          const owner = batches[b].find((d) => d.id === r.documentId);
          if (owner) { r.documentTitle = r.documentTitle || owner.title; r.clause = r.clause || owner.clause; }
        }
        allResults.push(...data.results);
        setAuditProgress({ current: Math.min((b + 1) * BATCH_SIZE, completedDocs.length), total: completedDocs.length });
      }

      if (!isCurrent()) return;
      if (completedDocs.length > 0 && imagesCaptured === 0) {
        toast.warning('Visual preview could not be generated — audited text only.');
      }
      setAuditResults(allResults);
      if (auditedDocId) markDocAudited(auditedDocId);    } catch (e: any) {
      if (isCurrent()) toast.error(e.message || 'Audit failed. Please try again.');
    } finally {
      if (isCurrent()) setIsAuditing(false);
    }
  };

  const handleApplyFix = async (result: AuditResult, index: number) => {
    const doc = documents.find((d) => d.id === result.documentId);
    if (!doc?.generatedContent) { toast.error('Document content not found'); return; }

    const key = findingKey(result, index);
    setFixingIds((prev) => new Set(prev).add(key));
    setFixingDocIds((prev) => new Set(prev).add(result.documentId));
    try {
      const docFindings = auditResults
        ?.map((r, i) => ({ result: r, index: i }))
        .filter(({ result: r, index: i }) => r.documentId === result.documentId && r.status !== 'pass' && !isEvidenceFinding(r) && !fixedIds.has(findingKey(r, i))) || [];
      if (docFindings.length === 0) { toast.info('Nothing here can be fixed by rewriting the document.'); return; }

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      // apply-audit-fix is staff-only (requireStaff): send the user's JWT, not the public key.
      const { data: { session } } = await portalSupabase.auth.getSession();
      if (!session) throw new Error('Your session has expired — sign in again.');
      const fixRes = await fetch(`${supabaseUrl}/functions/v1/apply-audit-fix`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': supabaseKey,
        },
        body: JSON.stringify({
          documentTitle: doc.title,
          clause: doc.clause,
          currentContent: doc.generatedContent,
          finding: docFindings.map(f => f.result.finding).join('\n\n'),
          recommendation: docFindings.map(f => f.result.recommendation).join('\n\n'),
          companyProfile,
        }),
      });
      const data = await readJsonResponse(fixRes, 'The fix');
      if (typeof data.content !== 'string' || !data.content.trim()) throw new Error('The fix returned no document content — nothing was changed.');
      if (data.stop_reason === 'max_tokens' || data.truncated) throw new Error('The rewritten document was cut off — nothing was changed. Please try again.');
      // The server found nothing a rewrite can address (e.g. only missing-evidence
      // findings). Leave the document, its audit status and the badges alone.
      if (data.unchanged) {
        toast.info('These findings need evidence uploaded rather than a rewrite — the document was not changed.');
        return;
      }

      let cleanContent: string = data.content;
      const fenceMatch = cleanContent.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/);
      if (fenceMatch) cleanContent = fenceMatch[1];

      updateDocument(doc.id, { generatedContent: cleanContent });
      snapshotProfileFor(doc.id);
      setFixedIds((prev) => {
        const next = new Set(prev);
        docFindings.forEach((f) => next.add(findingKey(f.result, f.index)));
        return next;
      });
      toast.success(`${doc.title} updated with ${docFindings.length} fix(es) — re-run the audit to confirm`);    } catch (e: any) {
      toast.error(e.message || 'Failed to apply fix');
    } finally {
      setFixingIds((prev) => { const next = new Set(prev); next.delete(key); return next; });
      setFixingDocIds((prev) => { const next = new Set(prev); next.delete(result.documentId); return next; });
    }
  };

  const handleApplyAllFixes = async () => {
    if (!auditResults) return;
    const docGroups = new Map<string, { result: AuditResult; index: number }[]>();
    auditResults.forEach((r, i) => {
      if (r.status !== 'pass' && !isEvidenceFinding(r) && !fixedIds.has(findingKey(r, i))) {
        const group = docGroups.get(r.documentId) || [];
        group.push({ result: r, index: i });
        docGroups.set(r.documentId, group);
      }
    });
    if (docGroups.size === 0) { toast.info('No fixes to apply'); return; }
    for (const [, findings] of docGroups) await handleApplyFix(findings[0].result, findings[0].index);
  };

  const passCount    = auditResults?.filter((r) => r.status === 'pass').length || 0;
  const failCount    = auditResults?.filter((r) => r.status === 'fail').length || 0;
  const obsCount     = auditResults?.filter((r) => r.status === 'observation').length || 0;
  const totalFindings = auditResults?.length || 0;
  const fixableCount = auditResults?.filter((r, i) => (r.status === 'fail' || r.status === 'observation') && !isEvidenceFinding(r) && !fixedIds.has(findingKey(r, i))).length || 0;
  const evidenceCount = auditResults?.filter((r) => r.status !== 'pass' && isEvidenceFinding(r)).length || 0;

  const statusIcon = {
    pass:        <CheckCircle2 className="h-5 w-5 text-success" />,
    fail:        <XCircle className="h-5 w-5 text-destructive" />,
    observation: <AlertTriangle className="h-5 w-5 text-warning" />,
  };
  const statusBorder = {
    pass: 'border-success/30', fail: 'border-destructive/30', observation: 'border-warning/30',
  };

  return (
    <div className="h-full overflow-y-auto">
      <header className="border-b border-border px-6 py-5">
        <div className="mx-auto flex max-w-4xl items-center gap-4">
          <Button variant="ghost" size="icon" onClick={() => navigate('/compliance')}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary">
              <ShieldCheck className="h-5 w-5 text-primary-foreground" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-foreground">Self-Audit Tool</h1>
              <p className="text-sm text-muted-foreground">{targetDoc ? targetDoc.title : 'AI-powered ISO 9001 compliance audit'}</p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-8">
        {completedDocs.length === 0 ? (
          <div className="rounded-xl border border-border card-gradient p-12 text-center">
            <ShieldCheck className="mx-auto h-12 w-12 text-muted-foreground mb-4" />
            <h2 className="text-lg font-semibold text-foreground mb-2">Document Not Ready</h2>
            <p className="text-muted-foreground mb-6">This document must be completed before it can be audited.</p>
            <Button onClick={() => navigate('/compliance')}>Back to Dashboard</Button>
          </div>
        ) : !auditResults && !isAuditing ? (
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-border card-gradient p-8 text-center">
            <ShieldCheck className="mx-auto h-16 w-16 text-primary mb-6" />
            <h2 className="text-2xl font-bold text-foreground mb-3">Ready to Audit</h2>
            <p className="text-muted-foreground mb-2">Audit <span className="font-semibold text-foreground">{targetDoc?.title}</span> against ISO 9001:2015 Clause {targetDoc?.clause}.</p>
            <p className="text-sm text-muted-foreground mb-8">AI will thoroughly evaluate this document and report any findings.</p>
            <Button onClick={runAudit} className="gap-2 px-8 py-6 text-lg font-bold glow-gold" size="lg">
              <ShieldCheck className="h-5 w-5" /> START AUDIT
            </Button>
          </motion.div>
        ) : isAuditing ? (
          <div className="rounded-xl border border-border card-gradient p-8 text-center">
            <Loader2 className="mx-auto h-12 w-12 animate-spin text-primary mb-6" />
            <h2 className="text-xl font-bold text-foreground mb-4">AI Auditing in Progress...</h2>
            <p className="text-sm text-muted-foreground mb-6">Evaluating {targetDoc?.title} against ISO 9001:2015</p>
            {auditProgress.total > 0 && (
              <div className="mx-auto max-w-sm">
                <div className="flex justify-between text-xs text-muted-foreground mb-2">
                  <span>{auditProgress.current} of {auditProgress.total} documents audited</span>
                  <span>{Math.round((auditProgress.current / auditProgress.total) * 100)}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-secondary overflow-hidden">
                  <div
                    className="h-full rounded-full bg-primary transition-all duration-500"
                    style={{ width: `${(auditProgress.current / auditProgress.total) * 100}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        ) : auditResults ? (
          <div className="space-y-6">
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-border card-gradient p-6">
              <h2 className="text-lg font-bold text-foreground mb-4">Audit Summary — {totalFindings} finding{totalFindings !== 1 ? 's' : ''}</h2>
              {totalFindings === 0 ? (
                <div className="rounded-lg border border-success/30 bg-success/5 p-6 text-center">
                  <CheckedIcon className="mx-auto h-8 w-8 text-success mb-2" />
                  <p className="font-semibold text-foreground">No findings — all documents passed audit</p>
                  <p className="text-xs text-muted-foreground mt-1">Your QMS documentation meets ISO 9001:2015 requirements.</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4">
                  <div className="rounded-lg border border-warning/30 bg-warning/5 p-4 text-center">
                    <TriangleAlertIcon className="mx-auto h-6 w-6 text-warning mb-2" />
                    <p className="text-2xl font-bold text-foreground">{obsCount}</p>
                    <p className="text-xs text-muted-foreground">Observations</p>
                  </div>
                  <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-center">
                    <XCircle className="mx-auto h-6 w-6 text-destructive mb-2" />
                    <p className="text-2xl font-bold text-foreground">{failCount}</p>
                    <p className="text-xs text-muted-foreground">Fail</p>
                  </div>
                </div>
              )}
            </motion.div>

            <AnimatePresence>
              {auditResults.map((result, i) => {
                const key = findingKey(result, i);
                const needsUpload = result.status !== 'pass' && isEvidenceFinding(result);
                const isDocFixing = fixingDocIds.has(result.documentId) && !needsUpload;
                const isFixed = fixedIds.has(key) && !needsUpload;
                return (
                  <motion.div
                    key={key}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: i * 0.05 }}
                    className={`rounded-xl border p-5 ${statusBorder[result.status] ?? statusBorder.observation} card-gradient`}
                  >
                    <div className="flex items-start gap-3">
                      {isFixed ? <CheckCircle2 className="h-5 w-5 text-success" /> : (statusIcon[result.status] ?? statusIcon.observation)}
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <h3 className="font-semibold text-foreground">{result.documentTitle}</h3>
                          <span className="text-xs font-mono text-muted-foreground">Clause {result.clause}</span>
                          {isFixed && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-success/20 px-2 py-0.5 text-xs font-medium text-success">
                              <CheckCircle2 className="h-3 w-3" /> Fixed
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-muted-foreground mb-2">{result.finding}</p>
                        <p className="text-sm text-primary"><strong>Recommendation:</strong> {result.recommendation}</p>
                        {needsUpload && (
                          <Button size="sm" variant="outline" className="mt-3 gap-1.5" onClick={() => navigate('/compliance/supporting-docs')}>
                            <Upload className="h-3.5 w-3.5" /> Upload this record
                          </Button>
                        )}
                        {isDocFixing && (
                          <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1.5">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            Rewriting document with all fixes — this takes ~60 seconds, please wait…
                          </p>
                        )}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>

            <div className="flex gap-3">
              {fixableCount > 0 && (
                <Button onClick={handleApplyAllFixes} disabled={fixingIds.size > 0} className="gap-2 glow-gold">
                  {fixingIds.size > 0 ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />}
                  Apply All Fixes ({fixableCount})
                </Button>
              )}
              <Button onClick={() => { setAuditResults(null); setFixedIds(new Set()); }} variant="secondary" disabled={fixingIds.size > 0}>Re-run Audit</Button>
              <Button onClick={() => navigate('/compliance')}>Back to Dashboard</Button>
            </div>
            {evidenceCount > 0 && (
              <p className="text-xs text-muted-foreground">
                {evidenceCount} finding{evidenceCount === 1 ? '' : 's'} need{evidenceCount === 1 ? 's' : ''} a supporting record uploaded — rewriting the document cannot resolve {evidenceCount === 1 ? 'it' : 'them'}.
              </p>
            )}
          </div>
        ) : null}
      </main>
    </div>
  );
}
