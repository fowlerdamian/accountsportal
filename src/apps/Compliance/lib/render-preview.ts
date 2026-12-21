import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import html2canvas from 'html2canvas';

export interface RenderedImage {
  mime: string;
  data: string; // base64, no data: prefix
}

/**
 * Render a document's Markdown to a JPEG image of how it actually displays, so the
 * auditor (Gemini, multimodal) can visually inspect for broken/misrendered formatting:
 * raw HTML tags shown as text, broken tables, overflow, encoding artifacts, etc.
 *
 * Rendered exactly as the app shows it (react-markdown + remark-gfm, NO raw-HTML plugin),
 * so anything that displays wrong on screen also displays wrong in this image.
 * Returns null if rendering fails (logged) — the audit then proceeds text-only.
 */
export async function renderMarkdownToImage(markdown: string): Promise<RenderedImage | null> {
  const canvas = await renderMarkdownToCanvas(markdown);
  return canvas ? encodeWholeCanvas(canvas) : null;
}

const SLICE_HEIGHT = 1400;  // ~1.3 A4 pages at the 858 px render width — stays legible
const MAX_SLICES = 10;

/**
 * Same render, returned as page-sized slices (top to bottom). One very tall image
 * gets downscaled by the vision API until the text is unreadable, which made the
 * auditor report "garbled" text that was fine. Documents longer than MAX_SLICES
 * pages are scaled just enough to fit.
 */
export async function renderMarkdownToImages(markdown: string): Promise<RenderedImage[]> {
  const canvas = await renderMarkdownToCanvas(markdown);
  if (!canvas) return [];
  try {
    const scale = Math.min(1, (SLICE_HEIGHT * MAX_SLICES) / canvas.height);
    const srcSlice = SLICE_HEIGHT / scale;
    const out: RenderedImage[] = [];
    for (let y = 0; y < canvas.height - 1 && out.length < MAX_SLICES; y += srcSlice) {
      const h = Math.min(srcSlice, canvas.height - y);
      const slice = document.createElement('canvas');
      slice.width = Math.max(1, Math.round(canvas.width * scale));
      slice.height = Math.max(1, Math.round(h * scale));
      const ctx = slice.getContext('2d');
      if (!ctx) break;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, slice.width, slice.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, slice.width, slice.height);
      const data = slice.toDataURL('image/jpeg', 0.7).split(',')[1] || '';
      if (data.length >= 100) out.push({ mime: 'image/jpeg', data });
    }
    console.log('[render-preview] captured', out.length, 'slice(s),', Math.round(out.reduce((n, i) => n + i.data.length, 0) / 1024) + 'KB');
    return out;
  } catch (e) {
    console.error('[render-preview] slicing failed:', e);
    return [];
  }
}

async function renderMarkdownToCanvas(markdown: string): Promise<HTMLCanvasElement | null> {
  if (!markdown || typeof document === 'undefined') return null;
  let container: HTMLDivElement | null = null;
  try {
    const html = renderToStaticMarkup(
      createElement(ReactMarkdown as any, { remarkPlugins: [remarkGfm] }, markdown)
    );

    container = document.createElement('div');
    // Self-contained inline styles (don't depend on app CSS that html2canvas may choke on).
    container.innerHTML =
      `<style>
        .__doc * { box-sizing: border-box; color: #111; font-family: Arial, Helvetica, sans-serif; }
        .__doc { font-size: 13px; line-height: 1.5; }
        .__doc h1 { font-size: 22px; margin: 0 0 8px; } .__doc h2 { font-size: 18px; margin: 16px 0 6px; }
        .__doc h3 { font-size: 15px; margin: 12px 0 4px; }
        .__doc table { width: 100%; border-collapse: collapse; margin: 8px 0; }
        .__doc th, .__doc td { border: 1px solid #999; padding: 4px 8px; text-align: left; vertical-align: top; }
        .__doc th { background: #eee; }
        .__doc code, .__doc pre { font-family: monospace; background: #f3f3f3; }
        .__doc pre { padding: 8px; overflow: hidden; white-space: pre-wrap; }
      </style>
      <div class="__doc">${html}</div>`;
    // On-screen but behind everything (off-screen `fixed` elements often capture blank).
    Object.assign(container.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      zIndex: '-1',
      width: '794px', // ~A4 width @ 96dpi
      padding: '32px',
      background: '#ffffff',
    } as Partial<CSSStyleDeclaration>);
    document.body.appendChild(container);

    const canvas = await html2canvas(container, {
      backgroundColor: '#ffffff',
      scale: 1,
      logging: false,
      width: container.offsetWidth,
      height: container.offsetHeight,
      windowWidth: 794,
      scrollX: 0,
      scrollY: 0,
    });

    if (!canvas.width || !canvas.height) {
      console.error('[render-preview] empty canvas', canvas.width, canvas.height);
      return null;
    }

    return canvas;  } catch (e) {
    console.error('[render-preview] failed:', e);
    return null;
  } finally {
    if (container && container.parentNode) container.parentNode.removeChild(container);
  }
}

// Whole document in one image, scaled to stay under the API's 8,000 px side limit.
function encodeWholeCanvas(canvas: HTMLCanvasElement): RenderedImage | null {
  try {
    const maxH = 7800;
    let out = canvas;
    if (canvas.height > maxH) {
      const scale = maxH / canvas.height;
      const scaled = document.createElement('canvas');
      scaled.width = Math.max(1, Math.round(canvas.width * scale));
      scaled.height = maxH;
      const ctx = scaled.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, scaled.width, scaled.height);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, scaled.width, scaled.height);
        out = scaled;
      }
    }
    let dataUrl = out.toDataURL('image/jpeg', 0.72);
    for (const q of [0.55, 0.4]) {
      if (dataUrl.length <= 3_500_000) break;
      dataUrl = out.toDataURL('image/jpeg', q);
    }
    const data = dataUrl.split(',')[1] || '';
    return data.length < 100 ? null : { mime: 'image/jpeg', data };
  } catch (e) {
    console.error('[render-preview] encode failed:', e);
    return null;
  }
}
