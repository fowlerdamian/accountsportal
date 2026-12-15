/**
 * Fire-and-forget Google Chat notifications for the Contractor Hub.
 * Never throws — silently logs errors so it never blocks the main action.
 */

import { supabase } from "@guide/integrations/supabase/client";

const SUPABASE_URL  = import.meta.env.VITE_SUPABASE_URL as string;
const SUPABASE_ANON = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY) as string;

async function post(payload: Record<string, unknown>): Promise<void> {
  try {
    // The function is staff-only (requireStaff): it needs the signed-in user's
    // JWT. The public key alone gets a 401 and the notification is lost.
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;
    const res = await fetch(`${SUPABASE_URL}/functions/v1/contractor-hub-notifications`, {
      method:  "POST",
      headers: {
        "Content-Type": "application/json",
        apikey:         SUPABASE_ANON,
        Authorization:  `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) console.warn("[hub-notify]", res.status, await res.text().catch(() => ""));
  } catch (err) {
    console.warn("[hub-notify]", err);
  }
}

export function notifyProjectCreated(opts: {
  project_name: string;
  project_id:   string;
  project_type?: string;
  status?:      string;
  description?: string | null;
  author?:      string;
}): void {
  post({ type: "project_created", ...opts });
}

export function notifyTaskStatusChanged(opts: {
  task_title:   string;
  status:       string;
  author:       string;
  project_name: string;
  project_id:   string;
}): void {
  post({ type: "task_status_changed", ...opts });
}

export function notifyActivityPosted(opts: {
  author:       string;
  project_name: string;
  project_id:   string;
  content:      string;
}): void {
  post({ type: "activity_posted", ...opts });
}

export function notifyBudgetThreshold(opts: {
  project_name: string;
  project_id:   string;
  pct:          number;
}): void {
  post({ type: "budget_threshold", ...opts });
}

export function notifyUpworkMessage(opts: {
  contractor_name: string;
  project_name:    string;
  project_id:      string;
  content:         string;
}): void {
  post({ type: "upwork_message", ...opts });
}
