-- =============================================================================
-- Migration: scan_schedules — Scheduled Automatic Scans (Website Security)
--
-- Design notes
--   * Reuses existing assets only: domains are verified rows in
--     website_domains; executions produce ordinary website_scans /
--     website_findings rows (no duplicate scan or finding tables).
--   * schedule_config (frequency/time/timezone) is user input; ALL execution
--     timestamps (next_run_at, last_run_at, run rows) are stored in UTC.
--     Next-run instants are computed by scan_schedule_next_run() with full
--     timezone/DST rules; clients mirror the math for preview only — the
--     database value is authoritative.
--   * Ownership: schedule creation requires an authenticated user's own
--     website_domains row WITH a persisted verification nonce (the nonce is
--     public — it is published in the domain's DNS TXT record). Every
--     execution revalidates the TXT record server-side via the existing
--     website-scanner edge function before scanning anything.
--   * Concurrency: claim_due_scan_schedules() claims due rows with
--     FOR UPDATE SKIP LOCKED so overlapping schedulers can never double-scan.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1) website_domains: persist the verification nonce so the SERVER can
--    revalidate ownership on scheduled runs (previously browser-only).
-- -----------------------------------------------------------------------------
alter table public.website_domains
  add column if not exists verification_nonce text;

-- -----------------------------------------------------------------------------
-- 2) scan_schedules — one row per user-configured schedule.
-- -----------------------------------------------------------------------------
create table if not exists public.scan_schedules (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users (id) on delete cascade,
  -- Cascade: deleting a verified domain removes its schedules automatically.
  domain_id            uuid not null references public.website_domains (id) on delete cascade,
  schedule_name        text check (schedule_name is null or char_length(schedule_name) between 1 and 80),
  frequency            text not null check (frequency in ('daily', 'weekly', 'monthly')),
  -- Wall-clock local time (HH:MM:SS) interpreted in `timezone`.
  scheduled_time       time not null default '09:00',
  timezone             text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  -- UTC instants; null next_run_at while disabled.
  next_run_at          timestamptz,
  last_run_at          timestamptz,
  last_status          text check (last_status is null or last_status in ('success', 'failed', 'running')),
  enabled              boolean not null default true,
  -- Failure bookkeeping: consecutive ownership/permanent failures disable
  -- the schedule (retry limit); transient errors do not count.
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  last_error           text check (last_error is null or char_length(last_error) <= 300),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- Duplicate prevention: one ACTIVE schedule per (domain, frequency, time, tz).
-- Paused rows leave the index, so re-enabling a conflicting schedule fails
-- loudly with 23505 instead of silently double-running.
create unique index if not exists scan_schedules_active_config_uidx
  on public.scan_schedules (domain_id, frequency, scheduled_time, timezone)
  where enabled;

-- Due-scan lookup (scheduler) + per-user listing (UI).
create index if not exists scan_schedules_due_idx
  on public.scan_schedules (next_run_at)
  where enabled;
create index if not exists scan_schedules_user_idx
  on public.scan_schedules (user_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 3) scheduled_scan_runs — execution history. Findings are NEVER duplicated
--    here: scan_id references the existing website_scans row (null on
--    failure), so reports open through the existing Website Security viewer.
-- -----------------------------------------------------------------------------
create table if not exists public.scheduled_scan_runs (
  id            uuid primary key default gen_random_uuid(),
  schedule_id   uuid not null references public.scan_schedules (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  domain        text not null,
  trigger_type  text not null check (trigger_type in ('scheduled', 'manual')),
  status        text not null check (status in ('running', 'success', 'failed')),
  scan_id       uuid references public.website_scans (id) on delete set null,
  -- Sanitized, user-safe summary (error code + short message; no internals).
  error_summary text check (error_summary is null or char_length(error_summary) <= 300),
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  duration_ms   integer check (duration_ms is null or duration_ms >= 0)
);

create index if not exists scheduled_scan_runs_schedule_idx
  on public.scheduled_scan_runs (schedule_id, started_at desc);
create index if not exists scheduled_scan_runs_user_idx
  on public.scheduled_scan_runs (user_id, started_at desc);

-- -----------------------------------------------------------------------------
-- 4) Next-run computation (UTC, DST-correct via IANA timezone database).
--    p_anchor = schedule creation instant (stabilises weekly weekday and
--    monthly day-of-month); p_after = reference instant (creation, or the
--    moment an execution finished — so missed windows do not stampede).
--    Local times that do not exist (spring-forward gap) follow PostgreSQL's
--    timezone resolution; ambiguous times resolve to one valid instant.
-- -----------------------------------------------------------------------------
create or replace function public.scan_schedule_next_run(
  p_frequency text,
  p_time time,
  p_tz text,
  p_anchor timestamptz,
  p_after timestamptz
) returns timestamptz
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_local       timestamp;  -- wall clock of p_after in p_tz
  v_anchor      timestamp;  -- wall clock of p_anchor in p_tz
  v_candidate   timestamp;
  v_dom         integer;
  v_year        integer;
  v_month       integer;
  v_last_day    integer;
  v_day_of_month integer;
  i             integer;
begin
  -- Raises "time zone not recognized" for invalid zones (caller validates).
  v_local  := p_after  at time zone p_tz;
  v_anchor := p_anchor at time zone p_tz;

  if p_frequency = 'daily' then
    v_candidate := v_local::date + p_time;
    if v_candidate <= v_local then
      v_candidate := v_candidate + interval '1 day';
    end if;

  elsif p_frequency = 'weekly' then
    -- Next occurrence of the ANCHOR's weekday at p_time.
    v_candidate := v_local::date
      + ((extract(dow from v_anchor::date)::int - extract(dow from v_local::date)::int + 7) % 7)
      + p_time;
    if v_candidate <= v_local then
      v_candidate := v_candidate + interval '7 days';
    end if;

  elsif p_frequency = 'monthly' then
    -- Same day-of-month as the anchor, clamped to each month's length
    -- (Jan 31 → Feb 28/29 → Mar 31: anchor day never drifts).
    v_dom  := extract(day from v_anchor)::int;
    v_year  := extract(year from v_local)::int;
    v_month := extract(month from v_local)::int;
    for i in 0..13 loop
      v_last_day := extract(day from (make_date(v_year, v_month, 1) + interval '1 month - 1 day'))::int;
      v_day_of_month := least(v_dom, v_last_day);
      v_candidate := make_date(v_year, v_month, v_day_of_month) + p_time;
      exit when v_candidate > v_local;
      v_month := v_month + 1;
      if v_month > 12 then
        v_month := 1;
        v_year := v_year + 1;
      end if;
    end loop;
  else
    raise exception 'unsupported frequency: %', p_frequency;
  end if;

  return v_candidate at time zone p_tz;  -- local wall clock → UTC instant
end;
$$;

revoke execute on function public.scan_schedule_next_run(text, time, text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.scan_schedule_next_run(text, time, text, timestamptz, timestamptz)
  to service_role;

-- -----------------------------------------------------------------------------
-- 5) BEFORE trigger — authorization + validation + authoritative next_run.
--    * Client writes (authenticated JWT present): the domain MUST belong to
--      auth.uid() (IDOR guard) and MUST carry a persisted verification nonce;
--      execution-managed columns are immutable to clients; next_run_at is
--      always recomputed server-side (client-supplied values are ignored).
--    * Service-role writes (scheduler): validation of timezone only — the
--      scheduler manages execution columns and next_run_at itself.
-- -----------------------------------------------------------------------------
create or replace function public.scan_schedules_before_write()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_owner  uuid;
  v_nonce  text;
  v_check  timestamptz;
begin
  -- Timezone sanity (raises for unknown zones → 22023 style errors).
  begin
    v_check := now() at time zone NEW.timezone;
  exception when others then
    raise exception 'invalid time zone: %', NEW.timezone;
  end;

  if v_uid is not null then
    -- The domain must exist AND belong to the caller.
    select user_id, verification_nonce
      into v_owner, v_nonce
      from public.website_domains
     where id = NEW.domain_id;
    if v_owner is distinct from v_uid then
      raise exception 'domain not found or not owned by the current user'
        using errcode = '42501';
    end if;
    if v_nonce is null or btrim(v_nonce) = '' then
      raise exception 'domain ownership verification is required before scheduling'
        using errcode = '42501';
    end if;

    if TG_OP = 'UPDATE' then
      if NEW.user_id is distinct from OLD.user_id
        or NEW.created_at is distinct from OLD.created_at
        or NEW.last_run_at is distinct from OLD.last_run_at
        or NEW.last_status is distinct from OLD.last_status
        or NEW.consecutive_failures is distinct from OLD.consecutive_failures
        or NEW.last_error is distinct from OLD.last_error then
        raise exception 'execution fields are managed by the scheduler'
          using errcode = '42501';
      end if;
    end if;

    -- Server-authoritative next run (creation, config edits, pause/resume).
    if NEW.enabled then
      NEW.next_run_at := public.scan_schedule_next_run(
        NEW.frequency, NEW.scheduled_time, NEW.timezone,
        coalesce(NEW.created_at, now()), now()
      );
    else
      NEW.next_run_at := null;
    end if;
  else
    -- Service role: scheduler owns execution fields; re-enable after a pause
    -- still needs a fresh next_run_at (enabled false → true without config
    -- change would otherwise keep a stale instant).
    if TG_OP = 'UPDATE'
       and NEW.enabled
       and (OLD.next_run_at is null or NEW.next_run_at is null) then
      NEW.next_run_at := public.scan_schedule_next_run(
        NEW.frequency, NEW.scheduled_time, NEW.timezone,
        coalesce(NEW.created_at, now()), now()
      );
    end if;
  end if;

  NEW.updated_at := now();
  return NEW;
end;
$$;

drop trigger if exists scan_schedules_before_write on public.scan_schedules;
create trigger scan_schedules_before_write
  before insert or update on public.scan_schedules
  for each row execute function public.scan_schedules_before_write();

-- -----------------------------------------------------------------------------
-- 6) Atomic claim — safe under concurrent schedulers.
--    Claims up to p_limit due schedules, marking them 'running'. SKIP LOCKED
--    guarantees a row is claimed by exactly one caller. A 'running' row whose
--    claim is older than 10 minutes is treated as crashed and reclaimed.
-- -----------------------------------------------------------------------------
create or replace function public.claim_due_scan_schedules(p_limit integer default 5)
returns setof public.scan_schedules
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  update public.scan_schedules s
     set last_status = 'running',
         last_run_at = now(),
         updated_at  = now()
   where s.id in (
     select d.id
       from public.scan_schedules d
      where d.enabled
        and d.next_run_at is not null
        and d.next_run_at <= now()
        and (
          d.last_status is null
          or d.last_status in ('success', 'failed')
          or (d.last_status = 'running'
              and d.last_run_at is not null
              and d.last_run_at < now() - interval '10 minutes')
        )
      order by d.next_run_at
      for update skip locked
      limit greatest(1, least(coalesce(p_limit, 5), 20))
   )
  returning s.*;
