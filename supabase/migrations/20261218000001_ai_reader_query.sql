-- Read-only SQL access for the portal's AI assistants.
--
-- ai_run_query() executes a model-written SELECT as `ai_reader`, a NOLOGIN role
-- that inherits only `authenticated`. With the caller's verified user id placed in
-- the JWT claims, every RLS policy applies exactly as it does in the portal UI, so
-- an assistant can never read more than the person asking could.
--
-- SECURITY DEFINER (owned by ai_reader, not postgres) is deliberate: Postgres
-- refuses SET ROLE inside a security-definer function, which stops a query using
-- the authenticator session to climb to service_role.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'ai_reader') then
    create role ai_reader nologin;
  end if;
end $$;
grant authenticated to ai_reader with inherit true, set false;
grant ai_reader to postgres with set true;

-- Views with no grant to `authenticated`; their base tables are already readable by it.
grant select on public.xero_overdue_receivables, public.xero_overdue_payables,
                public.xero_unreconciled, public.xero_invoice_lines_detail to ai_reader;

-- Cash Flow tab data is service-role only in RLS (the edge function serves it).
drop policy if exists ai_reader_select on public.cashflow_cache;
create policy ai_reader_select on public.cashflow_cache for select to ai_reader using (public.is_staff(auth.uid()));
drop policy if exists ai_reader_select on public.cashflow_forecast_log;
create policy ai_reader_select on public.cashflow_forecast_log for select to ai_reader using (public.is_staff(auth.uid()));
drop policy if exists ai_reader_select on public.cashflow_monthly_metrics;
create policy ai_reader_select on public.cashflow_monthly_metrics for select to ai_reader using (public.is_staff(auth.uid()));

create or replace function public.ai_run_query(
  p_sql text, p_user_id uuid, p_email text default null, p_max_rows int default 200
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
set statement_timeout to '15s'
as $fn$
declare
  q text := regexp_replace(btrim(p_sql, E' \t\r\n'), ';\s*$', '');
  n int := least(greatest(coalesce(p_max_rows, 200), 1), 2000);
  result jsonb;
begin
  if p_user_id is null then raise exception 'A user id is required'; end if;

  if q !~* '^\s*(/\*.*?\*/\s*|--[^\n]*\n\s*)*(select|with)\M' then
    raise exception 'Only SELECT queries are permitted';
  end if;
  -- Identity/GUC tampering, dynamic SQL, stalls, and non-portal schemas.
  if q ~* '\m(set_config|current_setting|pg_settings|(query|cursor|table|schema|database)_to_xml\w*|pg_sleep\w*|pg_advisory\w*|pg_try_advisory\w*|pg_notify|dblink\w*|pg_read\w*|pg_ls\w*|lo_\w+)\M'
     or q ~* '\mu&["'']'
     or q ~* '\m(net|cron|vault|auth|storage|realtime|supabase_functions)"?\s*\.\s*"?(http|_http|job|secrets|decrypted|users|sessions|identities|refresh|objects|buckets|messages|hooks)' then
    raise exception 'That function or schema is not available to the assistant';
  end if;
  if q ~* '\m(xero_tokens|ai_chat_messages|gchat_messages|xero_chat_sessions|cin7_chat_sessions|google_chat_webhook_url|webhook_url)\M' then
    raise exception 'That table or column is private and not available to the assistant';
  end if;

  perform set_config('transaction_read_only', 'on', true);
  perform set_config('request.headers', '{}', true);
  perform set_config('request.jwt.claim.sub', p_user_id::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user_id, 'role', 'authenticated', 'email', p_email)::text, true);

  execute format(
    E'select jsonb_agg(to_jsonb(r)) from (select * from (%s\n) ai_q limit %s) r', q, n + 1
  ) into result;
  result := coalesce(result, '[]'::jsonb);

  return jsonb_build_object(
    'rows', case when jsonb_array_length(result) > n then result - n else result end,
    'row_count', least(jsonb_array_length(result), n),
    'more_rows_exist', jsonb_array_length(result) > n
  );
end $fn$;

-- Live schema description, so prompts cannot drift from the real columns.
create or replace function public.ai_schema_catalog() returns text
language sql stable security definer set search_path to 'public'
as $fn$
  with rel as (
    select c.oid, c.relname, c.relkind from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m')
      and has_table_privilege(c.oid, 'select')
      and c.relname not in ('xero_tokens','ai_chat_messages','gchat_messages','xero_chat_sessions',
        'cin7_chat_sessions','chat_outbox','label_orders_seen','cin7_stat_maps','fb_admin_run_requests',
        'user_tile_settings','compliance_app_state_backups','cin7_stat_pending')
  ), cols as (
    select a.attrelid, string_agg(a.attname || ' ' ||
      case when t.typtype = 'e' then 'enum(' || (select string_agg(e.enumlabel, '|' order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid) || ')'
           else replace(replace(replace(format_type(a.atttypid, null), 'timestamp with time zone', 'timestamptz'), 'character varying', 'text'), 'double precision', 'float') end,
      ', ' order by a.attnum) txt
    from pg_attribute a join pg_type t on t.oid = a.atttypid
    where a.attnum > 0 and not a.attisdropped and a.attname !~ 'webhook_url'
      and a.attrelid in (select oid from rel)
    group by 1
  ), cons as (
    select conrelid, string_agg(case contype
        when 'f' then (select string_agg(attname, ',') from pg_attribute where attrelid = conrelid and attnum = any(conkey)) || ' -> ' || confrelid::regclass::text
        else regexp_replace(pg_get_constraintdef(con.oid), '::text|CHECK |ARRAY', '', 'g') end, '; ' order by contype, conname) txt
    from pg_constraint con
    where conrelid in (select oid from rel)
      and (contype = 'f' and confrelid in (select oid from rel)
           or contype = 'c' and pg_get_constraintdef(con.oid) like '%ARRAY[%')
    group by 1
  )
  select string_agg(r.relname || case when r.relkind in ('v','m') then ' [view]' else '' end
    || '(' || c.txt || ')' || coalesce(' {' || k.txt || '}', ''), E'\n' order by r.relname)
  from rel r join cols c on c.attrelid = r.oid left join cons k on k.conrelid = r.oid
$fn$;

revoke all on function public.ai_run_query(text, uuid, text, int) from public, anon, authenticated;
revoke all on function public.ai_schema_catalog() from public, anon, authenticated;
grant execute on function public.ai_run_query(text, uuid, text, int) to service_role;
grant execute on function public.ai_schema_catalog() to service_role;

grant create on schema public to ai_reader;
alter function public.ai_run_query(text, uuid, text, int) owner to ai_reader;
alter function public.ai_schema_catalog() owner to ai_reader;
revoke create on schema public from ai_reader;
