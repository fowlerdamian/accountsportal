-- Compliance (ISO) app: move supporting docs, action items, PDF header config and
-- the evidence bucket out of the legacy "MyAudit" Supabase project and into the
-- portal project.
--
-- Why: the Compliance pages talked to the legacy project with its public anon
-- key and no signed-in session, so those tables and the evidence bucket were
-- readable by anyone holding the key that ships in the frontend bundle. Here
-- they sit behind the same company-domain RLS as compliance_app_state.

create table if not exists public.compliance_supporting_docs (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  document_id    text not null,
  title          text not null,
  description    text,
  clause         text,
  file_name      text,
  file_path      text,
  file_size      bigint,
  uploaded_by    text,
  uploaded_at    timestamptz,
  status         text not null default 'required' check (status in ('required', 'uploaded')),
  created_at     timestamptz not null default now()
);
create index if not exists compliance_supporting_docs_domain_doc_idx
  on public.compliance_supporting_docs (company_domain, document_id);

create table if not exists public.compliance_actions (
  id             uuid primary key default gen_random_uuid(),
  company_domain text not null default public._caller_email_domain(),
  document_id    text not null,
  question_index integer not null default 0,
  question_text  text not null default '',
  answer_text    text not null default '',
  ai_feedback    text not null default '',
  status         text not null default 'open' check (status in ('open', 'closed')),
  created_by     text,
  created_at     timestamptz not null default now(),
  closed_at      timestamptz
);
create index if not exists compliance_actions_domain_doc_idx
  on public.compliance_actions (company_domain, document_id);

create table if not exists public.compliance_header_config (
  id                uuid primary key default gen_random_uuid(),
  company_domain    text not null unique default public._caller_email_domain(),
  logo_position     text not null default 'left',
  logo_size         integer not null default 105,
  company_name_size integer not null default 17,
  show_address      boolean not null default true,
  show_phone        boolean not null default false,
  show_email        boolean not null default false,
  show_website      boolean not null default false,
  show_abn          boolean not null default false,
  accent_color      text not null default '#1a1a2e',
  created_by        text,
  updated_at        timestamptz not null default now()
);

alter table public.compliance_supporting_docs enable row level security;
alter table public.compliance_actions         enable row level security;
alter table public.compliance_header_config   enable row level security;

do $$
declare t text;
begin
  foreach t in array array['compliance_supporting_docs', 'compliance_actions', 'compliance_header_config'] loop
    execute format('drop policy if exists %I on public.%I', t || '_domain_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated
         using (company_domain = public._caller_email_domain())
         with check (company_domain = public._caller_email_domain())',
      t || '_domain_all', t);
  end loop;
end $$;

-- Private evidence bucket. Object keys are "<company domain>/<document id>/<file>".
insert into storage.buckets (id, name, public, file_size_limit)
values ('compliance-evidence', 'compliance-evidence', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists compliance_evidence_domain_select on storage.objects;
drop policy if exists compliance_evidence_domain_insert on storage.objects;
drop policy if exists compliance_evidence_domain_update on storage.objects;
drop policy if exists compliance_evidence_domain_delete on storage.objects;

create policy compliance_evidence_domain_select on storage.objects for select to authenticated
  using (bucket_id = 'compliance-evidence' and (storage.foldername(name))[1] = public._caller_email_domain());
create policy compliance_evidence_domain_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'compliance-evidence' and (storage.foldername(name))[1] = public._caller_email_domain());
create policy compliance_evidence_domain_update on storage.objects for update to authenticated
  using (bucket_id = 'compliance-evidence' and (storage.foldername(name))[1] = public._caller_email_domain())
  with check (bucket_id = 'compliance-evidence' and (storage.foldername(name))[1] = public._caller_email_domain());
create policy compliance_evidence_domain_delete on storage.objects for delete to authenticated
  using (bucket_id = 'compliance-evidence' and (storage.foldername(name))[1] = public._caller_email_domain());

-- Carry over the rows that existed in the legacy project (2026-12-21): five
-- "required" evidence placeholders with no file attached, and the PDF header
-- settings. The legacy action-items table was empty.
insert into public.compliance_supporting_docs (id, company_domain, document_id, title, description, clause, status, created_at) values
  ('31e2d960-0ab3-4bf6-87f1-c6188f1506ed', 'automotivegroup.com.au', 'competence-training',   'Evidence of Training Records',  'Training certificates, attendance records, or sign-off sheets for employee training.', '7.2', 'required', '2026-02-27T00:48:07.552421+00:00'),
  ('e974447d-cbb8-48d3-b4cb-0d9ef84baf75', 'automotivegroup.com.au', 'competence-training',   'Skills Matrix',                 'A matrix showing employee competencies against required skills for their roles.',      '7.2', 'required', '2026-02-27T00:48:24.909539+00:00'),
  ('10f7b0d2-8255-492a-b83a-42c1fc6476a9', 'automotivegroup.com.au', 'competence-training',   'Qualification Certificates',    'Trade certificates, licences, or professional qualifications for relevant roles.',     '7.2', 'required', '2026-02-27T00:48:13.200069+00:00'),
  ('2016791f-ed70-4f2b-ad36-1d0e96948177', 'automotivegroup.com.au', 'nonconforming-product', 'Nonconformance Reports (NCRs)', 'Records of nonconforming product/service with disposition decisions.',                 '8.7', 'required', '2026-02-27T05:20:29.724257+00:00'),
  ('ef375ce0-3c29-4dde-aab8-7ac2c3f9f483', 'automotivegroup.com.au', 'document-control',      'Document Master List',          'Register of all controlled documents with revision status and approval.',              '7.5', 'required', '2026-02-27T05:33:30.579428+00:00')on conflict (id) do nothing;

insert into public.compliance_header_config
  (company_domain, logo_position, logo_size, company_name_size, show_address, show_phone, show_email, show_website, show_abn, accent_color)
values ('automotivegroup.com.au', 'left', 105, 17, true, false, false, false, false, '#1a1a2e')
on conflict (company_domain) do nothing;
