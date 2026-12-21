import Anthropic from 'npm:@anthropic-ai/sdk';
import { requireStaff } from '../_shared/auth.ts';
import { resolveModel } from '../_shared/model.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface EvidenceItem {
  title: string;
  uploaded: boolean;
}

interface RenderedImage {
  mime: string;
  data: string; // base64, no data: prefix
}

interface DocumentInput {
  id: string;
  title: string;
  clause: string;
  generatedContent: string;
  messages: Array<{ role: string; content: string }>;
  requiredEvidence: EvidenceItem[];
  renderedImage?: RenderedImage | null;
  /** Page-sized slices, top to bottom. Preferred over renderedImage when present. */
  renderedImages?: RenderedImage[] | null;
}

class AuditModelError extends Error {}

const AUDIT_SYSTEM = `You are a senior ISO 9001:2015 lead auditor preparing an organisation for third-party certification. Your role is to conduct a thorough, honest gap analysis — finding real non-conformances and observations while recognising genuinely compliant content. You are rigorous and precise. You do not invent problems, but you do not miss real ones either. Your findings must be specific and actionable.`;

// One audit call. Returns the parsed findings array, or throws AuditModelError —
// an empty, truncated, refused or unparseable reply is NEVER treated as "no findings".
async function auditWithClaude(
  client: Anthropic,
  model: string,
  userPrompt: string,
  images: RenderedImage[],
  docTitle: string,
): Promise<any[]> {
  const run = async (withImage: boolean) => {
    const content: any[] = [];
    // Attach the rendered document (page slices, in order) so the auditor can
    // visually inspect formatting.
    if (withImage) {
      for (const image of images) {
        content.push({
          type: 'image',
          source: { type: 'base64', media_type: image.mime || 'image/jpeg', data: image.data },
        });
      }
    }
    content.push({ type: 'text', text: userPrompt });
    return await client.messages
      .stream({ model, max_tokens: 16000, system: AUDIT_SYSTEM, messages: [{ role: 'user', content }] })
      .finalMessage();
  };

  let message;
  try {
    message = await run(true);
  } catch (e: any) {
    // An over-sized / unsupported preview image must not sink the audit — retry text-only.
    if (images.length > 0 && e?.status === 400) {
      console.warn(`[iso-audit] image rejected for "${docTitle}" (${e?.message}) — retrying text-only`);
      message = await run(false);
    } else {
      throw e;
    }
  }

  const text = message.content
    .filter((b: any) => b.type === 'text')
    .map((b: any) => b.text)
    .join('')
    .trim();

  if (message.stop_reason === 'max_tokens') {
    throw new AuditModelError(`The audit of "${docTitle}" was cut off before it finished. Please run the audit again.`);
  }
  if (message.stop_reason === 'refusal' || !text) {
    throw new AuditModelError(`The auditor returned no result for "${docTitle}". Please run the audit again.`);
  }
  const jsonMatch = text.match(/\[[\s\S]*\]/);
  if (!jsonMatch) {
    throw new AuditModelError(`The auditor's reply for "${docTitle}" could not be read. Please run the audit again.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new AuditModelError(`The auditor's reply for "${docTitle}" was malformed. Please run the audit again.`);
  }
  if (!Array.isArray(parsed)) {
    throw new AuditModelError(`The auditor's reply for "${docTitle}" was malformed. Please run the audit again.`);
  }
  return parsed.filter((r) => r && typeof r === 'object');
}

// Deterministic scan for content that would render visibly broken. Conservative —
// only flags unambiguous artifacts so it won't false-positive on legitimate prose.
function detectBrokenFormatting(content: string): string[] {
  const issues: string[] = [];
  const checks: Array<{ re: RegExp; label: string }> = [
    { re: /```/, label: 'leftover Markdown code fence (```)' },
    { re: /\[object Object\]/i, label: 'serialization artifact "[object Object]"' },
    { re: /\{\{[\s\S]*?\}\}/, label: 'unresolved template placeholder ({{ ... }})' },
    { re: /: ?undefined\b|>undefined<|\bundefinedundefined\b/, label: 'serialization artifact (stray undefined value)' },
    { re: /â€|Ã[-¿]|ï»¿|ï¿½/, label: 'text-encoding artifact (mojibake)' },
    { re: /&(nbsp|lt|gt|amp);/i, label: 'escaped HTML entity rendering literally' },
    { re: /<\/?(div|span|p|br|hr|table|tr|td|th|thead|tbody|ul|ol|li|h[1-6]|strong|em|img|a)\b[^>]*>/i, label: 'raw HTML tag that may render literally' },
  ];
  for (const { re, label } of checks) {
    const m = content.match(re);
    if (m && m.index !== undefined) {
      const snippet = content.slice(Math.max(0, m.index - 25), m.index + 45).replace(/\s+/g, ' ').trim();
      issues.push(`${label} — near: "…${snippet}…"`);
    }
  }
  return issues;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const auth = await requireStaff(req, corsHeaders);
  if (!auth.ok) return auth.response;

  try {
    const { documents, allDocTitles = [] }: { documents: DocumentInput[]; allDocTitles: string[] } = await req.json();

    if (!Array.isArray(documents) || documents.length === 0) {
      return new Response(JSON.stringify({ error: 'documents is required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured');
    const client = new Anthropic({ apiKey });
    const model = await resolveModel(apiKey, 'opus');

    const results: any[] = [];

    for (const doc of documents) {
      const evidence = doc.requiredEvidence || [];
      const missingEvidence = evidence.filter((e) => !e.uploaded);

      const evidenceContext = evidence.length > 0
        ? `\nREQUIRED EVIDENCE STATUS:\n${evidence.map((e) => `- ${e.title}: ${e.uploaded ? '✓ UPLOADED' : '✗ NOT UPLOADED — FAIL'}`).join('\n')}`
        : '';

      const docTitlesContext = allDocTitles.length > 0
        ? `\nEXISTING QMS DOCUMENTS:\n${allDocTitles.map((t) => `- ${t}`).join('\n')}`
        : '';

      const usable = (i: RenderedImage | null | undefined): i is RenderedImage => !!i && typeof i.data === 'string' && i.data.length > 100;
      const images: RenderedImage[] = Array.isArray(doc.renderedImages) && doc.renderedImages.some(usable)
        ? doc.renderedImages.filter(usable).slice(0, 10)
        : (usable(doc.renderedImage) ? [doc.renderedImage] : []);

      const prompt = `Review this document against ISO 9001:2015 clause ${doc.clause} requirements.

DOCUMENT: ${doc.title}
CLAUSE: ${doc.clause}
${evidenceContext}
${docTitlesContext}

DOCUMENT CONTENT:
${doc.generatedContent}

---

AUDIT INSTRUCTIONS:

Return only genuine findings — real non-conformances or observations. If the document genuinely meets a requirement well, do not fabricate a finding for it. Quality over quantity.

STABILITY (critical — avoids endless re-audit churn):
- Judge only against the objective ISO 9001:2015 requirements below. Do NOT flag wording, phrasing, tone, ordering, or stylistic preferences.
- If a requirement is satisfied in substance, do NOT raise it even if you would have written it differently.
- Do NOT invent new requirements beyond the checklist. A requirement that was met stays met regardless of how the text is phrased.
- Only raise a finding where a required element is genuinely missing, factually wrong, or internally contradictory.
- EXCEPTION: visual formatting / rendering defects (see FORMATTING & RENDERING and the VISUAL INSPECTION step) are real defects, NOT style preferences — always report them when present.

Check ALL of the following and raise a finding only where there is a real gap:

CONTENT GAPS (fail if missing):
- Are responsibilities assigned to SPECIFIC named roles/positions (not just "management")?
- Are frequencies and timeframes defined (not vague like "regularly" or "as needed")?
- Are records specifically named, with retention periods defined?
- Is the scope explicitly stated with clear inclusions/exclusions?
- Are nonconformance triggers and escalation paths defined?
- Are measurable targets or KPIs included?
- Are review cycles explicitly scheduled?

LANGUAGE QUALITY (observation if present):
- Any vague language: "will be monitored", "as appropriate", "where applicable", "regularly", "periodically", "timely" without a defined timeframe
- Any generic boilerplate not specific to this company's industry or operations
- Responsibilities stated without naming a specific role/title

EVIDENCE & RELATED DOCS (fail if missing):
- Each ✗ NOT UPLOADED item above = mandatory fail finding
- Any document referenced in the Related Documents section that is NOT in the EXISTING QMS DOCUMENTS list = fail

FORMATTING & RENDERING — how the document would look when rendered (fail if it breaks readability, observation if minor):
- Raw or escaped HTML tags that would display literally instead of rendering (e.g. <div>, <br>, &lt;p&gt;, &nbsp;)
- Leftover Markdown code fences (\`\`\`) or text trapped inside a stray code block
- Broken or malformed Markdown tables (misaligned or missing pipes, no header-separator row, cells that won't render)
- Unclosed or mismatched emphasis markers (**, *, or backticks) that bleed into surrounding text
- Serialization or placeholder artifacts: "undefined", "null", "NaN", "[object Object]", or unresolved {{ template tokens }}
- Text-encoding artifacts / mojibake (e.g. Â, â€™, ï»¿, ï¿½)
- Broken links or images (empty () or [], missing URLs)
Quote the exact broken snippet in the finding text.
${images.length > 0 ? `
MANDATORY VISUAL INSPECTION — ${images.length > 1 ? `${images.length} IMAGES of the RENDERED document are attached, in order from top to bottom (a page break between images is not a defect)` : 'an IMAGE of the RENDERED document is attached'}. You MUST examine ${images.length > 1 ? 'them' : 'it'} carefully and base all rendering judgements ONLY on the image. The raw DOCUMENT CONTENT above can look fine as source text while the rendered result is broken — so do NOT conclude the formatting is fine just because the source text reads cleanly; look at the picture.
Report a "fail" finding for EVERY visual defect visible in the image, including:
- literal HTML tags or entities shown as text (e.g. <div>, </p>, &nbsp;, &lt;)
- tables that did not render as a table, or whose rows/columns are misaligned, merged, or split
- raw Markdown symbols (|, #, *, backticks) showing instead of being formatted
- text trapped inside a code block, or stray code fences
- cut-off, overlapping, or overflowing text; garbled or garbage characters
For each, describe what looks wrong and roughly where. These are real defects — do NOT suppress them under the stability rules.
Do NOT report these — they are intentional, correct formatting, NOT defects: horizontal divider/separator lines (rendered from "---"), underlined hyperlinks, table cell/row borders and gridlines, heading underlines, and normal bold/italic emphasis. Only flag a line/underline if it is clearly misplaced (e.g. cutting through the middle of a word or paragraph).
If the rendered image genuinely looks clean and correct, do not invent problems.` : ''}

If there are no genuine findings, return an empty array [].

Respond ONLY with a JSON array. No preamble, no explanation, no markdown fences:
[
  {
    "documentId": "${doc.id}",
    "clause": "${doc.clause}",
    "status": "fail" | "observation",
    "finding": "Precise finding — quote the specific language or name the specific missing element",
    "recommendation": "Exact corrective action with specific wording or content to add"
  }
]`;

      const docResults = await auditWithClaude(client, model, prompt, images, doc.title);
      for (const r of docResults) {
        r.documentId = doc.id; // never trust the model to echo the id back correctly
        r.documentTitle = doc.title;
        if (!r.clause) r.clause = doc.clause;
        // Normalise status aliases
        if (r.status === 'minor') r.status = 'observation';
        if (r.status === 'major') r.status = 'fail';
        if (!['observation', 'fail'].includes(r.status)) r.status = 'observation';
        if (typeof r.finding !== 'string' || !r.finding.trim()) continue;
        if (typeof r.recommendation !== 'string') r.recommendation = '';
        results.push(r);
      }

      // Hard-inject fails for missing evidence
      for (const missing of missingEvidence) {
        const alreadyFlagged = results.some(
          (r) => r.documentId === doc.id && r.finding?.toLowerCase().includes(missing.title.toLowerCase())
        );
        if (!alreadyFlagged) {
          results.push({
            documentId: doc.id,
            documentTitle: doc.title,
            clause: doc.clause,
            status: 'fail',
            finding: `Required evidence not uploaded: "${missing.title}" is listed as a required record but has not been provided.`,
            recommendation: `Upload "${missing.title}" via the Supporting Documentation section of this document before the audit.`,
          });
        }
      }

      // Hard-inject fails for unambiguous broken text/HTML the model may overlook
      for (const issue of detectBrokenFormatting(doc.generatedContent || '')) {
        const tag = issue.split('—')[0].trim().toLowerCase();
        const alreadyFlagged = results.some(
          (r) => r.documentId === doc.id && r.finding?.toLowerCase().includes(tag)
        );
        if (!alreadyFlagged) {
          results.push({
            documentId: doc.id,
            documentTitle: doc.title,
            clause: doc.clause,
            status: 'fail',
            finding: `Formatting/rendering issue — ${issue}`,
            recommendation: 'Remove the broken markup and regenerate the affected section so the document renders cleanly.',
          });
        }
      }
    }

    return new Response(JSON.stringify({ results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    console.error('[iso-audit] failed:', err?.message);
    return new Response(JSON.stringify({ error: err?.message || 'Audit failed' }), {
      status: err instanceof AuditModelError ? 502 : 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
