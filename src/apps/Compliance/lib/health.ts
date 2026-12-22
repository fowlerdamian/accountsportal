import { useQuery } from '@tanstack/react-query';
import { supabase } from '@portal/lib/supabase';
import { useAuth as usePortalAuth } from '@portal/context/AuthContext';
import {
  reviewOverdue, useAcks, useProcedures, useQualityLog, useStaff,
  type Ack, type LogEntry, type Procedure, type StaffMember,
} from './procedures';
import type { Row } from './registers';

// Audit-readiness meter.
//
// A weighted score of the evidence an ISO 9001 auditor asks to see, computed
// only from what is recorded in this app. 100% means every check is fully met;
// below FAIL_BELOW the system would not survive an audit at all. It measures
// records, not the quality of the work behind them — it cannot promise a pass.

export const FAIL_BELOW = 50;

export interface Check {
  key: string;
  label: string;
  clause: string;
  weight: number;
  /** 0–1. */
  score: number;
  /** What is in place, or what is missing. */
  detail: string;
  /** Where to go to fix it. */
  to: string;
}

export interface Health {
  score: number;
  verdict: 'pass' | 'gaps' | 'fail';
  checks: Check[];
}

export interface HealthInput {
  procedures: Procedure[];
  acks: Ack[];
  staff: StaffMember[];
  log: LogEntry[];
  training: Row[];
  suppliers: Row[];
  scores: Row[];
  audits: Row[];
  reviews: Row[];
  kpis: Row[];
  results: Row[];
  equipment: Row[];
}

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (now: Date, n: number) => iso(new Date(now.getTime() - n * DAY));
const ratio = (n: number, d: number) => (d > 0 ? n / d : 0);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
// How stale the newest result may be before an objective counts as unmeasured.
const FRESH_DAYS: Record<string, number> = { Monthly: 62, Quarterly: 124, Yearly: 400 };

