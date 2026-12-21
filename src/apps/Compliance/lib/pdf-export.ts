import { jsPDF } from 'jspdf';
import { auditSupabase } from '../client';

interface PdfDocumentData {
  title: string;
  clause: string;
  generatedContent: string;
}

interface CompanyProfileData {
  companyName?: string;
  logoUrl?: string | null;
  address?: string;
  suburb?: string;
  state?: string;
  postcode?: string;
  phone?: string;
  email?: string;
  website?: string;
  abn?: string;
  contactName?: string;
  contactTitle?: string;
  signatureDataUrl?: string | null;
}

interface HeaderConfig {
  logo_position: string;
  logo_size: number;
  company_name_size: number;
  show_address: boolean;
  show_phone: boolean;
  show_email: boolean;
  show_website: boolean;
  show_abn: boolean;
  accent_color: string;
}

const DEFAULT_HEADER_CONFIG: HeaderConfig = {
  logo_position: 'left',
  logo_size: 60,
  company_name_size: 18,
  show_address: true,
  show_phone: true,
  show_email: true,
  show_website: false,
  show_abn: false,
  accent_color: '#1a1a2e',
};

function getImageDimensions(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    // crossOrigin only needed for external URLs, not data URLs
    if (!url.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.src = url;
  });
}

function detectImageFormat(url: string): string {
  if (url.startsWith('data:image/png')) return 'PNG';
  if (url.startsWith('data:image/jpeg') || url.startsWith('data:image/jpg')) return 'JPEG';
  if (url.startsWith('data:image/webp')) return 'WEBP';
  if (url.startsWith('data:image/gif')) return 'GIF';
  return 'JPEG'; // default for canvas-compressed logos
}

export async function loadHeaderConfig(): Promise<HeaderConfig> {
  const { data } = await auditSupabase.from('compliance_header_config').select('*').limit(1).maybeSingle();
  return (data as HeaderConfig) || DEFAULT_HEADER_CONFIG;
}

// ── Text sanitising ──
// The built-in Helvetica/Times/Courier fonts only cover WinAnsi (cp1252). Anything
// else (≥, →, ✓, ☐ …) prints as garbage, so map the common ones to safe
// equivalents and replace whatever is left. Applied to EVERY string that reaches
// pdf.text / pdf.splitTextToSize (see generatePdf).
const GLYPH_MAP: Record<string, string> = {
  '\u2265': '>=', '\u2264': '<=', '\u2260': '!=', '\u2248': '~', '\u2212': '-',
  '\u2192': '->', '\u2190': '<-', '\u2194': '<->', '\u21D2': '=>', '\u21D0': '<=', '\u2191': '^', '\u2193': 'v',
  '\u2713': '[x]', '\u2714': '[x]', '\u2611': '[x]', '\u2705': '[x]',
  '\u2610': '[ ]', '\u25A1': '[ ]', '\u25A2': '[ ]',
  '\u2717': 'x', '\u2718': 'x', '\u2612': '[x]', '\u274C': 'x',
  '\u25CF': '\u2022', '\u25E6': '-', '\u25AA': '\u2022', '\u25A0': '\u2022', '\u2023': '\u2022', '\u2043': '-', '\u00B7': '\u00B7',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2015': '\u2014',
  '\u2032': "'", '\u2033': '"', '\u201B': "'", '\u201F': '"',
  '\u00A0': ' ', '\u2002': ' ', '\u2003': ' ', '\u2004': ' ', '\u2005': ' ', '\u2006': ' ', '\u2007': ' ', '\u2008': ' ', '\u2009': ' ', '\u200A': ' ', '\u202F': ' ', '\u205F': ' ', '\u3000': ' ',
  '\u200B': '', '\u200C': '', '\u200D': '', '\u2060': '', '\uFEFF': '', '\uFE0F': '', '\u00AD': '',
  '\u2082': '2', '\u2083': '3', '\u2081': '1', '\u2080': '0',
  '\u26A0': '!', '\u2022': '\u2022',
};
// cp1252 characters that live outside Latin-1 but ARE in the standard fonts.
const WINANSI_EXTRA = '\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178';

