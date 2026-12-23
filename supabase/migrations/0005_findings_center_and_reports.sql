-- =============================================================================
-- LeakLens — 0005: Findings Center status tracking + report history
-- =============================================================================
-- Design constraints (from the product spec):
--   * Original scan findings are NEVER modified or deleted. Resolution is an
--     explicit, user-owned overlay keyed to the original finding; the scan
--     rows (scan_findings / website_findings) keep their evidence forever.
--   * Nothing is auto-resolved: only a user action writes status='resolved'.
--   * Report metadata is user-owned; PDF files themselves are generated
--     client-side and downloaded directly (no public storage involved).
--   * Tables are separate from both scanners' tables — the scanning engines
--     and their persistence architecture are untouched.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- finding_states: one overlay row per (user, source, finding key).
--   source  — 'secret' (scan_findings) or 'website' (website_findings)
--   finding_key — stable client-side grouping key of the original finding
--                 (e.g. 'website:example.com:csp' or 'secret:AWS Access Key ID|…|file')
--   status  — 'open' (default) | 'resolved' (explicit user action only)
--   notes   — free-text remediation note added by the user
--   history — JSON timeline of status events: [{at, action, note?}, …]
-- -----------------------------------------------------------------------------
create table if not exists public.finding_states (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  source       text not null check (source in ('secret', 'website')),
  finding_key  text not null,
  status       text not null default 'open'
                 check (status in ('open', 'resolved')),
  notes        text,
  history      jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (user_id, source, finding_key)
);

create index if not exists finding_states_user_idx
  on public.finding_states (user_id, status);

-- -----------------------------------------------------------------------------
-- report_history: metadata for generated PDF reports (the PDFs are built in
-- the browser from real scan rows and downloaded directly; we store only the
-- metadata needed to list and regenerate them).
--   scan_kind/scan_id are intentionally polymorphic (secret scan id or
--   website scan id) so no cross-table foreign key is created; overview
--   reports have scan_kind/scan_id null.
-- -----------------------------------------------------------------------------
create table if not exists public.report_history (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  report_id    text not null,          -- e.g. LL-20261222-4F2A — shown in the PDF
  title        text not null,          -- display name in the history list
  report_type  text not null check (report_type in ('secret', 'website', 'overview')),
  scan_kind    text check (scan_kind in ('secret', 'website')),
  scan_id      uuid,
  generated_at timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

create index if not exists report_history_user_idx
  on public.report_history (user_id, generated_at desc);

-- -----------------------------------------------------------------------------
-- Row Level Security — owners only, read/write.
-- -----------------------------------------------------------------------------
alter table public.finding_states enable row level security;
alter table public.report_history enable row level security;

drop policy if exists finding_states_owner_all on public.finding_states;
create policy finding_states_owner_all
  on public.finding_states
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists report_history_owner_all on public.report_history;
create policy report_history_owner_all
  on public.report_history
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- Table-level grants for API roles (RLS alone leaves them without privileges).
-- anon gets SELECT only; RLS returns zero rows for unauthenticated callers.
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

grant select on public.finding_states to anon;
grant select, insert, update, delete
  on public.finding_states
  to authenticated, service_role;

grant select on public.report_history to anon;
grant select, insert, update, delete
  on public.report_history
  to authenticated, service_role;

commit;
