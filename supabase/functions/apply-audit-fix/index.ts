import Anthropic from 'npm:@anthropic-ai/sdk';
import { requireStaff } from '../_shared/auth.ts';
import { resolveModel } from '../_shared/model.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const auth = await requireStaff(req, corsHeaders);
  if (!auth.ok) return auth.response;

  try {
    const { documentTitle, clause, currentContent, finding, recommendation, companyProfile } = await req.json();

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')!;
    const client = new Anthropic({ apiKey });

    if (!currentContent || !String(currentContent).trim()) {
      return new Response(JSON.stringify({ error: 'currentContent is required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // "Evidence not uploaded" findings cannot be fixed by rewriting the document —
    // drop them so the model does not invent text to paper over a missing record.
    // The client joins findings/recommendations with blank lines, index-aligned.
    const isEvidenceFinding = (s: string) => /^required evidence not uploaded/i.test(s.trim());
    const findingParts = String(finding ?? '').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
    const recParts = String(recommendation ?? '').split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
    const aligned = findingParts.length === recParts.length;
    const keptIdx = findingParts.map((f, i) => (isEvidenceFinding(f) ? -1 : i)).filter((i) => i >= 0);
    const skippedEvidence = findingParts.length - keptIdx.length;
    if (keptIdx.length === 0) {
      // Nothing a rewrite can address — return the document untouched.
      return new Response(JSON.stringify({ content: currentContent, unchanged: true, skippedEvidence }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const findingText = keptIdx.map((i) => findingParts[i]).join('\n\n');
    const recommendationText = aligned
      ? keptIdx.map((i) => recParts[i]).join('\n\n')
      : recParts.filter((r) => !/^upload\b.*supporting documentation/i.test(r)).join('\n\n');

    // Streamed so a long rewrite is not cut by non-streaming request limits.
    const message = await client.messages.stream({
      model: await resolveModel(apiKey, 'opus'),
      max_tokens: 32000,
      messages: [{
        role: 'user',
        content: `You are an ISO 9001:2015 QMS documentation expert. Update the following document to address audit findings.

Company: ${companyProfile?.companyName || 'Company'}
Document: ${documentTitle} (Clause ${clause})

AUDIT FINDINGS TO ADDRESS:
${findingText}

RECOMMENDATIONS:
${recommendationText}

CURRENT DOCUMENT:
${currentContent}

Make the SMALLEST possible edits that resolve the findings — this is a targeted fix, not a rewrite:
- Change ONLY the specific sections the findings call out. Add the missing element or correct the specific error.
- Preserve every other sentence, heading, table, and wording EXACTLY as-is, character for character. Do not rephrase, reorder, "improve", or re-flow unaffected text.
- Do not touch the metadata table (Document No., Version, dates).
This keeps the document stable so a re-audit doesn't surface new issues from changed wording.

Return the complete updated document in Markdown format only — no preamble or explanation.`,
      }],
    }).finalMessage();

    const content = message.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('')
      .trim();

    const fail = (error: string) =>
      new Response(JSON.stringify({ error }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });

    // Never hand back a cut-off or empty rewrite — the client overwrites the document with it.
    if (message.stop_reason === 'max_tokens') {
      return fail('The updated document was cut off before it finished, so the original was left unchanged. Please try again.');
    }
    if (message.stop_reason === 'refusal' || !content) {
      return fail('The model returned no updated document, so the original was left unchanged. Please try again.');
    }
    // A "rewrite" far shorter than the original is almost certainly a summary or a truncation.
    if (content.length < String(currentContent).length * 0.6) {
      return fail('The updated document came back much shorter than the original, so the original was left unchanged. Please try again.');
    }

    return new Response(JSON.stringify({ content, skippedEvidence }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