export function computeHealth(d: HealthInput, now = new Date()): Health {
  const today = iso(now);
  const yearAgo = daysAgo(now, 365);
  const checks: Check[] = [];

  // 1. The two documents the standard names outright.
  const named = ['QMS-01', 'QMS-02'].map((code) => d.procedures.find((p) => p.code === code));
  const namedOk = named.filter((p) => p?.status === 'approved').length;
  checks.push({
    key: 'policy', label: 'Quality policy and scope approved', clause: '4.3 / 5.2', weight: 10,
    score: namedOk / 2,
    detail: namedOk === 2 ? 'Both approved.' : `${2 - namedOk} of 2 not approved (QMS-01 quality policy, QMS-02 scope).`,
    to: '/compliance',
  });

  // 2. Procedures approved.
  const approved = d.procedures.filter((p) => p.status === 'approved');
  checks.push({
    key: 'approved', label: 'Procedures approved', clause: '7.5', weight: 20,
    score: ratio(approved.length, d.procedures.length),
    detail: d.procedures.length === 0 ? 'No procedures written.'
      : approved.length === d.procedures.length ? `All ${d.procedures.length} approved.`
      : `${d.procedures.length - approved.length} of ${d.procedures.length} are still drafts.`,
    to: '/compliance',
  });

  // 3. Approved procedures in date for review.
  const overdue = approved.filter((p) => reviewOverdue(p));
  checks.push({
    key: 'review', label: 'Procedures reviewed on time', clause: '7.5.2', weight: 5,
    score: approved.length ? 1 - ratio(overdue.length, approved.length) : 0,
    detail: !approved.length ? 'Nothing approved yet.' : overdue.length ? `${plural(overdue.length, 'procedure')} past the review date.` : 'None overdue.',
    to: '/compliance',
  });

  // 4. Staff have read the current version of each approved procedure.
  const needed = approved.length * d.staff.length;
  const emails = new Set(d.staff.map((s) => s.email));
  const read = d.acks.filter((a) => emails.has(a.user_email) && approved.some((p) => p.id === a.procedure_id && p.version === a.version)).length;
  checks.push({
    key: 'read', label: 'Staff have read the procedures', clause: '7.3', weight: 10,
    score: ratio(read, needed),
    detail: !needed ? 'Nothing approved to read yet.' : read >= needed ? 'Everyone has read every approved procedure.' : `${read} of ${needed} read confirmations recorded.`,
    to: '/compliance',
  });

  // 5. Training: every staff member has at least one current sign-off.
  const current = d.training.filter((t) => t.status === 'signed_off' && !(t.expires_on && String(t.expires_on) < today));
  const expired = d.training.filter((t) => t.status === 'signed_off' && t.expires_on && String(t.expires_on) < today).length;
  const peopleSigned = new Set(current.map((t) => String(t.person).trim().toLowerCase()));
  const staffCovered = d.staff.filter((s) => peopleSigned.has(s.name.trim().toLowerCase()) || peopleSigned.has(s.email)).length;
  const trainingBase = d.staff.length ? ratio(staffCovered, d.staff.length) : peopleSigned.size ? 1 : 0;
  checks.push({
    key: 'training', label: 'Training signed off', clause: '7.2', weight: 10,
    score: expired ? trainingBase * 0.5 : trainingBase,
    detail: !d.training.length ? 'No training records.'
      : `${staffCovered} of ${d.staff.length} staff have a current sign-off${expired ? `; ${plural(expired, 'sign-off')} expired` : ''}.`,
    to: '/compliance/r/training',
  });

  // 6. Objectives are being measured.
  const measured = d.kpis.filter((k) => {
    const cutoff = new Date(now.getTime() - (FRESH_DAYS[String(k.frequency)] ?? 124) * DAY).toISOString();
    return d.results.some((r) => r.kpi_id === k.id && String(r.created_at) >= cutoff);
  }).length;
  checks.push({
    key: 'kpis', label: 'Quality objectives measured', clause: '6.2 / 9.1', weight: 10,
    score: ratio(measured, d.kpis.length),
    detail: !d.kpis.length ? 'No objectives set.' : measured === d.kpis.length ? `All ${d.kpis.length} have a current result.` : `${d.kpis.length - measured} of ${d.kpis.length} objectives have no current result.`,
    to: '/compliance/r/results',
  });

  // 7. Internal audit: at least one completed in the last 12 months, none overdue.
  const auditsDone = d.audits.filter((a) => a.status === 'done' && String(a.done_on ?? '') >= yearAgo).length;
  const auditsLate = d.audits.filter((a) => a.status !== 'done' && String(a.planned_for) < today).length;
  checks.push({
    key: 'audit', label: 'Internal audit carried out', clause: '9.2', weight: 15,
    score: !auditsDone ? 0 : auditsLate ? 0.5 : 1,
    detail: !auditsDone ? 'No internal audit completed in the last 12 months.'
      : `${plural(auditsDone, 'audit')} completed in the last 12 months${auditsLate ? `; ${plural(auditsLate, 'planned audit')} overdue` : ''}.`,
    to: '/compliance/r/audits',
  });

  // 8. Management review held in the last 12 months, with minutes.
  const reviewed = d.reviews.filter((r) => String(r.held_on) >= yearAgo && String(r.held_on) <= today);
  const withMinutes = reviewed.filter((r) => String(r.minutes ?? '').trim()).length;
  checks.push({
    key: 'mgmt', label: 'Management review held', clause: '9.3', weight: 15,
    score: !reviewed.length ? 0 : withMinutes ? 1 : 0.5,
    detail: !reviewed.length ? 'No management review recorded in the last 12 months.' : withMinutes ? `Last held ${reviewed.map((r) => String(r.held_on)).sort().pop()}.` : 'Review recorded but the minutes are empty.',
    to: '/compliance/r/reviews',
  });

  // 9. Nonconformance and corrective action: in use, and nothing overdue.
  const open = d.log.filter((e) => e.status !== 'closed');
  const late = open.filter((e) => e.due_date && e.due_date < today).length;
  checks.push({
    key: 'log', label: 'Nonconformances and corrective actions managed', clause: '8.7 / 10.2', weight: 10,
    score: !d.log.length ? 0 : late ? Math.max(0, 1 - ratio(late, open.length)) * 0.5 : 1,
    detail: !d.log.length ? 'The quality log is empty — an auditor expects evidence the process is used.'
      : late ? `${plural(late, 'open record')} past the due date.` : `${plural(d.log.length, 'record')}, none overdue.`,
    to: '/compliance/log',
  });

  // 10. Suppliers: an approved list, scored in the last quarter.
  const activeSuppliers = d.suppliers.filter((s) => s.status === 'approved' || s.status === 'on_notice');
  const quarterAgo = new Date(now.getTime() - 124 * DAY).toISOString();
  const scored = activeSuppliers.filter((s) => d.scores.some((c) => c.supplier_id === s.id && String(c.created_at) >= quarterAgo)).length;
  checks.push({
    key: 'suppliers', label: 'Suppliers approved and scored', clause: '8.4', weight: 5,
    score: !activeSuppliers.length ? 0 : 0.5 + 0.5 * ratio(scored, activeSuppliers.length),
    detail: !activeSuppliers.length ? 'No approved suppliers listed.' : `${plural(activeSuppliers.length, 'supplier')} approved; ${scored} scored in the last quarter.`,
    to: '/compliance/r/suppliers',
  });

  // 11. Calibration — only counts when equipment is registered.
  const inService = d.equipment.filter((e) => e.status !== 'out_of_service');
  if (inService.length) {
    const inDate = inService.filter((e) => e.next_due_on && String(e.next_due_on) >= today).length;
    checks.push({
      key: 'equipment', label: 'Equipment checks in date', clause: '7.1.5', weight: 5,
      score: ratio(inDate, inService.length),
      detail: inDate === inService.length ? `All ${inService.length} in date.` : `${inService.length - inDate} of ${inService.length} overdue or with no due date.`,
      to: '/compliance/r/equipment',
    });
  }

  const totalWeight = checks.reduce((s, c) => s + c.weight, 0);
  const raw = (checks.reduce((s, c) => s + c.weight * c.score, 0) / totalWeight) * 100;
  // Never round up to a pass: 100 means every check is fully met.
  const score = checks.every((c) => c.score >= 1) ? 100 : Math.min(99, Math.floor(raw));
  return { score, verdict: score >= 100 ? 'pass' : score < FAIL_BELOW ? 'fail' : 'gaps', checks };
}

