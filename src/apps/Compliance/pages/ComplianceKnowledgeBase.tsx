import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@portal/lib/supabase';
import { useCompanyDomain } from '../lib/evidence';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, Globe, FileText, Trash2, Plus, Loader2, BookOpen, Upload, X } from 'lucide-react';
import { BookIcon } from '@portal/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;

const MAX_KB_CHARS = 60_000;
const MAX_PDF_PAGES = 200;

// functions.invoke() hides the response body on a non-2xx status; the function's
// own { error } message lives on error.context.
async function invokeErrorMessage(error: any, fallback: string): Promise<string> {
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return String(body.error);
  } catch { /* not JSON */ }
  return error?.message || fallback;
}

// Postgres text cannot hold NUL, and pdf.js regularly emits it — an insert with
// one in it used to be rejected server-side.
const cleanText = (s: string) => s.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').trim();

// Rebuild a page's text from pdf.js items using their positions. Joining every
// item with a space turned letter-spaced headings into "A U T O M O T I V E",
// which the AI could not match against anything.
function pageItemsToText(items: any[]): string {
  let out = '';
  let prev: any = null;
  for (const it of items) {
    const str: string = it?.str ?? '';
    if (prev) {
      const sameLine = Math.abs((it.transform?.[5] ?? 0) - (prev.transform?.[5] ?? 0)) < 2;
      if (prev.hasEOL || !sameLine) {
        out += '\n';
      } else {
        const gap = (it.transform?.[4] ?? 0) - ((prev.transform?.[4] ?? 0) + (prev.width ?? 0));
        const size = Math.abs(it.height || prev.height || 10);
        if (gap > size * 0.2 && !out.endsWith(' ') && !str.startsWith(' ')) out += ' ';
      }
    }
    out += str;
    if (str || it?.hasEOL) prev = it;
  }
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
}

interface KBItem {
  id: string;
  type: 'document' | 'website' | 'text';
  title: string;
  url?: string;
  file_name?: string;
  created_at: string;
  content: string;
}

