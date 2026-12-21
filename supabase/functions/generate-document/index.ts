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
    const { documentTitle, clause, messages, companyProfile, answers } = await req.json();

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')!;
    const client = new Anthropic({ apiKey });

    // Build question → latest answer pairs.
    // Preferred: a structured `answers: [{ question, answer }]` array from the client.
    // Fallback: derive them from the chat transcript. Status messages ("Still needs
    // improvement", "Action Item Created", …) are not questions — an answer that
    // follows one is a re-answer to the question still open, and it REPLACES the
    // earlier answer instead of being filed under the status text.
    const STATUS_LABEL = /^(re-answering action item|action item created:?|action item resolved!?|answer updated!?|still needs improvement:?|create document)$/i;
    const latest = new Map<string, string>();
    if (Array.isArray(answers) && answers.length > 0) {
      for (const a of answers as { question?: unknown; answer?: unknown }[]) {
        const q = typeof a?.question === 'string' ? a.question.trim() : '';
        const ans = typeof a?.answer === 'string' ? a.answer.trim() : '';
        if (q && ans) latest.set(q, ans);
      }
    } else {
      let currentQuestion = '';
      let lastRole = '';
      for (const m of (Array.isArray(messages) ? messages : []) as { role: string; content: string }[]) {
        const content = String(m?.content ?? '');
        if (m.role === 'assistant') {
          const bolds = [...content.matchAll(/\*\*(.+?)\*\*/gs)].map((x) => x[1].trim());
          const isStatus = bolds.some((b) => STATUS_LABEL.test(b));
          const candidates = bolds.filter((b) => !STATUS_LABEL.test(b) && b !== String(documentTitle ?? '').trim());
          if (/\*\*CREATE DOCUMENT\*\*/i.test(content)) {
            currentQuestion = '';
          } else if (candidates.length > 0 && (!isStatus || /re-answering action item/i.test(content))) {
            // A real question (the last bold segment — the greeting bolds the title first).
            currentQuestion = candidates[candidates.length - 1];
          }
          // Pure status message: keep the question that is still open.
        } else if (m.role === 'user' && currentQuestion) {
          const prev = latest.get(currentQuestion);
          // Consecutive user messages (e.g. a file upload then a typed answer) belong
          // together; an answer given after an assistant reply supersedes the old one.
          latest.set(currentQuestion, prev && lastRole === 'user' ? `${prev}\n${content}` : content);
        }
        lastRole = m.role;
      }
    }
    const contextFacts = [...latest.entries()]
      .map(([question, answer]) => `- ${question}: ${answer}`)
      .join('\n');

    const company = companyProfile || {};

    const now = new Date();
    const issueDate = now.toLocaleDateString('en-AU', { day: '2-digit', month: 'long', year: 'numeric' });
    const reviewDate = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate())
      .toLocaleDateString('en-AU', { day: '2-digit', month: 'long', year: 'numeric' });

    const prompt = `You are a senior ISO 9001:2015 QMS consultant and technical writer with 20 years of experience producing certification-ready documentation. Your task is to write a complete, professional QMS document from scratch.

COMPANY:
- Name: ${company.companyName || 'Company'}
- Industry: ${company.industry || 'N/A'}
- Address: ${[company.address, company.suburb, company.state, company.postcode].filter(Boolean).join(', ') || 'N/A'}
- Contact: ${company.contactName || 'N/A'}, ${company.contactTitle || 'N/A'}
- Email: ${company.email || 'N/A'} | Phone: ${company.phone || 'N/A'}
- ABN: ${company.abn || 'N/A'} | Employees: ${company.employeeCount || 'N/A'}
- Products/Services: ${company.mainProducts || 'N/A'}

DOCUMENT TO WRITE: ${documentTitle}
ISO 9001:2015 CLAUSE: ${clause}

FACTUAL CONTEXT ABOUT THIS COMPANY'S OPERATIONS:
${contextFacts || '(Use company details above to infer reasonable practices for this industry)'}

INSTRUCTIONS:
Write this document entirely from scratch as a professional QMS author. Do NOT copy or paraphrase the factual context — use it as background knowledge to inform the content, just as a consultant would after interviewing the client.

The document must:
- Be written in formal, authoritative policy/procedure language throughout
- Use the company's actual details (names, processes, industry context) woven naturally into the text
- Cover all mandatory elements of ISO 9001:2015 clause ${clause}
- Include defined roles and responsibilities with named position titles
- Include measurable criteria, timeframes, and frequencies where applicable
- Reference the records and evidence that will be produced
- Link to related QMS documents/procedures where relevant
- Be structured so a certification auditor would accept it without revision

FORMAT (Markdown):
# [Document Title]

| | |
|---|---|
| **Document No.** | QMS-${clause}-001 |
| **Clause** | ${clause} |
| **Version** | Draft |
| **Issue Date** | ${issueDate} |
| **Review Date** | ${reviewDate} |
| **Prepared by** | ${company.contactName || 'Quality Manager'} |

---

## 1. Purpose
## 2. Scope
## 3. Definitions
## 4. Responsibilities
## 5. Procedure / Policy
## 6. Records & Evidence
## 7. Related Documents
## 8. Document Control

Write the full document now. Do not include any preamble or explanation — output only the document content.`;


    const stream = await client.messages.create({
      model: await resolveModel(apiKey, 'opus'),
      max_tokens: 16000,
      stream: true,
      messages: [{ role: 'user', content: prompt }],
    });

    // SSE contract:
    //   data: {"text":"…"}                              — content delta (repeated)
    //   data: {"done":true,"stop_reason":"end_turn"}    — clean finish, followed by
    //   data: [DONE]                                    — sent ONLY after a clean finish
    //   data: {"error":"…","stop_reason":"max_tokens"?} — failure/truncation; no [DONE] follows
    // A stream that ends without [DONE] must be treated by the client as incomplete.
    const encoder = new TextEncoder();
    const send = (controller: ReadableStreamDefaultController, payload: unknown) =>
      controller.enqueue(encoder.encode(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`));
    const readable = new ReadableStream({
      async start(controller) {
        let stopReason: string | null = null;
        let sawText = false;
        try {
          for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              sawText = true;
              send(controller, { text: event.delta.text });
            } else if (event.type === 'message_delta' && event.delta.stop_reason) {
              stopReason = event.delta.stop_reason;
            }
          }
          if (stopReason === 'max_tokens') {
            send(controller, { error: 'The document was cut off before it finished. Please try again.', stop_reason: stopReason });
          } else if (!sawText || (stopReason !== 'end_turn' && stopReason !== 'stop_sequence')) {
            send(controller, { error: 'Document generation did not complete. Please try again.', stop_reason: stopReason });
          } else {
            send(controller, { done: true, stop_reason: stopReason });
            send(controller, '[DONE]');
          }
        } catch (e) {
          console.error('[generate-document] stream failed:', (e as Error)?.message);
          try {
            send(controller, { error: `Document generation failed part-way: ${(e as Error)?.message || 'unknown error'}` });
          } catch { /* client already gone */ }
        } finally {
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });

    return new Response(readable, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
