/**
 * TEMPORARY recovery tool. One-off after the 2026-05-28 sync data-loss
 * incident. Lets the user drop downloaded ISO PDFs (or the Export-All ZIP)
 * and rebuilds each document's generatedContent + status from the PDF text.
 *
 * SAFE TO DELETE this file + its route + dashboard link once recovery is done.
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useISO } from '../contexts/ISOContext';
import { ISO_DOCUMENTS } from '../lib/iso-documents';
import { motion } from 'framer-motion';
import { ArrowLeft, Upload, FileText, CheckCircle2, XCircle, Loader2, FileArchive } from 'lucide-react';
import { TriangleAlertIcon, UploadIcon } from '@portal/components/icons';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import * as pdfjsLib from 'pdfjs-dist';
import JSZip from 'jszip';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;

interface ParsedPdf {
  fileName: string;
  text: string;
  detectedTitle: string | null;
  detectedClause: string | null;
  matchedDocId: string | null;
  status: 'pending' | 'restored' | 'skipped' | 'error';
  errorMessage?: string;
}

function normalizeForCompare(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const normClause = (c: string) => c.replace(/\s+/g, '').replace(/[-_]/g, '/').toLowerCase();

// The clause a PDF is ABOUT, strongest evidence first. The first "Clause N"
// anywhere in the body is often a cross-reference to a different document, so it
// is only a hint (see matchDoc) and never an automatic match on its own.
function detectClauseFromText(text: string): { clause: string | null; strong: boolean } {
  // Footer written by pdf-export on every page: "Document: <title>  |  Clause <n>"
  const footer = text.match(/Document:\s*.+?\|\s*Clause\s+([\d.]+(?:\s*[\/-]\s*[\d.]+)?)/i);
  if (footer) return { clause: footer[1].trim(), strong: true };
  // Title line at the top of the export: "<clause>  <title>"
  const head = text.split('\n').slice(0, 15).join('\n').match(/^\s*(\d+\.\d+(?:\s*\/\s*\d+\.\d+)?)\s+\S/m);
  if (head) return { clause: head[1].trim(), strong: true };
  const body = text.match(/Clause[\s:]+([\d.]+(?:\s*\/\s*[\d.]+)?)/i);
  return { clause: body ? body[1].replace(/\.$/, '').trim() : null, strong: false };
}

function detectTitleFromText(text: string): string | null {
  const footer = text.match(/Document:\s*(.+?)\s*\|\s*Clause/i);
  if (footer && footer[1].trim().length >= 4 && !footer[1].includes('\u2026')) return footer[1].trim();
  // First non-empty line that isn't a table separator/document metadata
  for (const raw of text.split('\n').slice(0, 30)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[#|*\-=]+$/.test(line)) continue;
    if (/^document no/i.test(line)) continue;
    if (/^clause/i.test(line)) continue;
    if (/^version/i.test(line)) continue;
    if (line.length < 4 || line.length > 80) continue;
    return line.replace(/^#+\s*/, '').replace(/^\d+\.\d+(?:\s*\/\s*\d+\.\d+)?\s+/, '');
  }
  return null;
}

const titleAgrees = (docTitle: string, candidate: string | null) => {
  if (!candidate) return false;
  const a = normalizeForCompare(docTitle), b = normalizeForCompare(candidate);
  return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
};

