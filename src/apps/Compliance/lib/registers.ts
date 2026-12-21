// Config for the QMS registers. Each register is one table, rendered by
// pages/RegisterPage.tsx as a list plus an edit dialog — add a register by
// adding an entry here (and its table + RLS in a migration).

export type Row = Record<string, unknown> & { id: string };
export type Tone = 'good' | 'bad' | 'warn' | 'muted';

export interface Field {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'date' | 'number' | 'select' | 'checkbox' | 'ref';
  options?: [value: string, label: string][];
  /** For 'ref': the register whose rows are offered, and the column shown. */
  ref?: { register: string; labelKey: string };
  required?: boolean;
  placeholder?: string;
  /** Show in the list row's secondary line. */
  list?: boolean;
}

export interface RegisterConfig {
  key: string;
  table: string;
  title: string;
  singular: string;
  /** Tab group in the app navigation; registers sharing a group show as sub-tabs. */
  group: string;
  fields: Field[];
  titleKey: string;
  orderBy: { column: string; ascending: boolean };
  defaults: Record<string, unknown>;
  /** Badge shown on each row. `refs` holds the rows of any referenced register, by id. */
  badge?: (row: Row, refs: Record<string, Row>) => { label: string; tone: Tone } | null;
  /** Optional check before saving; return a message to refuse. */
  validate?: (row: Record<string, unknown>) => string | null;
}

const today = () => new Date().toISOString().slice(0, 10);
const past = (d: unknown) => typeof d === 'string' && d !== '' && d < today();
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

