-- Migration: website_domains_and_reports
-- 1) website_domains — the ownership ledger. A scan may only run for a
--    domain whose TXT nonce has been verified for THIS user; the server
--    checks this table (and re-checks DNS) on every scan. Also holds the
--    verified-at timestamp used to re-prompt for re-verification after
--    30 days.
-- 2) Report enrichment on website_scans (score, category_scores,
--    duration_ms, mode) and website_findings (category, kind, evidence,
--    why_it_matters, doc_url, affected) so full posture reports — not
--    just pass/fail rows — persist per scan.
-- Secrets tables are untouched.

begin;

alter table public.website_scans
  add column if not exists score integer,
  add column if not exists category_scores jsonb,
  add column if not exists duration_ms integer,
  add column if not exists mode text not null default 'server';

alter table public.website_findings
  add column if not exists category text,
  add column if not exists kind text,
  add column if not exists evidence text,
  add column if not exists why_it_matters text,
  add column if not exists doc_url text,
  add column if not exists affected text;

create table if not exists public.website_domains (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  domain text not null,
  verified_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, domain)
);

create index if not exists website_domains_user_idx
  on public.website_domains (user_id);
create index if not exists website_scans_user_created_idx
  on public.website_scans (user_id, created_at desc);

alter table public.website_domains enable row level security;

drop policy if exists website_domains_owner_all on public.website_domains;
create policy website_domains_owner_all
  on public.website_domains
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.website_domains from public, anon;
grant select on public.website_domains to anon;
grant select, insert, update, delete on public.website_domains to authenticated, service_role;

commit;
