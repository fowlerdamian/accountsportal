import { useNavigate } from 'react-router-dom';
import { useISO } from '../contexts/ISOContext';
import { motion } from 'framer-motion';
import {
  FileText, Download, Loader2, Eye, Printer,
  ArrowLeft, PackageOpen, Paperclip, Trash2,
} from 'lucide-react';
import { ShieldCheck } from '@portal/components/icons';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { useState, useEffect } from 'react';
import JSZip from 'jszip';
import { loadHeaderConfig, generatePdf, savePdf, safeClauseForFilename } from '../lib/pdf-export';
import { EVIDENCE_BUCKET } from '../lib/evidence';
import { auditSupabase } from '../client';
import DriveSyncPanel from '../components/DriveSyncPanel';

const categoryLabels: Record<string, string> = { plan: 'Plan', do: 'Do', check: 'Check', act: 'Act' };

interface SupportingDocRow {
  id: string;
  title: string;
  clause: string;
  file_name: string | null;
  file_path: string | null;
  file_size: number | null;
  status: string;
  uploaded_at: string | null;
}

function formatFileSize(bytes: number | null): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ComplianceFileManager() {
  const { documents, companyProfile, updateDocument } = useISO();
  const navigate = useNavigate();
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [supportingDocs, setSupportingDocs] = useState<SupportingDocRow[]>([]);
  const [loadingSupportingDocs, setLoadingSupportingDocs] = useState(true);

  useEffect(() => {
    auditSupabase
      .from('compliance_supporting_docs')
      .select('id, title, clause, file_name, file_path, file_size, status, uploaded_at')
      .eq('status', 'uploaded')
      .order('clause')
      .then(({ data, error }) => {
        if (error) { console.error('[Compliance] failed to load supporting docs', error.message); toast.error('Could not load supporting documents'); }
        setSupportingDocs(data || []);
        setLoadingSupportingDocs(false);
      });
  }, []);

  // Blob URLs opened in a new tab must outlive this handler, but not forever.
  const openBlob = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    return w;
  };

  const completedDocs = documents
    .filter((d) => d.status === 'complete' && d.generatedContent)
    .sort((a, b) => {
      const order = ['plan', 'do', 'check', 'act'];
      return order.indexOf(a.category) - order.indexOf(b.category) || a.clause.localeCompare(b.clause);
    });

  const makePdf = async (doc: typeof completedDocs[0]) => {
    const hc = await loadHeaderConfig();
    return generatePdf({ title: doc.title, clause: doc.clause, generatedContent: doc.generatedContent! }, companyProfile, hc);
  };

  const handlePreview = async (doc: typeof completedDocs[0]) => {
    setLoadingId(doc.id);
    try {
      const pdf = await makePdf(doc);
      openBlob(pdf.output('blob'));
    } catch { toast.error('Failed to generate preview'); }
    finally { setLoadingId(null); }
  };

  const handlePrint = async (doc: typeof completedDocs[0]) => {
    setLoadingId(doc.id);
    try {
      const pdf = await makePdf(doc);
      const w = openBlob(pdf.output('blob'));
      if (w) w.addEventListener('load', () => w.print());
    } catch { toast.error('Failed to print'); }
    finally { setLoadingId(null); }
  };

  const handleSave = async (doc: typeof completedDocs[0]) => {
    setLoadingId(doc.id);
    try { const pdf = await makePdf(doc); savePdf(pdf, doc.title, doc.clause); }
    catch { toast.error('Failed to save PDF'); }
    finally { setLoadingId(null); }
  };

  const handleDownloadSupportingDoc = async (doc: SupportingDocRow) => {
    if (!doc.file_path) return;
    setLoadingId(doc.id);
    try {
      const { data, error } = await auditSupabase.storage.from('compliance-evidence').download(doc.file_path);
      if (error) throw error;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(data);
      link.download = doc.file_name || 'file';
      link.click();
      URL.revokeObjectURL(link.href);
    } catch { toast.error('Failed to download file'); }
    finally { setLoadingId(null); }
  };

  const handleDeleteSupportingDoc = async (doc: SupportingDocRow) => {
    setDeletingId(doc.id);
    try {
      // Both calls return { error } rather than throwing. Unchecked, this used to
      // report "File deleted" and clear the row while the file stayed in storage.
      if (doc.file_path) {
        const { error: rmError } = await auditSupabase.storage.from(EVIDENCE_BUCKET).remove([doc.file_path]);
        if (rmError) throw rmError;
      }
      const { error: rowError } = await auditSupabase.from('compliance_supporting_docs').update({
        file_name: null, file_path: null, file_size: null, status: 'required',
        uploaded_by: null, uploaded_at: null,
      }).eq('id', doc.id);
      if (rowError) throw rowError;
      setSupportingDocs((prev) => prev.filter((d) => d.id !== doc.id));
      toast.success('File deleted');
    } catch { toast.error('Failed to delete file'); }
    finally { setDeletingId(null); setConfirmDeleteId(null); }
  };

  const handleResetDocument = (docId: string) => {
    updateDocument(docId, { generatedContent: '', status: 'not_started', messages: [] });
    setConfirmDeleteId(null);
    toast.success('Document reset');
  };

  const handlePreviewSupportingDoc = async (doc: SupportingDocRow) => {
    if (!doc.file_path) return;
    setLoadingId(doc.id);
    try {
      // Signed URL — works whether or not the evidence bucket is public, and
      // doesn't require compliance evidence to be world-readable.
      const { data, error } = await auditSupabase.storage.from('compliance-evidence').createSignedUrl(doc.file_path, 3600);
      if (error || !data?.signedUrl) throw error ?? new Error('No URL');
      window.open(data.signedUrl, '_blank');
    } catch { toast.error('Failed to preview file'); }
    finally { setLoadingId(null); }
  };

  const handleExportAll = async () => {
    setIsExporting(true);
    try {
      const hc = await loadHeaderConfig();
      const zip = new JSZip();
      const proceduresFolder = zip.folder('Procedures');
      const evidenceFolder = zip.folder('Supporting Evidence');

      // Entry names must be unique and slash-free ("4.1 / 4.2" used to create a folder).
      const used = new Set<string>();
      const uniqueName = (name: string) => {
        let candidate = name;
        const dot = name.lastIndexOf('.');
        for (let i = 2; used.has(candidate.toLowerCase()); i++) {
          candidate = dot > 0 ? `${name.slice(0, dot)} (${i})${name.slice(dot)}` : `${name} (${i})`;
        }
        used.add(candidate.toLowerCase());
        return candidate;
      };
      let added = 0;
      let failed = 0;

      for (const doc of completedDocs) {
        const pdf = await generatePdf({ title: doc.title, clause: doc.clause, generatedContent: doc.generatedContent! }, companyProfile, hc);
        const safeName = doc.title.replace(/[^a-zA-Z0-9 ]/g, '').replace(/\s+/g, '_');
        proceduresFolder?.file(uniqueName(`${safeName}_Clause_${safeClauseForFilename(doc.clause)}.pdf`), pdf.output('blob'));
        added++;
      }

      for (const sd of supportingDocs) {
        if (!sd.file_path) continue;
        try {
          const { data, error } = await auditSupabase.storage.from(EVIDENCE_BUCKET).download(sd.file_path);
          if (error || !data) throw error ?? new Error('empty download');
          const fileName = (sd.file_name || 'file').replace(/[\\/:*?"<>|]/g, '_');
          evidenceFolder?.file(uniqueName(`Clause_${safeClauseForFilename(sd.clause || '')}_${fileName}`), data);
          added++;
        } catch (e: any) {
          console.warn('[Compliance] export skipped', sd.file_name, e?.message);
          failed++;
        }
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const businessName = (companyProfile?.companyName || 'Company').replace(/[^a-zA-Z0-9 ]/g, '').replace(/\s+/g, '_');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(zipBlob);
      link.download = `${businessName}_QMS_Procedures.zip`;
      link.click();
      URL.revokeObjectURL(link.href);
      if (failed > 0) toast.warning(`Exported ${added} file(s) — ${failed} evidence file(s) could not be downloaded`);
      else toast.success(`Exported ${added} file(s) as ZIP`);
    } catch { toast.error('Failed to export ZIP'); }
    finally { setIsExporting(false); }
  };

  const totalFiles = completedDocs.length + supportingDocs.length;

  return (
    <div className="min-h-full">
      <header className="border-b border-border px-6 py-5">
        <div className="mx-auto max-w-6xl flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => navigate('/compliance')} title="Back to Dashboard">
              <ArrowLeft className="h-4 w-4" />
            </Button>
            {companyProfile?.logoUrl ? (
              <img src={companyProfile.logoUrl} alt="Logo" className="h-10 w-10 rounded-lg object-contain bg-secondary p-1" />
            ) : (
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary">
                <ShieldCheck className="h-5 w-5 text-primary-foreground" />
              </div>
            )}
            <div>
              <h1 className="text-xl font-bold text-foreground">File Manager</h1>
              <p className="text-sm text-muted-foreground">Preview, print and save your QMS documents</p>
            </div>
          </div>
          <Button onClick={handleExportAll} disabled={isExporting || totalFiles === 0} className="glow-gold gap-2">
            {isExporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageOpen className="h-4 w-4" />}
            Export All
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        {/* Google Drive sync */}
        <DriveSyncPanel documents={documents} supportingDocs={supportingDocs} />

        {/* QMS Procedures */}
        <section className="mb-10">
          <h3 className="mb-3 text-xs font-bold uppercase tracking-widest text-muted-foreground">QMS Procedures ({completedDocs.length})</h3>
          {completedDocs.length === 0 ? (
            <div className="rounded-xl border border-border bg-secondary/10 p-6 text-center">
              <p className="text-sm text-muted-foreground">No completed documents yet.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {completedDocs.map((doc, idx) => (
                <motion.div
                  key={doc.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: idx * 0.03 }}
                  className="group flex items-center gap-4 rounded-xl border border-border bg-secondary/20 p-4 transition-all hover:border-primary/40 hover:bg-secondary/40"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                    <FileText className="h-5 w-5 text-primary" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-semibold text-foreground truncate">{doc.title}</h4>
                    <p className="text-xs text-muted-foreground">Clause {doc.clause} · {categoryLabels[doc.category]}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="sm" className="gap-1.5 h-8 text-xs" disabled={loadingId === doc.id} onClick={() => handlePreview(doc)}>
                      {loadingId === doc.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                      Preview
                    </Button>
                    <Button variant="ghost" size="sm" className="gap-1.5 h-8 text-xs" disabled={loadingId === doc.id} onClick={() => handlePrint(doc)}>
                      <Printer className="h-3.5 w-3.5" /> Print
                    </Button>
                    <Button variant="secondary" size="sm" className="gap-1.5 h-8 text-xs" disabled={loadingId === doc.id} onClick={() => handleSave(doc)}>
                      <Download className="h-3.5 w-3.5" /> Save
                    </Button>
                    {confirmDeleteId === doc.id ? (
                      <>
                        <Button variant="destructive" size="sm" className="h-8 text-xs" onClick={() => handleResetDocument(doc.id)}>Confirm</Button>
                        <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
                      </>
                    ) : (
                      <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive" onClick={() => setConfirmDeleteId(doc.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </motion.div>
              ))}
            </div>
          )}
        </section>

        {/* Supporting Evidence */}
        <section>
          <h3 className="mb-3 text-xs font-bold uppercase tracking-widest text-muted-foreground">Supporting Evidence ({supportingDocs.length})</h3>
          {loadingSupportingDocs ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : supportingDocs.length === 0 ? (
            <div className="rounded-xl border border-border bg-secondary/10 p-6 text-center">
              <p className="text-sm text-muted-foreground">No supporting documents uploaded yet.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {supportingDocs.map((sd, idx) => (
                <motion.div
                  key={sd.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: idx * 0.03 }}
                  className="group flex items-center gap-4 rounded-xl border border-border bg-secondary/20 p-4 transition-all hover:border-primary/40 hover:bg-secondary/40"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/30">
                    <Paperclip className="h-5 w-5 text-accent-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-semibold text-foreground truncate">{sd.title}</h4>
                    <p className="text-xs text-muted-foreground">
                      Clause {sd.clause} · {sd.file_name || 'No file'}{sd.file_size ? ` · ${formatFileSize(sd.file_size)}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="sm" className="gap-1.5 h-8 text-xs" disabled={!sd.file_path || loadingId === sd.id} onClick={() => handlePreviewSupportingDoc(sd)}>
                      <Eye className="h-3.5 w-3.5" /> Preview
                    </Button>
                    <Button variant="secondary" size="sm" className="gap-1.5 h-8 text-xs" disabled={!sd.file_path || loadingId === sd.id} onClick={() => handleDownloadSupportingDoc(sd)}>
                      {loadingId === sd.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      Save
                    </Button>
                    {confirmDeleteId === sd.id ? (
                      <>
                        <Button variant="destructive" size="sm" className="h-8 text-xs" disabled={deletingId === sd.id} onClick={() => handleDeleteSupportingDoc(sd)}>
                          {deletingId === sd.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Confirm'}
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
                      </>
                    ) : (
                      <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive" onClick={() => setConfirmDeleteId(sd.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </motion.div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
