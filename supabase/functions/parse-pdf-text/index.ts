import { resolveModel } from "../_shared/model.ts";
import { requireStaff, isStaffUser, forbidden } from "../_shared/auth.ts";

// Input caps — this function burns Anthropic tokens, so never accept unbounded bodies.
const MAX_TEXT_CHARS   = 80_000;        // matches the client-side cap in PdfImportDialog
const MAX_PDF_B64      = 30 * 1024 * 1024;
const MAX_PAGE_IMAGES  = 40;
const MAX_IMAGE_B64    = 6 * 1024 * 1024;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SYSTEM_PROMPT = `You are an expert at parsing product installation instruction documents for automotive parts.
Extract the following and return ONLY valid JSON — no markdown, no preamble, no backticks:
{
  "title": "string",
  "product_code": "string or null",
  "short_description": "string, max 300 chars — clean customer-facing sentence",
  "tools_required": ["array of tool name strings"],
  "estimated_time": "string or null",
  "vehicles": [{"make": "string", "model": "string", "year_from": number, "year_to": number or null}],
  "steps": [
    {
      "step_number": 1,
      "subtitle": "short descriptive title",
      "description": "full instructions, line breaks as \\n",
      "has_image": true or false
    }
  ]
}
Rules:
- Identify steps from headings like Step 1, 1., numbered lists, or procedural breaks
- For tools look for Tools Required, What You Will Need, Materials, Equipment sections
- Also extract tools mentioned inline (e.g. "use a 10mm spanner")
- For estimated time look for Installation Time, Time Required, Approx time
- For vehicles look for Suitable For, Fits, Compatible With, Vehicle Application sections
- Return ONLY the raw JSON object`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  // Staff only: this used to be callable with the public anon key.
  const auth = await requireStaff(req, corsHeaders);
  if (!auth.ok) return auth.response;
  if (!(await isStaffUser(auth.userId))) return forbidden(corsHeaders);

  try {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "ANTHROPIC_API_KEY not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const body = await req.json();
    const { text, pdfBase64, pageImages } = body;

    if (!text && !pdfBase64 && (!pageImages || pageImages.length === 0)) {
      return new Response(
        JSON.stringify({ error: "No text, pdfBase64, or pageImages provided" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    const tooBig =
      (typeof text === "string" && text.length > MAX_TEXT_CHARS && `text exceeds ${MAX_TEXT_CHARS} characters`) ||
      (typeof pdfBase64 === "string" && pdfBase64.length > MAX_PDF_B64 && "PDF exceeds 30 MB") ||
      (Array.isArray(pageImages) && pageImages.length > MAX_PAGE_IMAGES && `more than ${MAX_PAGE_IMAGES} page images`) ||
      (Array.isArray(pageImages) && pageImages.some((p: any) => String(p?.data ?? p ?? "").length > MAX_IMAGE_B64) && "a page image exceeds 6 MB");
    if (tooBig) {
      return new Response(
        JSON.stringify({ error: `Input too large: ${tooBig}` }),
        { status: 413, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Build Claude API request
    const messages: any[] = [];

    if (pageImages?.length) {
      // Vision mode: pre-rendered JPEG page images (avoids large PDF body)
      // Entries may be a bare base64 string or { data, mime } — normalise both.
      const imageBlocks = pageImages.slice(0, 40)
        .map((p: any) => {
          const raw = typeof p === "string" ? p : String(p?.data ?? "");
          const m = raw.match(/^data:([^;,]+);base64,(.*)$/s);
          const data = m ? m[2] : raw;
          const media_type = m?.[1] || (typeof p === "object" && p?.mime) || "image/jpeg";
          return data ? { type: "image", source: { type: "base64", media_type, data } } : null;
        })
        .filter(Boolean);
      if (imageBlocks.length === 0) {
        return new Response(
          JSON.stringify({ error: "pageImages contained no usable image data" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      messages.push({
        role: "user",
        content: [
          ...imageBlocks,
          {
            type: "text",
            text: "Extract all installation guide information from these PDF page images. Follow the system instructions exactly.",
          },
        ],
      });
    } else if (pdfBase64) {
      // Legacy vision mode: full PDF base64 document
      messages.push({
        role: "user",
        content: [
          {
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: pdfBase64 },
          },
          {
            type: "text",
            text: "Extract all installation guide information from this PDF document. Follow the system instructions exactly.",
          },
        ],
      });
    } else {
      // Text mode
      messages.push({
        role: "user",
        content: `Extract all installation guide information from the following document text. Follow the system instructions exactly.\n\n${text}`,
      });
    }

    const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: await resolveModel(apiKey),
        max_tokens: 8192,
        system: SYSTEM_PROMPT,
        messages,
      }),
    });

    if (!claudeRes.ok) {
      const errText = await claudeRes.text();
      let errDetail = errText.substring(0, 300);
      try { errDetail = JSON.parse(errText)?.error?.message ?? errDetail; } catch {}
      return new Response(
        JSON.stringify({ error: `Claude API error: ${claudeRes.status} — ${errDetail}` }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const claudeData = await claudeRes.json();
    const responseText = (claudeData.content ?? [])
      .filter((b: any) => b?.type === "text")
      .map((b: any) => b.text)
      .join("");

    if (claudeData.stop_reason === "max_tokens") {
      return new Response(
        JSON.stringify({ error: "This document is too long to extract in one pass — the result was cut off. Split the PDF into smaller parts and try again." }),
        { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const jsonMatch = responseText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return new Response(
        JSON.stringify({ error: "Claude did not return valid JSON", raw: responseText.substring(0, 500) }),
        { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      return new Response(
        JSON.stringify({ error: "Could not read the extraction result (malformed JSON from the model). Please try again.", raw: responseText.substring(0, 500) }),
        { status: 422, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify(parsed),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