end;
$$;

revoke execute on function public.claim_due_scan_schedules(integer)
  from public, anon, authenticated;
grant execute on function public.claim_due_scan_schedules(integer)
  to service_role;

-- -----------------------------------------------------------------------------
-- 7) RLS — users may only ever see/modify their own schedules and runs.
--    Run rows are read-only for clients (history is written by the
--    scheduler / Run Now edge function with the service role).
-- -----------------------------------------------------------------------------
alter table public.scan_schedules enable row level security;
alter table public.scheduled_scan_runs enable row level security;

drop policy if exists scan_schedules_owner_all on public.scan_schedules;
create policy scan_schedules_owner_all
  on public.scan_schedules
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists scheduled_scan_runs_owner_select on public.scheduled_scan_runs;
create policy scheduled_scan_runs_owner_select
  on public.scheduled_scan_runs
  for select
  using (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 8) API-role grants (RLS alone leaves roles without table privileges).
--    authenticated: full CRUD on schedules (RLS scopes to owner), SELECT on
--    runs only (execution history is written server-side). No anon grants —
--    nothing in the app reads schedules before a session exists.
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete on public.scan_schedules to authenticated;
grant select, insert, update, delete on public.scan_schedules to service_role;

grant select on public.scheduled_scan_runs to authenticated;
grant select, insert, update, delete on public.scheduled_scan_runs to service_role;

-- -----------------------------------------------------------------------------
-- 9) Scheduler infrastructure (pg_cron + pg_net).
--    The cron job itself is registered AFTER the scheduler API key exists
--    (it needs a service-role bearer token from Vault) — see the follow-up
--    setup executed with this migration's deployment. If the extensions are
--    unavailable on this project, the NOTICE below documents the exact
--    manual setup instead of pretending execution is live.
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      create extension if not exists pg_cron with schema cron;
    exception when others then
      raise notice 'LeakLens scheduler setup: pg_cron could not be enabled (%) — enable Cron under Integrations in the dashboard or run "create extension pg_cron with schema cron;", then register the minute job (see supabase/README.md, Scheduled Scans).', sqlerrm;
    end;
  end if;
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    begin
      create extension if not exists pg_net;
    exception when others then
      raise notice 'LeakLens scheduler setup: pg_net could not be enabled (%) — run "create extension pg_net;" in the SQL editor (see supabase/README.md, Scheduled Scans).', sqlerrm;
    end;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    raise notice 'LeakLens scheduler: pg_cron + pg_net are available — register the minute cron job after storing the scheduler key in Vault (deployment follow-up).';
  end if;
end;
$$;

commit;