const REGISTER_TABLES: Record<string, string> = {
  training: 'compliance_training',
  suppliers: 'compliance_suppliers',
  scores: 'compliance_supplier_scores',
  audits: 'compliance_audits',
  reviews: 'compliance_reviews',
  kpis: 'compliance_kpis',
  results: 'compliance_kpi_results',
  equipment: 'compliance_equipment',
};

export function useAuditHealth() {
  const { user } = usePortalAuth();
  const domain = (user?.email ?? '').toLowerCase().split('@')[1];
  const procedures = useProcedures();
  const acks = useAcks();
  const staff = useStaff(domain);
  const log = useQualityLog();
  const registers = useQuery({
    queryKey: ['compliance-register', 'health-all'],
    staleTime: 60_000,
    queryFn: async () => {
      const entries = await Promise.all(Object.entries(REGISTER_TABLES).map(async ([key, table]) => {
        const { data, error } = await supabase.from(table).select('*');
        // A failed read must not look like an empty register.
        if (error) throw error;
        return [key, (data ?? []) as Row[]] as const;
      }));
      return Object.fromEntries(entries) as Record<string, Row[]>;
    },
  });

  const parts = [procedures, acks, staff, log, registers];
  const error = parts.find((p) => p.error)?.error as Error | undefined;
  const ready = parts.every((p) => p.data !== undefined);
  const health = ready && !error
    ? computeHealth({
        procedures: procedures.data!, acks: acks.data!, staff: staff.data!, log: log.data!,
        training: registers.data!.training, suppliers: registers.data!.suppliers, scores: registers.data!.scores,
        audits: registers.data!.audits, reviews: registers.data!.reviews, kpis: registers.data!.kpis,
        results: registers.data!.results, equipment: registers.data!.equipment,
      })
    : undefined;
  return { health, error, isLoading: !ready && !error };
}
