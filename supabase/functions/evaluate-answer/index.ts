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
    const { question, answer, documentTitle, clause, companyProfile } = await req.json();

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')!;
    const client = new Anthropic({ apiKey });

    const message = await client.messages.create({
      model: await resolveModel(apiKey, 'haiku'),
      max_tokens: 700,
      messages: [{
        role: 'user',
        content: `You are an ISO 9001:2015 compliance expert evaluating answers for a QMS document.

Document: ${documentTitle} (Clause ${clause})
Company: ${companyProfile?.companyName || 'Unknown'}
Industry: ${companyProfile?.industry || 'Unknown'}

Question: ${question}
Answer: ${answer}

Evaluate if this answer is satisfactory for ISO 9001:2015 compliance. A satisfactory answer should be specific, actionable, and demonstrate understanding of the requirement.

Respond with JSON only:
{ "satisfactory": true/false, "feedback": "brief feedback if not satisfactory, or empty string if satisfactory" }`,
      }],
    });

    const text = message.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('');

    // Never fail open: a truncated, refused or non-JSON reply is an error, not a pass.
    const unusable = (why: string) =>
      new Response(JSON.stringify({ error: `Could not evaluate the answer (${why}). Please try again.` }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });

    if (message.stop_reason === 'max_tokens') return unusable('the evaluation was cut off');
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return unusable('no verdict returned');
    let parsed: { satisfactory?: unknown; feedback?: unknown };
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      return unusable('malformed verdict');
    }
    if (typeof parsed?.satisfactory !== 'boolean') return unusable('malformed verdict');
    const result = {
      satisfactory: parsed.satisfactory,
      feedback: typeof parsed.feedback === 'string' ? parsed.feedback : '',
    };

    return new Response(JSON.stringify(result), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