function matchDoc(title: string | null, clause: string | null, clauseIsStrong: boolean, fileName: string, text: string): string | null {
  // Filename pattern from the app's own exports: "<Safe_Name>_Clause_<n>.pdf"
  const fnMatch = fileName.replace(/\.pdf$/i, '').match(/^(.+?)_Clause_(.+)$/i);
  const fnTitle = fnMatch?.[1]?.replace(/_/g, ' ').trim() ?? null;
  const fnClause = fnMatch?.[2]?.replace(/_/g, ' ').trim() ?? null;
  const textNorm = normalizeForCompare(text.slice(0, 6000));
  // The export strips punctuation from the title in the filename, so compare
  // on the same basis.
  const fnAgrees = (docTitle: string) => !!fnTitle && normalizeForCompare(docTitle.replace(/[^a-zA-Z0-9 ]/g, '')) === normalizeForCompare(fnTitle);
  // "Title agreement": the document's title is confirmed by the filename, the
  // detected title, or appears in the opening text of the PDF.
  const agrees = (docTitle: string) => fnAgrees(docTitle) || titleAgrees(docTitle, title) || textNorm.includes(normalizeForCompare(docTitle));

  const byClauseOf = (c: string | null) => (c ? ISO_DOCUMENTS.filter(d => normClause(d.clause) === normClause(c)) : []);

  // 1. Filename clause, 2. footer/title-line clause, 3. first body mention —
  //    each only auto-matches when the title agrees. Otherwise the file is
  //    left for a manual pick rather than overwriting the wrong document.
  for (const c of [fnClause, clauseIsStrong ? clause : null, clauseIsStrong ? null : clause]) {
    const hit = byClauseOf(c).find(d => agrees(d.title));
    if (hit) return hit.id;
  }

  // No usable clause: an exact title match is still safe.
  for (const t of [fnTitle, title]) {
    if (!t) continue;
    const exact = ISO_DOCUMENTS.filter(d => normalizeForCompare(d.title) === normalizeForCompare(t) || normalizeForCompare(d.title.replace(/[^a-zA-Z0-9 ]/g, '')) === normalizeForCompare(t));
    if (exact.length === 1) return exact[0].id;
  }
  return null;
}
async function extractPdfText(file: File | Blob): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    // Group items by Y so we preserve line breaks roughly.
    type Item = { str: string; transform: number[] };
    const items = tc.items as Item[];
    const byY = new Map<number, string[]>();
    for (const it of items) {
      const y = Math.round((it.transform?.[5] ?? 0) * 10) / 10;
      const row = byY.get(y) ?? [];
      row.push(it.str);
      byY.set(y, row);
    }
    const sortedY = Array.from(byY.keys()).sort((a, b) => b - a);
    pages.push(sortedY.map(y => byY.get(y)!.join(' ')).join('\n'));
  }
  return pages.join('\n\n');
}

async function parsePdfFile(name: string, blob: Blob | File): Promise<ParsedPdf> {
  try {
    const text = await extractPdfText(blob);
    const detectedTitle = detectTitleFromText(text);
    const { clause: detectedClause, strong } = detectClauseFromText(text);
    const matchedDocId = matchDoc(detectedTitle, detectedClause, strong, name, text);
    return { fileName: name, text, detectedTitle, detectedClause, matchedDocId, status: 'pending' };
  } catch (e: any) {
    return { fileName: name, text: '', detectedTitle: null, detectedClause: null, matchedDocId: null, status: 'error', errorMessage: e?.message || 'Parse failed' };
  }
}

