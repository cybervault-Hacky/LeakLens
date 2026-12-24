-- 0009 — Task 16: family groups/invitations, footprint history, AI usage.
-- All tables are owner-scoped via RLS. Family membership grants NO access
-- to other members' scans, findings, reports, or settings: every existing
-- user-owned table keeps its auth.uid() = user_id policy unchanged.

create table if not exists public.family_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 60),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.family_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.family_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text,
  role text not null check (role in ('owner', 'admin', 'member')),
  joined_at timestamptz not null default now(),
  unique (group_id, user_id)
);

create table if not exists public.family_invitations (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.family_groups(id) on delete cascade,
  invited_by uuid not null references auth.users(id) on delete cascade default auth.uid(),
  invitee_email text not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  code_hash text not null, -- SHA-256 of the invitation code; plaintext is never stored
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'revoked')),
  created_at timestamptz not null default now()
);

create table if not exists public.footprint_checks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null,
  host text not null,
  signal_count integer not null default 0 check (signal_count >= 0),
  exposure_level text not null check (exposure_level in ('low', 'medium', 'high')),
  signals jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  feature text not null,
  model text not null default 'rule-based',
  ok boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.family_groups enable row level security;
alter table public.family_members enable row level security;
alter table public.family_invitations enable row level security;
alter table public.footprint_checks enable row level security;
alter table public.ai_usage enable row level security;

-- family_groups: creator can manage; members can view.
drop policy if exists "family_groups_select" on public.family_groups;
create policy "family_groups_select" on public.family_groups
  for select using (
    created_by = auth.uid()
    or exists (select 1 from public.family_members m where m.group_id = family_groups.id and m.user_id = auth.uid())
  );
drop policy if exists "family_groups_insert" on public.family_groups;
create policy "family_groups_insert" on public.family_groups
  for insert with check (created_by = auth.uid());
drop policy if exists "family_groups_update" on public.family_groups;
create policy "family_groups_update" on public.family_groups
  for update using (created_by = auth.uid()) with check (created_by = auth.uid());
drop policy if exists "family_groups_delete" on public.family_groups;
create policy "family_groups_delete" on public.family_groups
  for delete using (created_by = auth.uid());

-- family_members: members of the group can view the roster; owners/admins
-- manage membership. The owner inserts their own membership on creation.
drop policy if exists "family_members_select" on public.family_members;
create policy "family_members_select" on public.family_members
  for select using (
    user_id = auth.uid()
    or exists (select 1 from public.family_members m where m.group_id = family_members.group_id and m.user_id = auth.uid())
  );
drop policy if exists "family_members_insert" on public.family_members;
create policy "family_members_insert" on public.family_members
  for insert with check (
    user_id = auth.uid() -- joining yourself (accept) or your own owner row
    or exists (select 1 from public.family_members m where m.group_id = family_members.group_id and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  );
drop policy if exists "family_members_delete" on public.family_members;
create policy "family_members_delete" on public.family_members
  for delete using (
    exists (select 1 from public.family_members m where m.group_id = family_members.group_id and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
    or user_id = auth.uid() -- leaving the group
  );

-- family_invitations: invitee (by email match) can view/respond; group
-- owners/admins can create and revoke.
drop policy if exists "family_invitations_select" on public.family_invitations;
create policy "family_invitations_select" on public.family_invitations
  for select using (
    invitee_email = lower(coalesce((select email from auth.users where id = auth.uid()), ''))
    or invited_by = auth.uid()
    or exists (select 1 from public.family_members m where m.group_id = family_invitations.group_id and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  );
drop policy if exists "family_invitations_insert" on public.family_invitations;
create policy "family_invitations_insert" on public.family_invitations
  for insert with check (
    invited_by = auth.uid()
    and exists (select 1 from public.family_members m where m.group_id = family_invitations.group_id and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  );
drop policy if exists "family_invitations_update" on public.family_invitations;
create policy "family_invitations_update" on public.family_invitations
  for update using (
    invitee_email = lower(coalesce((select email from auth.users where id = auth.uid()), ''))
    or invited_by = auth.uid()
    or exists (select 1 from public.family_members m where m.group_id = family_invitations.group_id and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  )
  with check (
    invitee_email = lower(coalesce((select email from auth.users where id = auth.uid()), ''))
    or invited_by = auth.uid()
    or exists (select 1 from public.family_members m where m.group_id = family_invitations.group_id and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  );

-- footprint_checks / ai_usage: strictly owner-only.
drop policy if exists "footprint_checks_all" on public.footprint_checks;
create policy "footprint_checks_all" on public.footprint_checks
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "ai_usage_all" on public.ai_usage;
create policy "ai_usage_all" on public.ai_usage
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select, insert, update, delete on public.family_groups, public.family_members, public.family_invitations, public.footprint_checks, public.ai_usage to authenticated;
grant usage on schema public to authenticated;

-- Guard: assert RLS is enabled on every Task 16 table.
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public'
    and tablename in ('family_groups', 'family_members', 'family_invitations', 'footprint_checks', 'ai_usage')
  loop
    if not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'public' and c.relname = r.tablename and c.relrowsecurity) then
      raise exception 'RLS not enabled on %', r.tablename;
    end if;
  end loop;
end $$;
