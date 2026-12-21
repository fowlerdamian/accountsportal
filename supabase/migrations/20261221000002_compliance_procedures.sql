-- Procedures library — replaces the ISO document generator.
--
-- The Compliance app used to interview the user and generate ISO 9001 documents
-- into one jsonb blob (compliance_app_state.state->'documents'). It is now a
-- reference library: one row per working procedure, written to be followed.
-- Editing a procedure returns it to 'draft'; approving stamps the approver and
-- bumps the version, which is the document-control record.

create table if not exists public.compliance_procedures (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  code           text not null,
  title          text not null,
  area           text not null,
  summary        text not null default '',
  owner          text not null default '',
  iso_clause     text not null default '',
  body           text not null default '',
  status         text not null default 'draft' check (status in ('draft', 'approved')),
  version        integer not null default 0,
  approved_by    text,
  approved_at    timestamptz,
  review_due     date,
  -- What changed in the draft now awaiting approval; copied onto the version
  -- record when it is approved.
  change_note    text not null default '',
  sort_order     integer not null default 0,
  updated_by     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (company_domain, code)
);

alter table public.compliance_procedures enable row level security;

drop policy if exists compliance_procedures_domain_all on public.compliance_procedures;
create policy compliance_procedures_domain_all on public.compliance_procedures
  for all to authenticated
  using (company_domain = public._caller_email_domain())
  with check (company_domain = public._caller_email_domain());

-- ── Version control ─────────────────────────────────────────────────────────
-- Every approval writes an immutable snapshot of exactly what was approved.
-- The snapshot is taken by a trigger, not the client, so the history cannot be
-- skipped or back-filled from the browser; there is no update or delete policy.

create table if not exists public.compliance_procedure_versions (
  id             uuid primary key default gen_random_uuid(),
  procedure_id   uuid not null references public.compliance_procedures (id) on delete cascade,
  company_domain text not null,
  version        integer not null,
  code           text not null,
  title          text not null,
  area           text not null,
  summary        text not null,
  owner          text not null,
  iso_clause     text not null,
  body           text not null,
  change_note    text not null default '',
  edited_by      text,
  approved_by    text,
  approved_at    timestamptz not null default now(),
  unique (procedure_id, version)
);

alter table public.compliance_procedure_versions enable row level security;

drop policy if exists compliance_procedure_versions_domain_select on public.compliance_procedure_versions;
create policy compliance_procedure_versions_domain_select on public.compliance_procedure_versions
  for select to authenticated
  using (company_domain = public._caller_email_domain());

create or replace function public.compliance_procedures_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    -- New procedures always start as an unapproved draft.
    new.status := 'draft'; new.version := 0; new.approved_by := null; new.approved_at := null;
    return new;
  end if;

  if new.status = 'approved' and old.status = 'draft' then
    -- Approval: exactly one version up, of the text as it stood.
    if new.version <> old.version + 1 then
      raise exception 'approval must raise the version by exactly one';
    end if;
    if (new.title, new.area, new.summary, new.owner, new.iso_clause, new.body, new.code)
       is distinct from (old.title, old.area, old.summary, old.owner, old.iso_clause, old.body, old.code) then
      raise exception 'content cannot change in the same step as approval';
    end if;
    new.approved_at := now();
    insert into public.compliance_procedure_versions
      (procedure_id, company_domain, version, code, title, area, summary, owner, iso_clause, body,
       change_note, edited_by, approved_by, approved_at)
    values
      (new.id, new.company_domain, new.version, new.code, new.title, new.area, new.summary, new.owner,
       new.iso_clause, new.body, new.change_note, new.updated_by, new.approved_by, new.approved_at);
    new.change_note := '';
    return new;
  end if;

  -- Any other update: the version number only moves through approval, and
  -- changed content is a draft until someone approves it.
  new.version := old.version;
  if (new.title, new.area, new.summary, new.owner, new.iso_clause, new.body, new.code)
     is distinct from (old.title, old.area, old.summary, old.owner, old.iso_clause, old.body, old.code) then
    new.status := 'draft';
  else
    new.status := old.status;
  end if;
  return new;
end $$;

drop trigger if exists compliance_procedures_guard on public.compliance_procedures;
create trigger compliance_procedures_guard
  before insert or update on public.compliance_procedures
  for each row execute function public.compliance_procedures_guard();

-- An approved procedure is a controlled record: it can be superseded, not deleted.
create or replace function public.compliance_procedures_no_delete()
returns trigger
language plpgsql
as $$
begin
  if old.version > 0 then
    raise exception 'procedure % has approved versions and cannot be deleted', old.code;
  end if;
  return old;
end $$;

drop trigger if exists compliance_procedures_no_delete on public.compliance_procedures;
create trigger compliance_procedures_no_delete
  before delete on public.compliance_procedures
  for each row execute function public.compliance_procedures_no_delete();

-- ── Read & acknowledge ──────────────────────────────────────────────────────
-- One row per person per approved version: the evidence that a procedure was
-- communicated (ISO 9001 7.3 / 7.5.3). A new version needs a new acknowledgement.
-- Rows are written by the reader for themselves only and never changed.

create table if not exists public.compliance_procedure_acks (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  procedure_id   uuid not null references public.compliance_procedures (id) on delete cascade,
  version        integer not null check (version > 0),
  user_email     text not null default lower(auth.jwt() ->> 'email'),
  acked_at       timestamptz not null default now(),
  unique (procedure_id, version, user_email)
);

alter table public.compliance_procedure_acks enable row level security;

drop policy if exists compliance_procedure_acks_domain_select on public.compliance_procedure_acks;
create policy compliance_procedure_acks_domain_select on public.compliance_procedure_acks
  for select to authenticated
  using (company_domain = public._caller_email_domain());

drop policy if exists compliance_procedure_acks_own_insert on public.compliance_procedure_acks;
create policy compliance_procedure_acks_own_insert on public.compliance_procedure_acks
  for insert to authenticated
  with check (
    company_domain = public._caller_email_domain()
    and user_email = lower(auth.jwt() ->> 'email')
    and exists (
      select 1 from public.compliance_procedures p
      where p.id = procedure_id and p.status = 'approved' and p.version = compliance_procedure_acks.version
    )
  );

-- ── Quality log ─────────────────────────────────────────────────────────────
-- The records the procedures tell people to raise: nonconformances, corrective
-- actions, improvement ideas, audit findings and risks, in one register.

create table if not exists public.compliance_quality_log (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  seq            bigint generated always as identity,
  type           text not null check (type in ('nonconformance', 'corrective_action', 'improvement', 'audit_finding', 'risk')),
  title          text not null,
  details        text not null default '',
  source         text not null default '',
  severity       text not null default 'medium' check (severity in ('low', 'medium', 'high')),
  owner          text not null default '',
  due_date       date,
  root_cause     text not null default '',
  action_taken   text not null default '',
  verification   text not null default '',
  status         text not null default 'open' check (status in ('open', 'in_progress', 'closed')),
  procedure_code text not null default '',
  raised_by      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  closed_at      timestamptz,
  closed_by      text
);

alter table public.compliance_quality_log enable row level security;

drop policy if exists compliance_quality_log_domain_all on public.compliance_quality_log;
create policy compliance_quality_log_domain_all on public.compliance_quality_log
  for all to authenticated
  using (company_domain = public._caller_email_domain())
  with check (company_domain = public._caller_email_domain());