export function pdfSafe(input: string): string {
  if (!input) return input;
  let out = '';
  for (const ch of input) {
    const mapped = GLYPH_MAP[ch];
    if (mapped !== undefined) { out += mapped; continue; }
    const code = ch.codePointAt(0)!;
    if (ch === '\n' || ch === '\r') { out += ch; continue; }
    if (ch === '\t') { out += '    '; continue; }
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff) || WINANSI_EXTRA.includes(ch)) { out += ch; continue; }
    // Decompose accented letters outside Latin-1 (ā → a); drop combining marks.
    const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    if (base && base !== ch && /^[\x20-\x7e]+$/.test(base)) { out += base; continue; }
    if (code >= 0x300 && code <= 0x36f) continue;
    out += code > 0xffff ? '' : '?'; // emoji are dropped, other unknowns are visible
  }
  return out;
}

// ── Markdown-aware content rendering ──

interface ParsedBlock {
  type: 'heading1' | 'heading2' | 'heading3' | 'bullet' | 'numbered' | 'paragraph' | 'blank' | 'table' | 'blockquote' | 'code';
  text: string;
  number?: number;
  /** Nesting level for list items (0 = top level). */
  level?: number;
  tableRows?: string[][];
  tableHeader?: string[];
}

const listLevel = (leading: string) => Math.min(3, Math.floor(leading.replace(/\t/g, '    ').length / 2));

