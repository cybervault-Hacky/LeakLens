-- =============================================================================
-- LeakLens — initial schema
-- =============================================================================
-- Privacy contract: this schema stores ONLY safe metadata. It never stores raw
-- source code or unmasked secret values. Finding values are stored masked
-- (e.g. "AKIA****…****3F2"). The application is responsible for masking before
-- any insert; the table enforces that masked_value is always present.

-- -----------------------------------------------------------------------------
-- scans: one row per scan run by a user
-- -----------------------------------------------------------------------------
create table if not exists public.scans (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users (id) on delete cascade,
  name           text not null,
  status         text not null default 'completed'
                   check (status in ('completed', 'failed', 'running')),
  files_scanned  integer not null default 0 check (files_scanned >= 0),
  findings_count integer not null default 0 check (findings_count >= 0),
  severity       text check (severity in ('low', 'medium', 'high', 'critical')),
  created_at     timestamptz not null default now()
);

create index if not exists scans_user_id_idx on public.scans (user_id);
create index if not exists scans_created_at_idx on public.scans (created_at desc);

-- -----------------------------------------------------------------------------
-- scan_findings: individual potential secrets flagged during a scan.
-- NOTE: masked_value is required and MUST be masked; raw values are forbidden.
-- -----------------------------------------------------------------------------
create table if not exists public.scan_findings (
  id            uuid primary key default gen_random_uuid(),
  scan_id       uuid not null references public.scans (id) on delete cascade,
  type          text not null,
  masked_value  text not null,
  file_name     text,
  line_number   integer check (line_number is null or line_number > 0),
  severity      text not null default 'medium'
                   check (severity in ('low', 'medium', 'high', 'critical')),
  created_at    timestamptz not null default now()
);

create index if not exists scan_findings_scan_id_idx on public.scan_findings (scan_id);

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.scans enable row level security;
alter table public.scan_findings enable row level security;

-- Scans: a user can only see and modify their own rows.
drop policy if exists "Scans are owned by the creating user" on public.scans;
create policy "Scans are owned by the creating user"
  on public.scans
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Findings: a user can access findings for scans they own.
drop policy if exists "Findings belong to the owner of the scan" on public.scan_findings;
create policy "Findings belong to the owner of the scan"
  on public.scan_findings
  for all
  using (
    exists (
      select 1 from public.scans s
      where s.id = scan_findings.scan_id
        and s.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.scans s
      where s.id = scan_findings.scan_id
        and s.user_id = auth.uid()
    )
  );
