/**
 * Daily Focus Digest — personalised "Today's Focus" to each staff member's
 * Google Chat space.
 *
 * For every profile that has a `google_chat_webhook_url`, gathers that person's
 * support-hub work — open staff_tasks, support cases they own, and action items
 * assigned to them — asks Claude to write a short prioritised focus update, and
 * posts it to their webhook. Runs twice daily (8am & 3pm AEST) via pg_cron.
 *
 * Body:
 *   { "dry_run": true }            -> generate + return text, don't post
 *   { "only_user_id": "<uuid>" }   -> limit to one profile (testing)
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveModel } from "../_shared/model.ts";
import { requireStaff } from "../_shared/auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";

const sb = createClient(SUPABASE_URL, SERVICE_KEY);

interface Profile {
  id: string;
  full_name: string | null;
  email: string | null;
  google_chat_webhook_url: string | null;
}

interface Task {
  title: string;
  ai_summary: string | null;
  status: string;
  urgency: number | null;
  importance: number | null;
  due_date: string | null;
  description: string | null;
}

interface CaseRow {
  title: string | null;
  status: string | null;
  priority: string | null;
}

interface ActionItem {
  description: string | null;
  status: string | null;
  priority: string | null;
  due_date: string | null;
}

interface FocusData {
  tasks: Task[];
  cases: CaseRow[];
  actions: ActionItem[];
}

// Brisbane (AEST, UTC+10, no DST).
function brisbaneNow(): Date {
  return new Date(Date.now() + 10 * 60 * 60 * 1000);
}
function todayISO(): string {
  return brisbaneNow().toISOString().split("T")[0];
}
function slotLabel(): "morning" | "afternoon" {
  return brisbaneNow().getUTCHours() < 12 ? "morning" : "afternoon";
}

async function generateFocus(profile: Profile, data: FocusData): Promise<string> {
  const name = (profile.full_name || profile.email || "there").split(" ")[0];
  const today = todayISO();
  const slot = slotLabel();
  const greeting = slot === "morning" ? "kick off the day" : "afternoon check-in";

  const total = data.tasks.length + data.cases.length + data.actions.length;
  if (total === 0) {
    return `*Today's Focus — ${name}* _(${slot})_\n\nNothing open across your tasks, cases or action items right now — clear runway. Good time to get ahead. 🚀`;
  }

  const tasksJson = data.tasks.map((t) => ({
    item: t.ai_summary || t.title, status: t.status, urgency: t.urgency, importance: t.importance, due: t.due_date,
  }));
  const casesJson = data.cases.map((c) => ({ case: c.title, status: c.status, priority: c.priority }));
  const actionsJson = data.actions.map((a) => ({ action: a.description, status: a.status, priority: a.priority, due: a.due_date }));

  // Plain list, used whenever Claude can't be reached or returns no text — the
  // digest must never go out as a bare heading.
  const plainList = (): string => {
    const lines: string[] = [];
    data.tasks.slice(0, 4).forEach((t) => lines.push(`- ${t.ai_summary || t.title}${t.due_date ? ` _(due ${t.due_date})_` : ""}`));
    data.cases.slice(0, 3).forEach((c) => lines.push(`- *Case:* ${c.title}`));
    data.actions.slice(0, 3).forEach((a) => lines.push(`- *Action:* ${a.description}`));
    return `*Today's Focus — ${name}*\n\n${lines.join("\n")}`;
  };

  if (!ANTHROPIC_KEY) return plainList();

  const prompt =
    `You are a sharp personal assistant writing a brief Google Chat focus update for ${name} to ${greeting}. ` +
    `Today is ${today}. This is a Support Hub digest spanning their tasks, support cases, and action items.\n\n` +
    `TASKS (urgency/importance 1-5, higher = more pressing):\n${JSON.stringify(tasksJson, null, 2)}\n\n` +
    `OPEN SUPPORT CASES they own:\n${JSON.stringify(casesJson, null, 2)}\n\n` +
    `ACTION ITEMS assigned to them:\n${JSON.stringify(actionsJson, null, 2)}\n\n` +
    `Write a short, scannable update across ALL of the above:\n` +
    `- Start with "*Today's Focus — ${name}*" and a one-line greeting.\n` +
    `- Give ONE prioritised list of the most important things to focus on now (at most 6; fewer if there are fewer items), drawing from tasks, cases AND action items. Label each so it's clear which area it's from (e.g. prefix cases with "Case:" and action items with "Action:").\n` +
    `- Put anything overdue or due today at the top of that list and say so on the item. Every item appears exactly once — never repeat an item under a second heading.\n` +
    `- Do not mention areas that are empty, and never say nothing is assigned when the list has items.\n` +
    `- End with one short encouraging line.\n` +
    `Use Google Chat formatting ONLY: *bold*, _italic_, and "- " bullets. No markdown headings (#), no tables, no code blocks. ` +
    `Keep it under 1400 characters. Output only the message text.`;

  const model = await resolveModel(ANTHROPIC_KEY, "haiku");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": ANTHROPIC_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      // Room for a model that thinks before it answers: at 600 the whole budget
      // could go on thinking, leaving no text block at all.
      max_tokens: 2000,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!res.ok) {
    console.error(`daily-focus-digest: Claude ${res.status} (${model}):`, (await res.text().catch(() => "")).slice(0, 300));
    return plainList();
  }
  const resp = await res.json();
  // The answer is not always the first block (a thinking block can precede it).
  const blocks: { type: string; text?: string }[] = Array.isArray(resp.content) ? resp.content : [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("").trim();
  if (!text) {
    console.error(`daily-focus-digest: no text from ${model}; stop_reason=${resp.stop_reason}; blocks=${blocks.map((b) => b.type).join(",") || "none"}`);
    return plainList();
  }
  return text;
}

// Route through the notify-google-chat gate (business-hours queueing) with the
// service key so a personal webhook can be targeted.
async function gateChat(webhookUrl: string, text: string, source: string): Promise<boolean> {
  try {
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/notify-google-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` },
      body: JSON.stringify({ text, webhook_url: webhookUrl, source, policy: "skip" }), // digest: stale by 8am, don't queue
      signal: AbortSignal.timeout(15_000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.ok === false) { console.error("chat gate →", res.status, JSON.stringify(out).slice(0, 200)); return false; }
    return true;
  } catch (e) {
    console.error("chat gate failed:", e);
    return false;
  }
}
async function postToChat(webhook: string, text: string): Promise<boolean> {
  return gateChat(webhook, text, "daily-focus-digest");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // Service-role only: this endpoint posts to staff Google Chat spaces and
  // spends AI tokens — it must not be invocable with the public anon key.
  // requireStaff (not a string compare against SUPABASE_SERVICE_ROLE_KEY): pg_cron
  // sends the legacy service-role JWT while the runtime may inject the newer
  // sb_secret_* key, so equality 403'd every scheduled run. A service caller has
  // no userId; a signed-in user (even staff) is refused.
  const auth = await requireStaff(req, corsHeaders);
  if (!auth.ok || auth.userId) {
    return new Response(JSON.stringify({ ok: false, error: "Forbidden" }), {
      status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const dryRun = body?.dry_run === true;
    const onlyUserId: string | undefined = body?.only_user_id;

    let query = sb
      .from("profiles")
      .select("id, full_name, email, google_chat_webhook_url")
      .not("google_chat_webhook_url", "is", null);
    if (onlyUserId) query = query.eq("id", onlyUserId);

    const { data: profiles, error } = await query;
    if (error) throw error;

    const recipients = (profiles ?? []).filter((p: Profile) => (p.google_chat_webhook_url ?? "").trim().length > 0);

    const results: { name: string; tasks: number; posted: boolean; text?: string }[] = [];

    for (const profile of recipients as Profile[]) {
      // Per-profile isolation: one bad webhook / fetch failure must never stop
      // the remaining staff from getting their digest.
      try {
      const [taskRes, caseRes, actionRes] = await Promise.all([
        sb.from("staff_tasks")
          .select("title, ai_summary, status, urgency, importance, due_date, description")
          .eq("assigned_to", profile.id)
          .neq("status", "done")
          .order("importance", { ascending: false, nullsFirst: false })
          .order("urgency", { ascending: false, nullsFirst: false })
          .order("due_date", { ascending: true, nullsFirst: false }),
        sb.from("cases")
          .select("title, status, priority")
          .eq("user_id", profile.id)
          .neq("status", "closed"),
        sb.from("action_items")
          // Inner join on the case: an action item left open on a CLOSED case
          // is dead work — a Jul 2026 item on a closed complaint was still
          // being flagged "urgent, overdue" twice a day in December.
          .select("description, status, priority, due_date, cases!inner(status)")
          .eq("assigned_to_email", profile.email ?? "__none__")
          .neq("status", "done")
          .neq("cases.status", "closed"),
      ]);
      // A failed query must not read as "nothing open".
      for (const r of [taskRes, caseRes, actionRes]) if (r.error) throw r.error;

      const data: FocusData = {
        tasks: (taskRes.data ?? []) as Task[],
        cases: (caseRes.data ?? []) as CaseRow[],
        actions: (actionRes.data ?? []) as ActionItem[],
      };
      const itemCount = data.tasks.length + data.cases.length + data.actions.length;

      const text = await generateFocus(profile, data);
      let posted = false;
      if (!dryRun) posted = await postToChat(profile.google_chat_webhook_url!, text);

      results.push({
        name: profile.full_name || profile.email || profile.id,
        tasks: itemCount,
        posted,
        ...(dryRun ? { text } : {}),
      });
      } catch (profileErr) {
        console.error(`daily-focus-digest: failed for ${profile.email ?? profile.id}:`, profileErr);
        results.push({ name: profile.full_name || profile.email || profile.id, tasks: 0, posted: false });
      }
    }

    return new Response(
      JSON.stringify({ ok: true, slot: slotLabel(), dry_run: dryRun, recipients: results.length, results }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error("daily-focus-digest error:", err);
    return new Response(
      JSON.stringify({ ok: false, error: err instanceof Error ? err.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