export default function ComplianceRecoverPdfs() {
  const navigate = useNavigate();
  const { updateDocument, snapshotProfileFor, documents } = useISO();
  const [parsed, setParsed] = useState<ParsedPdf[]>([]);
  const [working, setWorking] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setWorking(true);
    try {
      const incoming: ParsedPdf[] = [];

      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.zip')) {
          // Unpack ZIP and process every .pdf inside.
          try {
            const zip = await JSZip.loadAsync(file);
            const entries: { name: string; blob: Blob }[] = [];
            await Promise.all(
              Object.values(zip.files).map(async (entry) => {
                if (entry.dir || !entry.name.toLowerCase().endsWith('.pdf')) return;
                const blob = await entry.async('blob');
                entries.push({ name: entry.name.split('/').pop() || entry.name, blob });
              })
            );
            for (const e of entries) incoming.push(await parsePdfFile(e.name, e.blob));
          } catch (err: any) {
            incoming.push({ fileName: file.name, text: '', detectedTitle: null, detectedClause: null, matchedDocId: null, status: 'error', errorMessage: 'ZIP read failed: ' + (err?.message || 'unknown') });
          }
        } else if (lower.endsWith('.pdf')) {
          incoming.push(await parsePdfFile(file.name, file));
        }
      }

      setParsed((prev) => [...prev, ...incoming]);
      toast.success(`Parsed ${incoming.length} file${incoming.length === 1 ? '' : 's'}`);
    } finally {
      setWorking(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const setMatch = (idx: number, docId: string | null) => {
    setParsed((prev) => prev.map((p, i) => i === idx ? { ...p, matchedDocId: docId, status: 'pending' } : p));
  };

  const restoredPayload = (p: ParsedPdf) => ({
    status: 'complete',
    progress: 100,
    generatedContent: p.text,
    messages: [{
      id: crypto.randomUUID(),
      role: 'assistant',
      content: `_(restored from ${p.fileName})_`,
      timestamp: new Date(),
    }],
  } as any);

  // Side effects (updateDocument, toasts) run OUTSIDE the state updater —
  // updaters must be pure and may run later or twice, which made the counts
  // wrong and the success toast fire on the error branch.
  const restoreOne = (idx: number) => {
    const p = parsed[idx];
    if (!p || p.status === 'restored') return;
    if (!p.matchedDocId || !p.text.trim()) {
      setParsed((prev) => prev.map((x, i) => i === idx ? { ...x, status: 'error', errorMessage: 'Pick a document and ensure text was extracted.' } : x));
      toast.error('Nothing restored — pick a document and make sure text was extracted');
      return;
    }
    updateDocument(p.matchedDocId, restoredPayload(p));
    snapshotProfileFor(p.matchedDocId);
    setParsed((prev) => prev.map((x, i) => i === idx ? { ...x, status: 'restored', errorMessage: undefined } : x));
    toast.success('Document restored');
  };

  const restoreAllMatched = () => {
    // Only PENDING items: skipped and errored files are left alone.
    const seenDocs = new Set<string>();
    const targets: number[] = [];
    let duplicates = 0;
    parsed.forEach((p, i) => {
      if (p.status !== 'pending' || !p.matchedDocId || !p.text.trim()) return;
      // Two files matched to the same document: restore the first only.
      if (seenDocs.has(p.matchedDocId)) { duplicates++; return; }
      seenDocs.add(p.matchedDocId);
      targets.push(i);
    });
    if (targets.length === 0) {
      toast.info('Nothing to restore — match each file to a document first');
      return;
    }
    for (const i of targets) {
      const p = parsed[i];
      updateDocument(p.matchedDocId!, restoredPayload(p));
      snapshotProfileFor(p.matchedDocId!);
    }
    const done = new Set(targets);
    setParsed((prev) => prev.map((x, i) => done.has(i) ? { ...x, status: 'restored' as const } : x));
    toast.success(`Restored ${targets.length} document${targets.length === 1 ? '' : 's'}${duplicates ? ` — ${duplicates} file${duplicates === 1 ? '' : 's'} left pending (same document matched twice)` : ''}`);
  };
  const skip = (idx: number) => setParsed((prev) => prev.map((p, i) => i === idx ? { ...p, status: 'skipped' } : p));

  return (
    <div
      className="min-h-full overflow-y-auto"
      data-local-dropzone
      onDragOver={(e) => { e.preventDefault(); }}
      onDrop={(e) => { e.preventDefault(); if (!working) handleFiles(e.dataTransfer.files); }}
    >
      <header className="border-b border-warning/40 bg-warning/5 px-6 py-4 sticky top-0 z-10 backdrop-blur">
        <div className="mx-auto max-w-4xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => navigate('/compliance')}>
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <div>
              <h1 className="text-base font-bold text-foreground flex items-center gap-2">
                <TriangleAlertIcon className="h-4 w-4 text-warning" />
                PDF Recovery <span className="text-[10px] uppercase tracking-widest rounded bg-warning/20 text-warning px-1.5 py-0.5">temporary</span>
              </h1>
              <p className="text-xs text-muted-foreground">Drop ISO PDFs (or the Export-All ZIP) to rebuild completed documents from disk.</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" className="gap-1.5 glow-gold" onClick={() => fileInputRef.current?.click()} disabled={working}>
              {working ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              Add files
            </Button>
            <input ref={fileInputRef} type="file" accept=".pdf,.zip" multiple className="hidden" onChange={(e) => handleFiles(e.target.files)} />
            <Button size="sm" variant="secondary" onClick={restoreAllMatched} disabled={parsed.length === 0}>
              Restore all matched
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-8 space-y-6">
        <div className="rounded-xl border border-warning/40 bg-warning/5 p-4 text-sm text-muted-foreground space-y-2">
          <p className="text-foreground font-semibold">How this works</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>PDFs downloaded from <span className="font-mono">/compliance/files</span> follow the pattern <span className="font-mono">&lt;Title&gt;_Clause_&lt;n&gt;.pdf</span>; the matcher uses that plus text in the page header.</li>
            <li>Restoring sets the doc to <span className="font-semibold">complete</span> with the extracted text as its content. Formatting (markdown tables, bold) won't survive — the text becomes the new source of truth and re-exports will be plain.</li>
            <li>Changes sync to the shared row immediately, so anyone refreshing <span className="font-mono">/compliance</span> sees the restored docs.</li>
          </ul>
        </div>

        {parsed.length === 0 && !working && (
          <div
            data-local-dropzone
            onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleFiles(e.dataTransfer.files); }}
            onClick={() => fileInputRef.current?.click()}
            className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-border py-16 text-center cursor-pointer hover:border-primary hover:bg-primary/5 transition-colors"
          >
            <UploadIcon className="h-10 w-10 text-muted-foreground/60 mb-3" />
            <p className="text-sm font-semibold text-foreground">Drop ISO PDFs or a ZIP here</p>
            <p className="text-xs text-muted-foreground">…or click to browse</p>
          </div>
        )}

        {parsed.map((p, idx) => (
          <motion.div
            key={idx}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className={`rounded-xl border p-4 ${
              p.status === 'restored' ? 'border-success/40 bg-success/5'
              : p.status === 'error'   ? 'border-destructive/40 bg-destructive/5'
              : p.status === 'skipped' ? 'border-border bg-secondary/20 opacity-60'
              : 'border-border card-gradient'
            }`}
          >
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  {p.fileName.toLowerCase().endsWith('.zip')
                    ? <FileArchive className="h-4 w-4 text-primary" />
                    : <FileText className="h-4 w-4 text-primary" />
                  }
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground truncate">{p.fileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {p.detectedTitle ? <>Detected: <span className="font-medium">{p.detectedTitle}</span></> : 'No title detected'}
                    {p.detectedClause ? <> · Clause {p.detectedClause}</> : null}
                    {' · '}{p.text.length.toLocaleString()} chars
                  </p>
                </div>
              </div>
              <div className="shrink-0">
                {p.status === 'restored' && <CheckCircle2 className="h-5 w-5 text-success" />}
                {p.status === 'error' && <XCircle className="h-5 w-5 text-destructive" />}
              </div>
            </div>

            {p.status === 'error' && p.errorMessage && (
              <p className="text-xs text-destructive mb-2">{p.errorMessage}</p>
            )}

            <div className="flex flex-wrap items-center gap-2 mb-2">
              <label className="text-xs text-muted-foreground">Restore to:</label>
              <select
                className="bg-secondary text-sm rounded px-2 py-1 border border-border min-w-[260px]"
                value={p.matchedDocId ?? ''}
                onChange={(e) => setMatch(idx, e.target.value || null)}
                disabled={p.status === 'restored'}
              >
                <option value="">— choose document —</option>
                {ISO_DOCUMENTS.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.title} (Clause {d.clause}) {documents.find(x => x.id === d.id)?.status === 'complete' ? '· currently complete' : ''}
                  </option>
                ))}
              </select>
              {p.status !== 'restored' && p.status !== 'skipped' && (
                <>
                  <Button size="sm" className="gap-1.5 text-xs" disabled={!p.matchedDocId} onClick={() => restoreOne(idx)}>
                    Restore
                  </Button>
                  <Button size="sm" variant="ghost" className="text-xs" onClick={() => skip(idx)}>Skip</Button>
                </>
              )}
            </div>

            {p.text && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer hover:text-foreground">Preview extracted text</summary>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap bg-background/60 p-3 rounded border border-border text-[11px] leading-relaxed">{p.text.slice(0, 4000)}{p.text.length > 4000 ? '\n…(truncated)…' : ''}</pre>
              </details>
            )}
          </motion.div>
        ))}
      </main>
    </div>
  );
}
