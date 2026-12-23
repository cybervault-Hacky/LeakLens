-- =============================================================================
-- LeakLens — 0007: Notification preferences, shared notification events,
--                   and per-channel delivery logs
--
-- Design notes
--   * ONE notification_events row per logical event drives BOTH channels:
--     in-app (the bell / notification centre reads these rows directly) and
--     email (attempts recorded in notification_delivery_logs with
--     channel='email'). No duplicate records are created per channel.
--   * dedupe_key is unique PER USER (user_id, dedupe_key) — this is the
--     idempotency backbone: a retried execution, a repeated unchanged
--     finding, or a double-fired webhook can never produce a second event.
--   * Users can SELECT their events/logs and UPDATE only events.read_at
--     (column-level grant) — delivery statuses are engine-owned and cannot
--     be forged from the browser. Events/logs have NO insert/delete grant
--     for authenticated; only the service role (edge functions) writes them.
--   * No provider credentials ever live in these tables — only edge-function
--     secrets (RESEND_API_KEY etc.).
--   * payload carries masked/aggregated display data only (counts, titles,
--     masked values, signatures) — never raw secrets, tokens, or stacks.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1) notification_preferences — one row per user (defaults on first upsert)
-- ---------------------------------------------------------------------------
create table if not exists public.notification_preferences (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null unique
                           references auth.users (id) on delete cascade,
  email_enabled          boolean not null default true,
  critical_alerts        boolean not null default true,
  high_alerts            boolean not null default false,
  secret_alerts          boolean not null default true,
  website_scan_completion boolean not null default true,
  scheduled_scan_failure boolean not null default true,
  scheduled_scan_success boolean not null default false,
  posture_alerts         boolean not null default true,
  weekly_summary         boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

alter table public.notification_preferences enable row level security;

drop policy if exists notification_preferences_owner_all
  on public.notification_preferences;
create policy "notification_preferences_owner_all"
  on public.notification_preferences
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select, insert, update, delete
  on public.notification_preferences
  to authenticated;
grant all on public.notification_preferences to service_role;

-- ---------------------------------------------------------------------------
-- 2) notification_events — shared event for in-app + email channels
-- ---------------------------------------------------------------------------
create table if not exists public.notification_events (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null
                     references auth.users (id) on delete cascade,
  event_type       text not null check (event_type in (
                     'critical_finding',
                     'high_finding',
                     'secret_leak',
                     'website_scan_completed',
                     'scheduled_scan_failed',
                     'scheduled_scan_completed',
                     'posture_change',
                     'weekly_summary'
                   )),
  -- Safe display fields (single line, already sanitized by the engine)
  title            text not null,
  summary          text not null,
  severity         text check (severity in ('critical', 'high', 'medium', 'low', 'info')),
  -- Polymorphic references (website vs secret scan live in different
  -- tables, so no cross-table FK — mirrors report_history.scan_kind/scan_id)
  related_kind     text check (related_kind in ('website', 'secret', 'scheduled')),
  related_scan_id  uuid,
  related_finding_id uuid,
  -- Idempotency: unique per user (retry/duplicate suppression)
  dedupe_key       text not null,
  -- Aggregated/masked display + template data (no secrets, no stacks)
  payload          jsonb not null default '{}'::jsonb,
  -- Overall (in-app) delivery: pending → accepted once the event row exists
  delivery_status  text not null default 'pending'
                     check (delivery_status in ('pending', 'accepted', 'failed', 'skipped')),
  -- Email channel outcome (null until an email attempt is evaluated)
  email_status     text check (email_status in (
                     'pending', 'queued', 'accepted', 'failed', 'skipped',
                     'provider_not_configured', 'rate_limited'
                   )),
  read_at          timestamptz,
  created_at       timestamptz not null default now(),
  delivered_at     timestamptz,
  unique (user_id, dedupe_key)
);

create index if not exists notification_events_user_created_idx
  on public.notification_events (user_id, created_at desc);
create index if not exists notification_events_user_unread_idx
  on public.notification_events (user_id)
  where read_at is null;