export function parseMarkdownBlocks(content: string): ParsedBlock[] {
  const lines = content.split('\n');
  const blocks: ParsedBlock[] = [];
  // Counters per nesting level. NOT reset by a blank line — a "loose" list
  // (items separated by blank lines) is still one list and used to print "1."
  // for every item.
  let counters: number[] = [];
  const resetLists = () => { counters = []; };
  let inCode = false;
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trimEnd();

    // Fenced code block: print the contents verbatim, without the fences.
    if (/^\s*(```|~~~)/.test(line)) {
      inCode = !inCode;
      resetLists();
      i++;
      continue;
    }
    if (inCode) {
      blocks.push({ type: 'code', text: raw.replace(/\t/g, '    ') });
      i++;
      continue;
    }

    // Check for table: line starts with | and contains at least one more |
    if (line.trim().startsWith('|') && line.trim().indexOf('|', 1) > 0) {
      const tableRows: string[][] = [];
      let hasHeader = false;

      while (i < lines.length) {
        const tLine = lines[i].trimEnd();
        if (!tLine.trim().startsWith('|')) break;

        // Check if this is a separator line (|---|---|)
        if (/^\|[\s:]*-+[\s:]*(\|[\s:]*-+[\s:]*)*\|?\s*$/.test(tLine.trim())) {
          hasHeader = true;
          i++;
          continue;
        }

        // Split by | and drop the empty first/last cells from leading/trailing |
        const rawCells = tLine.trim().split(/(?<!\\)\|/);
        const parsedCells: string[] = [];
        for (let ci = 0; ci < rawCells.length; ci++) {
          const cell = rawCells[ci].trim();
          if (ci === 0 && cell === '') continue;
          if (ci === rawCells.length - 1 && cell === '') continue;
          parsedCells.push(stripInlineMarkdown(cell.replace(/\\\|/g, '|')));
        }

        tableRows.push(parsedCells);
        i++;
      }

      if (hasHeader && tableRows.length > 0) {
        // First row was the header
        blocks.push({ type: 'table', text: '', tableHeader: tableRows[0], tableRows: tableRows.slice(1) });
      } else {
        blocks.push({ type: 'table', text: '', tableRows });
      }
      resetLists();
      continue;
    }

    if (line.trim() === '') {
      blocks.push({ type: 'blank', text: '' });
      i++;
      continue;
    }

    let m: RegExpMatchArray | null;

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const text = line.replace(/^\s*>\s?/, '').trim();
      blocks.push({ type: 'blockquote', text: stripInlineMarkdown(text) });
      resetLists();
    // Headings (handle #### and deeper as h3 since PDF only supports 3 levels)
    } else if ((m = line.match(/^#{4,6}\s+(.*)$/))) {
      blocks.push({ type: 'heading3', text: stripInlineMarkdown(m[1].trim()) });
      resetLists();
    } else if (line.startsWith('### ')) {
      blocks.push({ type: 'heading3', text: stripInlineMarkdown(line.slice(4).trim()) });
      resetLists();
    } else if (line.startsWith('## ')) {
      blocks.push({ type: 'heading2', text: stripInlineMarkdown(line.slice(3).trim()) });
      resetLists();
    } else if (line.startsWith('# ')) {
      blocks.push({ type: 'heading1', text: stripInlineMarkdown(line.slice(2).trim()) });
      resetLists();
    // Horizontal rule / separator lines (a line of underscores is a fill-in
    // blank, not a rule — it falls through to paragraph)
    } else if (/^-{3,}$/.test(line.trim()) || /^\*{3,}$/.test(line.trim())) {
      resetLists();
    // Bullet points (nested bullets keep their indent)
    } else if ((m = line.match(/^(\s*)[-*•+]\s+(.*)$/))) {
      const level = listLevel(m[1]);
      counters.length = Math.min(counters.length, level + 1); // deeper numbering ends here
      blocks.push({ type: 'bullet', text: stripInlineMarkdown(m[2].trim()), level });
    // Numbered lists
    } else if ((m = line.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) {
      const level = listLevel(m[1]);
      counters.length = Math.min(counters.length, level + 1);
      // Like CommonMark: the first item sets the start, later items increment.
      counters[level] = counters[level] ? counters[level] + 1 : parseInt(m[2], 10) || 1;
      blocks.push({ type: 'numbered', text: stripInlineMarkdown(m[3].trim()), number: counters[level], level });
    // Bold-only lines treated as sub-headings
    } else if (/^\*\*[^*]+\*\*:?$/.test(line.trim())) {
      blocks.push({ type: 'heading3', text: stripInlineMarkdown(line.trim()) });
      resetLists();
    } else {
      blocks.push({ type: 'paragraph', text: stripInlineMarkdown(line.trim()) });
      // An indented continuation line belongs to the list item above it.
      if (!/^\s{2,}/.test(raw)) resetLists();
    }
    i++;
  }

  return blocks;
}

export function stripInlineMarkdown(text: string): string {
  return text
    // <br> → real line break (splitTextToSize honours \n)
    .replace(/<br\s*\/?>/gi, '\n')
    // images / links: keep the label, show the target
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"[^"]*")?\)/g, (_m, label: string, u1: string, u2: string) => {
      const url = u1 || u2 || '';
      if (!url || url.startsWith('#')) return label;
      return label.trim() === url || `mailto:${label.trim()}` === url ? label : `${label} (${url})`;
    })
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, '$1')
    .replace(/(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])/g, '$1')
    // Underscore emphasis only at word boundaries: snake_case, e-mail addresses
    // and fill-in blanks (runs of underscores) must survive.
    .replace(/(?<![\w_])__(?![\s_])(.+?)(?<![\s_])__(?![\w_])/g, '$1')
    .replace(/(?<![\w_])_(?![\s_])(.+?)(?<![\s_])_(?![\w_])/g, '$1')
    .replace(/~~(.+?)~~/g, '$1');
}

// ── Footer ──

function drawFooter(
  pdf: jsPDF,
  docTitle: string,
  clause: string,
  pageNum: number,
  totalPages: number,
  companyName: string,
  _accentR: number,
  _accentG: number,
  _accentB: number
) {
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 20;
  const footerY = pageHeight - 14;

  // Separator line
  pdf.setDrawColor(200, 200, 200);
  pdf.setLineWidth(0.3);
  pdf.line(margin, footerY - 4, pageWidth - margin, footerY - 4);

  pdf.setFontSize(7);
  pdf.setTextColor(140, 140, 140);
  pdf.setFont('helvetica', 'normal');

  const centre = pdfSafe(`© ${companyName}`);
  const right = `Page ${pageNum} of ${totalPages}`;
  const centreW = pdf.getTextWidth(centre);

  // Left: Document title + clause — shortened so it can never run into the
  // centred company name.
  const leftMax = Math.max(20, pageWidth / 2 - centreW / 2 - margin - 3);
  const suffix = `  |  Clause ${clause}`;
  let title = pdfSafe(docTitle);
  let left = `Document: ${title}${suffix}`;
  while (pdf.getTextWidth(pdfSafe(left)) > leftMax && title.length > 4) {
    title = title.slice(0, -2).trimEnd();
    left = `Document: ${title}\u2026${suffix}`;
  }
  pdf.text(left, margin, footerY);

  // Center: company
  pdf.text(centre, pageWidth / 2, footerY, { align: 'center' });

  // Right: page
  pdf.text(right, pageWidth - margin, footerY, { align: 'right' });
}

// ── Main PDF generation ──

export async function generatePdf(
  doc: PdfDocumentData,
  companyProfile: CompanyProfileData | null,
  hc: HeaderConfig
): Promise<jsPDF> {
  const pdf = new jsPDF();

  // Route every string through pdfSafe — one choke point instead of ~30 call sites.
  const rawText = pdf.text.bind(pdf) as (...a: any[]) => jsPDF;
  const rawSplit = pdf.splitTextToSize.bind(pdf) as (...a: any[]) => any;
  const safe = (t: any) => (Array.isArray(t) ? t.map((x) => (typeof x === 'string' ? pdfSafe(x) : x)) : typeof t === 'string' ? pdfSafe(t) : t);
  (pdf as any).text = (t: any, ...rest: any[]) => rawText(safe(t), ...rest);
  (pdf as any).splitTextToSize = (t: any, ...rest: any[]) => rawSplit(safe(t), ...rest);

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 20;
  const contentWidth = pageWidth - margin * 2;
  const footerBuffer = 22; // space reserved for footer
  const pageBottom = pageHeight - footerBuffer;
  const pageTop = 20;
  let y = 15;

  const accentColor = /^#[0-9a-f]{6}$/i.test(hc.accent_color || '') ? hc.accent_color : '#1a1a2e';
  const r = parseInt(accentColor.slice(1, 3), 16);
  const g = parseInt(accentColor.slice(3, 5), 16);
  const b = parseInt(accentColor.slice(5, 7), 16);

  const companyName = companyProfile?.companyName || 'Company';

  // ── Page header ──
  y += 8;

  const position = hc.logo_position === 'right' || hc.logo_position === 'center' ? hc.logo_position : 'left';
  const addressLine = hc.show_address && companyProfile?.address
    ? `${companyProfile.address}${companyProfile.suburb ? `, ${companyProfile.suburb}` : ''} ${companyProfile.state || ''} ${companyProfile.postcode || ''}`.replace(/\s+/g, ' ').trim()
    : '';
  const contactParts: string[] = [];
  if (hc.show_phone && companyProfile?.phone) contactParts.push(`Ph: ${companyProfile.phone}`);
  if (hc.show_email && companyProfile?.email) contactParts.push(companyProfile.email);
  if (hc.show_website && companyProfile?.website) contactParts.push(companyProfile.website);
  if (hc.show_abn && companyProfile?.abn) contactParts.push(`ABN: ${companyProfile.abn}`);
  const contactLine = contactParts.join('  |  ');

  /** Company name + details; returns the y just below the last line drawn. */
  function drawHeaderText(x: number, align: 'left' | 'center' | 'right', topY: number, nameSize: number, detailSize: number, maxWidth: number): number {
    let ty = topY;
    pdf.setFontSize(nameSize);
    pdf.setTextColor(r, g, b);
    pdf.setFont('helvetica', 'bold');
    const nameLh = nameSize * 0.42;
    for (const nl of pdf.splitTextToSize(companyName, maxWidth) as string[]) {
      pdf.text(nl, x, ty, { align });
      ty += nameLh;
    }
    ty += 1;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(detailSize);
    pdf.setTextColor(120, 120, 120);
    for (const detail of [addressLine, contactLine]) {
      if (!detail) continue;
      for (const dl of pdf.splitTextToSize(detail, maxWidth) as string[]) {
        pdf.text(dl, x, ty, { align });
        ty += 4;
      }
    }
    return ty;
  }

  // Logo — a failure here (remote URL blocked by CORS, unsupported format…)
  // must only cost the image, never the company name and details.
  let logoDrawn = false;
  let logoWidth = 0;
  let logoHeight = 0;
  if (companyProfile?.logoUrl) {
    try {
      const imgDims = await getImageDimensions(companyProfile.logoUrl);
      logoHeight = Math.min((hc.logo_size || 60) * 0.4, 25);
      logoWidth = imgDims && imgDims.height > 0 ? logoHeight * (imgDims.width / imgDims.height) : logoHeight;
      // Cap the width so a wide wordmark cannot push the text off the page.
      const maxLogoWidth = position === 'center' ? contentWidth * 0.6 : contentWidth * 0.4;
      if (logoWidth > maxLogoWidth) {
        logoHeight *= maxLogoWidth / logoWidth;
        logoWidth = maxLogoWidth;
      }
      const logoX = position === 'right' ? pageWidth - margin - logoWidth
        : position === 'center' ? (pageWidth - logoWidth) / 2
        : margin;
      pdf.addImage(companyProfile.logoUrl, detectImageFormat(companyProfile.logoUrl), logoX, y, logoWidth, logoHeight);
      logoDrawn = true;
    } catch (e) {
      console.warn('[pdf-export] logo could not be added — header text only', e);
    }
  }

  if (logoDrawn) {
    const nameSize = Math.min(hc.company_name_size || 18, 14);
    if (position === 'center') {
      // Stack the text BELOW a centred logo (it used to print on top of it).
      const textBottom = drawHeaderText(pageWidth / 2, 'center', y + logoHeight + 6, nameSize, 7.5, contentWidth);
      y = textBottom + 1;
    } else {
      const textX = position === 'right' ? pageWidth - margin - logoWidth - 4 : margin + logoWidth + 4;
      const textBottom = drawHeaderText(textX, position, y + 6, nameSize, 7.5, contentWidth - logoWidth - 4);
      y = Math.max(y + logoHeight + 6, textBottom + 2);
    }
  } else {
    const nameX = position === 'center' ? pageWidth / 2 : position === 'right' ? pageWidth - margin : margin;
    y = drawHeaderText(nameX, position, y, hc.company_name_size || 18, 8, contentWidth);
  }

  // Separator
  y += 2;
  pdf.setDrawColor(200, 200, 200);
  pdf.setLineWidth(0.3);
  pdf.line(margin, y, pageWidth - margin, y);
  y += 10;

  // ── Document title (like "3.5 Participation and Consultation Policy") ──
  pdf.setFontSize(15);
  pdf.setTextColor(30, 30, 30);
  pdf.setFont('helvetica', 'bold');
  const titleLines = pdf.splitTextToSize(`${doc.clause}  ${doc.title}`, contentWidth);
  for (const tl of titleLines) {
    pdf.text(tl, margin, y);
    y += 7;
  }
  y += 6;

  // ── Content blocks ──
  const blocks = parseMarkdownBlocks(doc.generatedContent || '');

  function checkNewPage(needed: number) {
    if (y + needed > pageBottom) {
      pdf.addPage();
      y = pageTop;
    }
  }

  for (const block of blocks) {
    switch (block.type) {
      case 'blank':
        y += 3;
        break;

      case 'heading1': {
        checkNewPage(14);
        y += 4;
        pdf.setFontSize(13);
        pdf.setTextColor(r, g, b);
        pdf.setFont('helvetica', 'bold');
        const h1Lines = pdf.splitTextToSize(block.text.toUpperCase(), contentWidth);
        for (const hl of h1Lines) {
          checkNewPage(7);
          pdf.text(hl, margin, y);
          y += 7;
        }
        y += 2;
        break;
      }

      case 'heading2': {
        checkNewPage(12);
        y += 3;
        pdf.setFontSize(11);
        pdf.setTextColor(30, 30, 30);
        pdf.setFont('helvetica', 'bold');
        const h2Lines = pdf.splitTextToSize(block.text, contentWidth);
        for (const hl of h2Lines) {
          checkNewPage(6);
          pdf.text(hl, margin, y);
          y += 6;
        }
        y += 2;
        break;
      }

      case 'heading3': {
        checkNewPage(10);
        y += 2;
        pdf.setFontSize(10);
        pdf.setTextColor(50, 50, 50);
        pdf.setFont('helvetica', 'bold');
        const h3Lines = pdf.splitTextToSize(block.text, contentWidth);
        for (const hl of h3Lines) {
          checkNewPage(5.5);
          pdf.text(hl, margin, y);
          y += 5.5;
        }
        y += 1.5;
        break;
      }

      case 'bullet': {
        checkNewPage(6);
        pdf.setFontSize(10);
        pdf.setTextColor(40, 40, 40);
        pdf.setFont('helvetica', 'normal');
        const nest = (block.level ?? 0) * 6;
        const bulletIndent = margin + 6 + nest;
        const bulletTextWidth = contentWidth - 10 - nest;
        const bLines = pdf.splitTextToSize(block.text, bulletTextWidth);
        // Draw bullet character (a dash for nested levels)
        pdf.text((block.level ?? 0) > 0 ? '-' : '•', margin + 2 + nest, y);
        for (let i = 0; i < bLines.length; i++) {
          checkNewPage(5);
          pdf.text(bLines[i], bulletIndent, y);
          y += 5;
        }
        y += 1;
        break;
      }

      case 'numbered': {
        checkNewPage(6);
        pdf.setFontSize(10);
        pdf.setTextColor(40, 40, 40);
        pdf.setFont('helvetica', 'normal');
        const nest = (block.level ?? 0) * 6;
        const label = `${block.number}.`;
        const numIndent = margin + nest + Math.max(8, pdf.getTextWidth(label) + 3);
        const numTextWidth = pageWidth - margin - numIndent - 2;
        const nLines = pdf.splitTextToSize(block.text, numTextWidth);
        pdf.text(label, margin + 1 + nest, y);
        for (let i = 0; i < nLines.length; i++) {
          checkNewPage(5);
          pdf.text(nLines[i], numIndent, y);
          y += 5;
        }
        y += 1;
        break;
      }

      case 'table': {
        const allRows = block.tableHeader
          ? [block.tableHeader, ...(block.tableRows || [])]
          : (block.tableRows || []);
        if (allRows.length === 0) break;

        const numCols = Math.max(1, ...allRows.map(row => row.length));
        const colWidth = contentWidth / numCols;
        const cellPadding = 2;
        const lineHeight = 4.5;
        const baseRowHeight = 7;
        const rowTopOffset = 4.5;      // row box starts this far above the first baseline
        const rowExtra = 2.5;          // box height beyond the text lines
        // Lines of a row that fit when the first baseline sits at `atY`.
        const linesThatFit = (atY: number) => Math.floor((pageBottom - (atY - rowTopOffset) - rowExtra) / lineHeight);
        const maxLinesPerPage = linesThatFit(pageTop);

        // Check if full table fits, else at least ensure header + 1 row
        checkNewPage(baseRowHeight * Math.min(allRows.length, 3) + 4);

        for (let ri = 0; ri < allRows.length; ri++) {
          const row = allRows[ri];
          const isHeader = !!block.tableHeader && ri === 0;

          // Wrap every cell and size the row to the tallest cell. Measure in the
          // font the row is DRAWN in — bold header text is wider than normal.
          pdf.setFontSize(9);
          pdf.setFont('helvetica', isHeader ? 'bold' : 'normal');
          const maxCellWidth = colWidth - cellPadding * 2;
          const wrapped: string[][] = [];
          let maxLines = 1;
          for (let ci = 0; ci < numCols; ci++) {
            const lines = pdf.splitTextToSize(row[ci] || '', maxCellWidth) as string[];
            wrapped.push(lines.length ? lines : ['']);
            if (lines.length > maxLines) maxLines = lines.length;
          }

          // Keep a row whole when it fits on one page; a row taller than a page
          // is split across pages (it used to run through the footer and off
          // the sheet).
          if (maxLines <= maxLinesPerPage) {
            if (linesThatFit(y) < maxLines) { pdf.addPage(); y = pageTop; }
          } else if (linesThatFit(y) < 3) {
            pdf.addPage();
            y = pageTop;
          }

          let offset = 0;
          while (offset < maxLines) {
            let fit = linesThatFit(y);
            if (fit < 1) { pdf.addPage(); y = pageTop; fit = linesThatFit(y); }
            const count = Math.max(1, Math.min(fit, maxLines - offset));
            const segHeight = Math.max(baseRowHeight, count * lineHeight + rowExtra);

            // Row background
            if (isHeader) {
              pdf.setFillColor(r, g, b);
              pdf.rect(margin, y - rowTopOffset, contentWidth, segHeight, 'F');
              pdf.setTextColor(255, 255, 255);
              pdf.setFont('helvetica', 'bold');
            } else {
              // Alternating row shading
              if (ri % 2 === 0) {
                pdf.setFillColor(245, 245, 245);
                pdf.rect(margin, y - rowTopOffset, contentWidth, segHeight, 'F');
              }
              pdf.setTextColor(40, 40, 40);
              pdf.setFont('helvetica', 'normal');
            }
            pdf.setFontSize(9);

            // Cell borders + this segment's lines
            pdf.setDrawColor(200, 200, 200);
            pdf.setLineWidth(0.2);
            for (let ci = 0; ci < numCols; ci++) {
              const cellX = margin + ci * colWidth;
              pdf.rect(cellX, y - rowTopOffset, colWidth, segHeight);
              const lines = wrapped[ci];
              for (let li = 0; li < count && offset + li < lines.length; li++) {
                pdf.text(lines[offset + li], cellX + cellPadding, y + li * lineHeight);
              }
            }

            y += segHeight;
            offset += count;
            if (offset < maxLines) { pdf.addPage(); y = pageTop; }
          }
        }

        y += 4;
        break;
      }

      case 'blockquote': {
        checkNewPage(8);
        const bqIndent = margin + 5;
        const bqWidth = contentWidth - 10;
        pdf.setFontSize(10);
        pdf.setFont('helvetica', 'italic');
        const bqLines = pdf.splitTextToSize(block.text, bqWidth) as string[];
        // Draw the shaded box per page segment — a single full-height box used
        // to bleed through the footer when the quote crossed a page.
        let offset = 0;
        while (offset < bqLines.length) {
          let fit = Math.floor((pageBottom - (y - 4) - 4) / 5);
          if (fit < 1) { pdf.addPage(); y = pageTop; fit = Math.floor((pageBottom - (y - 4) - 4) / 5); }
          const count = Math.max(1, Math.min(fit, bqLines.length - offset));
          const segHeight = count * 5 + 4;
          pdf.setFillColor(245, 245, 245);
          pdf.rect(margin, y - 4, contentWidth, segHeight, 'F');
          pdf.setDrawColor(r, g, b);
          pdf.setLineWidth(1.5);
          pdf.line(margin, y - 4, margin, y - 4 + segHeight);
          pdf.setFontSize(10);
          pdf.setFont('helvetica', 'italic');
          pdf.setTextColor(80, 80, 80);
          for (let li = 0; li < count; li++) {
            pdf.text(bqLines[offset + li], bqIndent, y);
            y += 5;
          }
          offset += count;
          if (offset < bqLines.length) { pdf.addPage(); y = pageTop; }
        }
        y += 4;
        break;
      }

      case 'code': {
        pdf.setFontSize(8.5);
        pdf.setTextColor(40, 40, 40);
        pdf.setFont('courier', 'normal');
        const cLines = pdf.splitTextToSize(block.text || ' ', contentWidth - 4) as string[];
        for (const cl of cLines) {
          checkNewPage(4.2);
          pdf.text(cl, margin + 2, y);
          y += 4.2;
        }
        break;
      }

      case 'paragraph': {
        pdf.setFontSize(10);
        pdf.setTextColor(40, 40, 40);
        pdf.setFont('helvetica', 'normal');
        const pLines = pdf.splitTextToSize(block.text, contentWidth);
        for (const pl of pLines) {
          checkNewPage(5);
          pdf.text(pl, margin, y);
          y += 5;
        }
        y += 2;
        break;
      }
    }
  }

  // ── Signature block ──
  // 8 (gap) + 10 + 5 (label) + 22 (signature) + 1 + 5 + 4.5 + 4.5 + 4.5 = 64.5 mm,
  // plus a little air above the footer. Was 52, so the dates could print on top
  // of / below the footer.
  const sigHeight = 68;
  checkNewPage(sigHeight);
  y += 8;

  // Separator line above signature block
  pdf.setDrawColor(220, 220, 220);
  pdf.setLineWidth(0.3);
  pdf.line(margin, y, pageWidth - margin, y);
  y += 10;

  const sigName = companyProfile?.contactName || 'Director';
  const sigTitle = companyProfile?.contactTitle || 'Director';
  const now = new Date();
  const sigDate = now.toLocaleDateString('en-AU', { day: '2-digit', month: 'long', year: 'numeric' });
  const reviewDate = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate())
    .toLocaleDateString('en-AU', { day: '2-digit', month: 'long', year: 'numeric' });

  // Label
  pdf.setFontSize(8);
  pdf.setTextColor(120, 120, 120);
  pdf.setFont('helvetica', 'normal');
  pdf.text('AUTHORISED BY', margin, y);
  y += 5;

  // Drawn signature image or italic fallback
  const sigImgWidth = 80;
  const sigImgHeight = 22;
  if (companyProfile?.signatureDataUrl) {
    try {
      const sigFormat = companyProfile.signatureDataUrl.startsWith('data:image/jp') ? 'JPEG' : 'PNG';
      pdf.addImage(companyProfile.signatureDataUrl, sigFormat, margin, y, sigImgWidth, sigImgHeight);
    } catch {
      // fallback to styled text if image fails
      pdf.setFontSize(20);
      pdf.setTextColor(r, g, b);
      pdf.setFont('times', 'bolditalic');
      pdf.text(sigName, margin, y + sigImgHeight - 4);
    }
  } else {
    pdf.setFontSize(20);
    pdf.setTextColor(r, g, b);
    pdf.setFont('times', 'bolditalic');
    pdf.text(sigName, margin, y + sigImgHeight - 4);
  }
  y += sigImgHeight + 1;

  // Signature underline
  pdf.setDrawColor(60, 60, 60);
  pdf.setLineWidth(0.4);
  pdf.line(margin, y, margin + sigImgWidth, y);
  y += 5;

  // Printed name + title
  pdf.setFontSize(9);
  pdf.setTextColor(40, 40, 40);
  pdf.setFont('helvetica', 'bold');
  pdf.text(sigName, margin, y);
  y += 4.5;

  pdf.setFont('helvetica', 'normal');
  pdf.setTextColor(100, 100, 100);
  pdf.text(sigTitle, margin, y);
  y += 4.5;

  // Dates
  pdf.setFontSize(8);
  pdf.setTextColor(100, 100, 100);
  pdf.text(`Issue Date: ${sigDate}`, margin, y);
  y += 4.5;
  pdf.text(`Review Date: ${reviewDate}`, margin, y);

  // ── Add footers to all pages ──
  const totalPages = pdf.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    pdf.setPage(i);
    drawFooter(pdf, doc.title, doc.clause, i, totalPages, companyName, r, g, b);
  }

  return pdf;
}

/** File-name-safe clause: "4.1 / 4.2" → "4.1-4.2" (a slash made a folder in ZIPs
 *  and an invalid download name). */
export function safeClauseForFilename(clause: string): string {
  return (clause || '').trim().replace(/\s*\/\s*/g, '-').replace(/[^0-9A-Za-z.\-]+/g, '_');
}

export function savePdf(pdf: jsPDF, title: string, clause: string) {
  const safeName = title.replace(/[^a-zA-Z0-9 ]/g, '').trim().replace(/\s+/g, '_');
  pdf.save(`${safeName}_Clause_${safeClauseForFilename(clause)}.pdf`);
}
