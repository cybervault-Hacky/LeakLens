-- Website Security module: dedicated tables, fully separate from the Secret
-- Scanner's scans/scan_findings. Own RLS policies + explicit API-role grants
-- (grants are required: RLS alone leaves API roles without table privileges).

create table if not exists public.website_scans (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  url          text not null,
  domain       text not null,
  status       text not null default 'completed'
               check (status in ('completed', 'failed')),
  checks_total integer not null default 0,
  passed       integer not null default 0,
  warnings     integer not null default 0,
  failed       integer not null default 0,
  created_at   timestamptz not null default now()
);

create table if not exists public.website_findings (
  id               uuid primary key default gen_random_uuid(),
  website_scan_id  uuid not null
                   references public.website_scans (id) on delete cascade,
  check_id         text not null,
  title            text not null,
  status           text not null check (status in ('pass', 'fail', 'warn', 'info')),
  severity         text check (severity in ('critical', 'high', 'medium', 'low')),
  detail           text,
  remediation      text,
  created_at       timestamptz not null default now()
);

create index if not exists website_scans_user_created_idx
  on public.website_scans (user_id, created_at desc);
create index if not exists website_findings_scan_idx
  on public.website_findings (website_scan_id);

alter table public.website_scans enable row level security;
alter table public.website_findings enable row level security;

-- Owners read/write only their own website scans.
create policy "website_scans_owner_all"
  on public.website_scans
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Check rows are scoped through their parent scan.
create policy "website_findings_owner_all"
  on public.website_findings
  for all
  using (
    exists (
      select 1 from public.website_scans s
      where s.id = website_findings.website_scan_id
        and s.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.website_scans s
      where s.id = website_findings.website_scan_id
        and s.user_id = auth.uid()
    )
  );

-- API-role grants (same shape as the secret-scan tables).
grant usage on schema public to anon, authenticated, service_role;

grant select on public.website_scans to anon;
grant select, insert, update, delete on public.website_scans to authenticated;
grant select, insert, update, delete on public.website_scans to service_role;

grant select on public.website_findings to anon;
grant select, insert, update, delete on public.website_findings to authenticated;
grant select, insert, update, delete on public.website_findings to service_role;