create index if not exists notification_events_user_type_idx
  on public.notification_events (user_id, event_type, created_at desc);

alter table public.notification_events enable row level security;

drop policy if exists notification_events_owner_select
  on public.notification_events;
create policy "notification_events_owner_select"
  on public.notification_events
  for select
  using (auth.uid() = user_id);

-- Users may ONLY mark events read: RLS gates rows, the column-level grant
-- below gates columns (delivery_status / email_status stay engine-owned).
drop policy if exists notification_events_owner_read_update
  on public.notification_events;
create policy "notification_events_owner_read_update"
  on public.notification_events
  for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select on public.notification_events to authenticated;
grant update (read_at) on public.notification_events to authenticated;
-- no insert / delete for authenticated — events are engine-authored only
grant all on public.notification_events to service_role;

-- ---------------------------------------------------------------------------
-- 3) notification_delivery_logs — one row per delivery attempt per channel
-- ---------------------------------------------------------------------------
create table if not exists public.notification_delivery_logs (
  id                  uuid primary key default gen_random_uuid(),
  event_id            uuid not null
                        references public.notification_events (id) on delete cascade,
  user_id             uuid not null
                        references auth.users (id) on delete cascade,
  channel             text not null default 'email'
                        check (channel in ('email', 'inapp')),
  provider            text not null default 'resend',
  provider_message_id text,
  delivery_status     text not null
                        check (delivery_status in ('queued', 'accepted', 'failed', 'bounced', 'skipped')),
  attempt_count       integer not null default 1,
  -- Sanitized provider/error text only (no stacks, no credentials)
  last_error          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists notification_delivery_logs_event_idx
  on public.notification_delivery_logs (event_id);
create index if not exists notification_delivery_logs_user_idx
  on public.notification_delivery_logs (user_id, created_at desc);
create index if not exists notification_delivery_logs_status_idx
  on public.notification_delivery_logs (channel, delivery_status, updated_at);

alter table public.notification_delivery_logs enable row level security;

drop policy if exists notification_delivery_logs_owner_select
  on public.notification_delivery_logs;
create policy "notification_delivery_logs_owner_select"
  on public.notification_delivery_logs
  for select
  using (auth.uid() = user_id);

grant select on public.notification_delivery_logs to authenticated;
-- no insert / delete for authenticated — engine-authored only
grant all on public.notification_delivery_logs to service_role;

-- ---------------------------------------------------------------------------
-- 4) updated_at maintenance
-- ---------------------------------------------------------------------------
create or replace function public.set_notification_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists notification_preferences_updated_at
  on public.notification_preferences;
create trigger notification_preferences_updated_at
  before update on public.notification_preferences
  for each row execute function public.set_notification_updated_at();

drop trigger if exists notification_delivery_logs_updated_at
  on public.notification_delivery_logs;
create trigger notification_delivery_logs_updated_at
  before update on public.notification_delivery_logs
  for each row execute function public.set_notification_updated_at();

commit;

-- ---------------------------------------------------------------------------
-- 5) Recipient lookup for the notification engine (service_role only)
-- ---------------------------------------------------------------------------
-- Recipient lookup for the notification engine: reads auth.users behind a
-- SECURITY DEFINER function granted to service_role ONLY — no API role can
-- call it, so account emails are never exposed through PostgREST.
create or replace function public.notification_recipient_for_user(p_user_id uuid)
returns table (email text, verified boolean)
language sql
security definer
set search_path = public
as $$
  select u.email::text as email,
         (u.email_confirmed_at is not null
          or coalesce((u.raw_user_meta_data ->> 'email_verified')::boolean, false)) as verified
  from auth.users u
  where u.id = p_user_id
$$;

revoke execute on function public.notification_recipient_for_user(uuid) from public;
revoke execute on function public.notification_recipient_for_user(uuid) from anon;
revoke execute on function public.notification_recipient_for_user(uuid) from authenticated;
grant execute on function public.notification_recipient_for_user(uuid) to service_role;
