-- Set once when Chat has been told an auto label sat unclaimed (station not printing).
alter table public.label_print_jobs add column if not exists stale_alerted_at timestamptz;
-- Existing backlog must not alert.
update public.label_print_jobs set stale_alerted_at = now() where status = 'queued' and stale_alerted_at is null;
