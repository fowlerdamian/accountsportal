-- QMS registers that the procedures refer to: training matrix, approved
-- supplier list + scorecards, audit programme, management reviews, KPIs +
-- results, and the equipment / calibration register. All company-domain RLS.

create table if not exists public.compliance_training (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  person         text not null,
  task           text not null,
  procedure_code text not null default '',
  status         text not null default 'in_training' check (status in ('in_training', 'signed_off')),
  signed_off_by  text not null default '',
  signed_off_on  date,
  expires_on     date,
  notes          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.compliance_suppliers (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  name           text not null,
  supplies       text not null default '',
  status         text not null default 'trial' check (status in ('trial', 'approved', 'on_notice', 'removed')),
  critical       boolean not null default false,
  approved_by    text not null default '',
  approved_on    date,
  last_audit_on  date,
  contact        text not null default '',
  notes          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.compliance_supplier_scores (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  supplier_id    uuid not null references public.compliance_suppliers (id) on delete cascade,
  period         text not null,
  on_time_pct    numeric,
  reject_pct     numeric,
  notes          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (supplier_id, period)
);

create table if not exists public.compliance_audits (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  area           text not null,
  planned_for    date not null,
  auditor        text not null default '',
  status         text not null default 'planned' check (status in ('planned', 'done')),
  done_on        date,
  score_pct      numeric,
  report         text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.compliance_reviews (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  held_on        date not null,
  attendees      text not null default '',
  minutes        text not null default '',
  decisions      text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists public.compliance_kpis (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  name           text not null,
  unit           text not null default '%',
  target         numeric not null,
  direction      text not null default 'at_least' check (direction in ('at_least', 'at_most')),
  frequency      text not null default 'Monthly',
  owner          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (company_domain, name)
);

create table if not exists public.compliance_kpi_results (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  kpi_id         uuid not null references public.compliance_kpis (id) on delete cascade,
  period         text not null,
  value          numeric not null,
  notes          text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (kpi_id, period)
);

create table if not exists public.compliance_equipment (
  id              uuid primary key default gen_random_uuid(),
  company_domain  text not null default public._caller_email_domain(),
  name            text not null,
  identifier      text not null default '',
  location        text not null default '',
  interval_months integer,
  last_checked_on date,
  next_due_on     date,
  checked_by      text not null default '',
  status          text not null default 'in_service' check (status in ('in_service', 'out_of_service')),
  notes           text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['compliance_training', 'compliance_suppliers', 'compliance_supplier_scores',
    'compliance_audits', 'compliance_reviews', 'compliance_kpis', 'compliance_kpi_results', 'compliance_equipment'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_domain_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated
         using (company_domain = public._caller_email_domain())
         with check (company_domain = public._caller_email_domain())',
      t || '_domain_all', t);
  end loop;
end $$;

-- Management-review actions live in the quality log alongside everything else
-- that has an owner and a due date.
alter table public.compliance_quality_log drop constraint if exists compliance_quality_log_type_check;
alter table public.compliance_quality_log add constraint compliance_quality_log_type_check
  check (type in ('nonconformance', 'corrective_action', 'improvement', 'audit_finding', 'risk', 'review_action'));

-- The targets the business has already set for itself (from the QMS interview).
insert into public.compliance_kpis (company_domain, name, unit, target, direction, frequency, owner) values
  ('automotivegroup.com.au', 'On-time delivery',                '%',      98, 'at_least', 'Monthly',   'Operations'),
  ('automotivegroup.com.au', 'First-pass yield',                '%',      96, 'at_least', 'Monthly',   'Operations'),
  ('automotivegroup.com.au', 'Scrap and rework',                '%',       5, 'at_most',  'Monthly',   'Operations'),
  ('automotivegroup.com.au', 'Incoming lines rejected',         '%',       2, 'at_most',  'Monthly',   'Procurement Manager'),
  ('automotivegroup.com.au', 'Major complaints',                'count',   0, 'at_most',  'Quarterly', 'General Manager'),
  ('automotivegroup.com.au', 'Customer satisfaction score',     '/10',     8, 'at_least', 'Quarterly', 'General Manager'),
  ('automotivegroup.com.au', 'Internal audit score',            '%',      90, 'at_least', 'Yearly',    'Quality Manager')
on conflict (company_domain, name) do nothing;

-- Point the draft procedures at the registers that now exist. Only touches
-- procedures nobody has approved yet.
update public.compliance_procedures set body = replace(body,
  'the manager signs it off in the training record with the date.',
  'the manager signs it off in the [training matrix](/compliance/r/training) with the date.')
  where code = 'HR-01' and version = 0;
update public.compliance_procedures set body = replace(body,
  'The training record showing each person',
  'The [training matrix](/compliance/r/training) showing each person')
  where code = 'HR-01' and version = 0;
update public.compliance_procedures set body = replace(body,
  'Use a supplier on the approved supplier list.',
  'Use a supplier on the [approved supplier list](/compliance/r/suppliers).')
  where code = 'PUR-01' and version = 0;
update public.compliance_procedures set body = replace(body,
  'the supplier is added to the approved supplier list.',
  'the supplier is added to the [approved supplier list](/compliance/r/suppliers) as a trial supplier, then approved after the first delivery passes.')
  where code = 'PUR-02' and version = 0;
update public.compliance_procedures set body = replace(body,
  'Record the scorecard and compare it with the previous quarter.',
  'Record the [scorecard](/compliance/r/scorecards) and compare it with the previous quarter.')
  where code = 'PUR-03' and version = 0;
update public.compliance_procedures set body = replace(body,
  'the Quality Manager sets the audit programme: which area, which month, which auditor.',
  'the Quality Manager sets the [audit programme](/compliance/r/audits): which area, which month, which auditor.')
  where code = 'QUA-03' and version = 0;
update public.compliance_procedures set body = replace(body,
  'Write the report within 5 working days: scope, what was checked, findings and observations.',
  'Write the report on the audit''s entry in the audit programme within 5 working days: scope, what was checked, findings and observations.')
  where code = 'QUA-03' and version = 0;
update public.compliance_procedures set body = replace(body,
  'the Quality Manager gathers the figures for the period: on-time delivery',
  'the Quality Manager gathers the figures for the period from the [KPI results](/compliance/r/results): on-time delivery')
  where code = 'QUA-04' and version = 0;
update public.compliance_procedures set body = replace(body,
  'Record every decision as an action with one owner and a date.',
  'Record every decision as a review action in the [Quality log](/compliance/log) with one owner and a date.')
  where code = 'QUA-04' and version = 0;
update public.compliance_procedures set body = replace(body,
  'Issue the minutes within 5 business days and track the actions monthly until they are closed.',
  'Record the minutes under [management reviews](/compliance/r/reviews) within 5 business days and track the actions monthly until they are closed.')
  where code = 'QUA-04' and version = 0;