export default function ComplianceKnowledgeBase() {
  const navigate = useNavigate();
  const [items, setItems] = useState<KBItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'idle' | 'website' | 'document'>('idle');
  const [urlInput, setUrlInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [ingesting, setIngesting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The knowledge base is scoped (by row-level security and by the edge
  // functions) to the domain of the SIGNED-IN user. Using the company-profile
  // email here meant an edited profile email made every item vanish.
  const companyDomain = useCompanyDomain();

  const fetchItems = async () => {
    if (!companyDomain) { setLoading(false); return; }
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('compliance_kb_items')
        .select('id, type, title, url, file_name, created_at, content')
        .eq('company_domain', companyDomain)
        .order('created_at', { ascending: false });
      if (error) throw error;
      setItems((data || []) as KBItem[]);
    } catch (err: any) {
      toast.error(`Failed to load knowledge base${err?.message ? `: ${err.message}` : ''}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchItems(); }, [companyDomain]);

  const handleDeleteItem = async (id: string) => {
    try {
      // A delete that row-level security filters out returns no error and no
      // rows — ask for the deleted row back so that case is not reported as success.
      const { data, error } = await supabase.from('compliance_kb_items').delete().eq('id', id).select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('You do not have permission to remove this item');
      setItems((prev) => prev.filter((i) => i.id !== id));
      toast.success('Item removed from knowledge base');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete item');
    }
  };

  const handleAddWebsite = async () => {
    if (!urlInput.trim()) { toast.error('Enter a URL'); return; }
    if (!companyDomain) { toast.error('Sign in again — could not determine your company'); return; }
    setIngesting(true);
    try {
      let url = urlInput.trim();
      if (!url.startsWith('http')) url = 'https://' + url;

      const { data, error } = await supabase.functions.invoke('kb-ingest', {
        body: { type: 'website', url, title: titleInput.trim() || undefined, companyDomain },
      });
      if (error) throw new Error(await invokeErrorMessage(error, 'Failed to add website'));
      if (data?.error || !data?.id) throw new Error(data?.error || 'The website was not saved');

      setItems((prev) => [data as KBItem, ...prev]);
      setUrlInput('');
      setTitleInput('');
      setMode('idle');
      toast.success('Website added to knowledge base');
    } catch (err: any) {
      toast.error(err.message || 'Failed to add website');
    } finally {
      setIngesting(false);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!companyDomain) { toast.error('Sign in again — could not determine your company'); return; }

    setIngesting(true);
    try {
      let content = '';
      let note = '';
      const lower = file.name.toLowerCase();

      if (file.type === 'application/pdf' || lower.endsWith('.pdf')) {
        const arrayBuffer = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES);
        const pages: string[] = [];
        let length = 0;
        let pagesRead = 0;
        for (let i = 1; i <= pageCount && length < MAX_KB_CHARS; i++) {
          const page = await pdf.getPage(i);
          const textContent = await page.getTextContent();
          const text = pageItemsToText(textContent.items as any[]);
          pages.push(text);
          length += text.length;
          pagesRead = i;
        }
        content = cleanText(pages.join('\n\n'));
        if (!content) {
          throw new Error('No text could be read from this PDF — it looks like a scan or image. Export it as a text PDF, or paste the content into a .txt file.');
        }
        if (pagesRead < pdf.numPages) note = ` (first ${pagesRead} of ${pdf.numPages} pages)`;
      } else if (file.type === 'text/plain' || lower.endsWith('.txt') || lower.endsWith('.md')) {
        content = cleanText(await file.text());
        if (!content) throw new Error('That file is empty');
      } else {
        toast.error('Supported formats: PDF, TXT, MD');
        return;
      }

      if (content.length > MAX_KB_CHARS) {
        content = content.slice(0, MAX_KB_CHARS);
        if (!note) note = ` (first ${MAX_KB_CHARS.toLocaleString()} characters)`;
      }

      const title = file.name.replace(/\.[^.]+$/, '');
      const { data, error } = await supabase.functions.invoke('kb-ingest', {
        body: { type: 'document', title, content, fileName: file.name, companyDomain },
      });
      if (error) throw new Error(await invokeErrorMessage(error, 'Failed to process document'));
      if (data?.error || !data?.id) throw new Error(data?.error || 'The document was not saved');

      setItems((prev) => [data as KBItem, ...prev]);
      setMode('idle');
      // Say so when only part of the file was stored — it used to be cut silently.
      if (note) toast.warning(`Document added${note}. Split a long document into parts to include all of it.`, { duration: 10_000 });
      else toast.success('Document added to knowledge base');
    } catch (err: any) {
      toast.error(err.message || 'Failed to process document');
    } finally {
      setIngesting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };
  const typeConfig = {
    document: { icon: FileText, label: 'Document', color: 'text-primary bg-primary/10' },
    website:  { icon: Globe,    label: 'Website',  color: 'text-accent bg-accent/20' },
    text:     { icon: BookOpen, label: 'Text',     color: 'text-success bg-success/10' },
  };

  return (
    <div className="min-h-full overflow-y-auto">
      <header className="border-b border-border px-6 py-4 sticky top-0 bg-background/80 backdrop-blur z-10">
        <div className="mx-auto max-w-4xl flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => navigate('/compliance')}>
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <div>
              <h1 className="text-base font-bold text-foreground flex items-center gap-2">
                <BookIcon className="h-4 w-4 text-primary" /> Knowledge Base
              </h1>
              <p className="text-xs text-muted-foreground">Context sources for AI document suggestions</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => { setMode('website'); setTitleInput(''); setUrlInput(''); }}>
              <Globe className="h-3.5 w-3.5" /> Add Website
            </Button>
            <Button size="sm" className="gap-1.5 glow-gold" onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> Upload Doc
            </Button>
            <input ref={fileInputRef} type="file" accept=".pdf,.txt,.md" className="hidden" onChange={handleFileSelect} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-6 py-6">
        {/* Add website panel */}
        <AnimatePresence>
          {mode === 'website' && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="mb-6 rounded-xl border border-border card-gradient p-5"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-semibold">Add Website</h3>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setMode('idle')}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="space-y-3">
                <div>
                  <Label className="text-xs">URL *</Label>
                  <Input
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://www.example.com/quality-policy"
                    className="mt-1"
                    onKeyDown={(e) => e.key === 'Enter' && handleAddWebsite()}
                  />
                </div>
                <div>
                  <Label className="text-xs">Title (optional — auto-detected)</Label>
                  <Input
                    value={titleInput}
                    onChange={(e) => setTitleInput(e.target.value)}
                    placeholder="Leave blank to use page title"
                    className="mt-1"
                  />
                </div>
                <Button onClick={handleAddWebsite} disabled={ingesting} className="gap-2">
                  {ingesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                  {ingesting ? 'Fetching…' : 'Add'}
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Ingesting overlay */}
        {ingesting && mode !== 'website' && (
          <div className="mb-6 flex items-center gap-3 rounded-xl border border-border card-gradient p-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            Processing document…
          </div>
        )}

        {/* Empty state */}
        {!loading && items.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <BookIcon className="h-12 w-12 text-muted-foreground/40 mb-4" />
            <h3 className="text-base font-semibold text-foreground mb-1">No sources yet</h3>
            <p className="text-sm text-muted-foreground max-w-xs">
              Add websites or upload documents. The AI will use them to suggest tailored answers when completing your ISO documents.
            </p>
          </div>
        )}

        {/* Loading */}
        {loading && (
          <div className="flex justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        )}

        {/* Items list */}
        <div className="space-y-3">
          {items.map((item) => {
            const cfg = typeConfig[item.type] || typeConfig.text;
            const Icon = cfg.icon;
            return (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex items-start gap-4 rounded-xl border border-border card-gradient p-4"
              >
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${cfg.color}`}>
                  <Icon className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="text-sm font-semibold text-foreground truncate">{item.title}</span>
                    <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full shrink-0 ${cfg.color}`}>{cfg.label}</span>
                  </div>
                  {item.url && (
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-xs text-muted-foreground hover:text-primary truncate block">
                      {item.url}
                    </a>
                  )}
                  {item.file_name && !item.url && (
                    <p className="text-xs text-muted-foreground">{item.file_name}</p>
                  )}
                  <p className="text-xs text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
                    {(item.content ?? '').slice(0, 200)}{(item.content ?? '').length > 200 ? '…' : ''}
                  </p>
                  <p className="text-[10px] text-muted-foreground/60 mt-1">
                    Added {item.created_at ? new Date(item.created_at).toLocaleDateString() : '—'}
                    {' · '}{(item.content ?? '').length.toLocaleString()} characters
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="shrink-0 h-8 w-8 text-muted-foreground hover:text-destructive"
                  onClick={() => handleDeleteItem(item.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </motion.div>
            );
          })}
        </div>
      </main>
    </div>
  );
}