export const REGISTERS: RegisterConfig[] = [
  {
    key: 'training', table: 'compliance_training', title: 'Training matrix', singular: 'sign-off', group: 'Training',
    titleKey: 'task', orderBy: { column: 'person', ascending: true },
    defaults: { status: 'in_training' },
    fields: [
      { key: 'person', label: 'Person', type: 'text', required: true, list: true },
      { key: 'task', label: 'Task', type: 'text', required: true },
      { key: 'procedure_code', label: 'Procedure code', type: 'text', placeholder: 'WHS-01' },
      { key: 'status', label: 'Status', type: 'select', options: [['in_training', 'In training'], ['signed_off', 'Signed off']] },
      { key: 'signed_off_by', label: 'Signed off by', type: 'text', list: true },
      { key: 'signed_off_on', label: 'Signed off on', type: 'date', list: true },
      { key: 'expires_on', label: 'Expires (licences, certificates)', type: 'date' },
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    validate: (r) => (r.status === 'signed_off' && (!r.signed_off_by || !r.signed_off_on) ? 'Record who signed it off and when' : null),
    badge: (r) =>
      r.status !== 'signed_off' ? { label: 'In training', tone: 'warn' }
      : past(r.expires_on) ? { label: 'Expired', tone: 'bad' }
      : { label: 'Signed off', tone: 'good' },
  },
  {
    key: 'suppliers', table: 'compliance_suppliers', title: 'Approved supplier list', singular: 'supplier', group: 'Suppliers',
    titleKey: 'name', orderBy: { column: 'name', ascending: true },
    defaults: { status: 'trial', critical: false },
    fields: [
      { key: 'name', label: 'Supplier', type: 'text', required: true },
      { key: 'supplies', label: 'What they supply', type: 'text', list: true },
      { key: 'status', label: 'Status', type: 'select', options: [['trial', 'Trial'], ['approved', 'Approved'], ['on_notice', 'On notice'], ['removed', 'Removed']] },
      { key: 'critical', label: 'Critical supplier (audited yearly)', type: 'checkbox' },
      { key: 'approved_by', label: 'Approved by', type: 'text' },
      { key: 'approved_on', label: 'Approved on', type: 'date', list: true },
      { key: 'last_audit_on', label: 'Last audited', type: 'date' },
      { key: 'contact', label: 'Contact', type: 'text' },
      { key: 'notes', label: 'Evaluation notes', type: 'textarea' },
    ],
    validate: (r) => (r.status === 'approved' && (!r.approved_by || !r.approved_on) ? 'Record who approved the supplier and when' : null),
    badge: (r) => ({
      label: ({ trial: 'Trial', approved: 'Approved', on_notice: 'On notice', removed: 'Removed' } as Record<string, string>)[String(r.status)],
      tone: r.status === 'approved' ? 'good' : r.status === 'trial' ? 'warn' : r.status === 'on_notice' ? 'bad' : 'muted',
    }),
  },
  {
    key: 'scorecards', table: 'compliance_supplier_scores', title: 'Scorecards', singular: 'scorecard', group: 'Suppliers',
    titleKey: 'supplier_id', orderBy: { column: 'period', ascending: false },
    defaults: {},
    fields: [
      { key: 'supplier_id', label: 'Supplier', type: 'ref', ref: { register: 'suppliers', labelKey: 'name' }, required: true },
      { key: 'period', label: 'Period', type: 'text', required: true, placeholder: '2026-Q4', list: true },
      { key: 'on_time_pct', label: 'Deliveries on time %', type: 'number', list: true },
      { key: 'reject_pct', label: 'Incoming lines rejected %', type: 'number', list: true },
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    // Rejections over the 2% target put the scorecard in the red.
    badge: (r) => {
      const rej = num(r.reject_pct);
      return rej === null ? null : rej > 2 ? { label: 'Over 2% rejected', tone: 'bad' } : { label: 'On target', tone: 'good' };
    },
  },
  {
    key: 'audits', table: 'compliance_audits', title: 'Audit programme', singular: 'audit', group: 'Audits',
    titleKey: 'area', orderBy: { column: 'planned_for', ascending: true },
    defaults: { status: 'planned' },
    fields: [
      { key: 'area', label: 'Area audited', type: 'text', required: true },
      { key: 'planned_for', label: 'Planned for', type: 'date', required: true, list: true },
      { key: 'auditor', label: 'Auditor', type: 'text', list: true },
      { key: 'status', label: 'Status', type: 'select', options: [['planned', 'Planned'], ['done', 'Done']] },
      { key: 'done_on', label: 'Done on', type: 'date' },
      { key: 'score_pct', label: 'Score %', type: 'number', list: true },
      { key: 'report', label: 'Report', type: 'textarea' },
    ],
    validate: (r) => (r.status === 'done' && (!r.done_on || !String(r.report ?? '').trim()) ? 'Record the date and the report before marking it done' : null),
    badge: (r) =>
      r.status === 'done' ? { label: 'Done', tone: 'good' }
      : past(r.planned_for) ? { label: 'Overdue', tone: 'bad' }
      : { label: 'Planned', tone: 'muted' },
  },
  {
    key: 'reviews', table: 'compliance_reviews', title: 'Management reviews', singular: 'review', group: 'Reviews',
    titleKey: 'held_on', orderBy: { column: 'held_on', ascending: false },
    defaults: {},
    fields: [
      { key: 'held_on', label: 'Held on', type: 'date', required: true },
      { key: 'attendees', label: 'Attendees', type: 'text', list: true },
      { key: 'minutes', label: 'Minutes', type: 'textarea' },
      { key: 'decisions', label: 'Decisions', type: 'textarea' },
    ],
  },
  {
    key: 'kpis', table: 'compliance_kpis', title: 'Objectives', singular: 'objective', group: 'KPIs',
    titleKey: 'name', orderBy: { column: 'name', ascending: true },
    defaults: { unit: '%', direction: 'at_least', frequency: 'Monthly' },
    fields: [
      { key: 'name', label: 'Measure', type: 'text', required: true },
      { key: 'target', label: 'Target', type: 'number', required: true, list: true },
      { key: 'unit', label: 'Unit', type: 'text', list: true },
      { key: 'direction', label: 'Target is', type: 'select', options: [['at_least', 'At least'], ['at_most', 'At most']] },
      { key: 'frequency', label: 'Measured', type: 'select', options: [['Monthly', 'Monthly'], ['Quarterly', 'Quarterly'], ['Yearly', 'Yearly']], list: true },
      { key: 'owner', label: 'Owner', type: 'text', list: true },
    ],
  },
  {
    key: 'results', table: 'compliance_kpi_results', title: 'Results', singular: 'result', group: 'KPIs',
    titleKey: 'kpi_id', orderBy: { column: 'period', ascending: false },
    defaults: {},
    fields: [
      { key: 'kpi_id', label: 'Measure', type: 'ref', ref: { register: 'kpis', labelKey: 'name' }, required: true },
      { key: 'period', label: 'Period', type: 'text', required: true, placeholder: '2026-12 or 2026-Q4', list: true },
      { key: 'value', label: 'Result', type: 'number', required: true, list: true },
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    badge: (r, refs) => {
      const kpi = refs[String(r.kpi_id)];
      const v = num(r.value);
      const target = num(kpi?.target);
      if (!kpi || v === null || target === null) return null;
      const met = kpi.direction === 'at_most' ? v <= target : v >= target;
      return { label: `${met ? 'Met' : 'Missed'} · target ${target}${kpi.unit === 'count' ? '' : kpi.unit}`, tone: met ? 'good' : 'bad' };
    },
  },
  {
    key: 'equipment', table: 'compliance_equipment', title: 'Equipment and calibration', singular: 'item', group: 'Equipment',
    titleKey: 'name', orderBy: { column: 'next_due_on', ascending: true },
    defaults: { status: 'in_service' },
    fields: [
      { key: 'name', label: 'Equipment', type: 'text', required: true },
      { key: 'identifier', label: 'ID or serial', type: 'text', list: true },
      { key: 'location', label: 'Location', type: 'text', list: true },
      { key: 'interval_months', label: 'Check every (months)', type: 'number' },
      { key: 'last_checked_on', label: 'Last checked', type: 'date' },
      { key: 'next_due_on', label: 'Next due', type: 'date', list: true },
      { key: 'checked_by', label: 'Checked by', type: 'text' },
      { key: 'status', label: 'Status', type: 'select', options: [['in_service', 'In service'], ['out_of_service', 'Out of service']] },
      { key: 'notes', label: 'Notes', type: 'textarea' },
    ],
    badge: (r) =>
      r.status === 'out_of_service' ? { label: 'Out of service', tone: 'muted' }
      : past(r.next_due_on) ? { label: 'Check overdue', tone: 'bad' }
      : r.next_due_on ? { label: 'In date', tone: 'good' }
      : { label: 'No due date', tone: 'warn' },
  },
];

export const registerByKey = (key: string | undefined) => REGISTERS.find((r) => r.key === key);

/** App navigation: Procedures, Quality log, then one tab per register group. */
export const NAV: { label: string; to: string; keys: string[] }[] = [
  { label: 'Procedures', to: '/compliance', keys: [] },
  { label: 'Quality log', to: '/compliance/log', keys: [] },
  ...[...new Set(REGISTERS.map((r) => r.group))].map((group) => {
    const members = REGISTERS.filter((r) => r.group === group);
    return { label: group, to: `/compliance/r/${members[0].key}`, keys: members.map((m) => m.key) };
  }),
];
