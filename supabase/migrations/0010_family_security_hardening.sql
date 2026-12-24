-- 0010 — Task 17 security remediation (additive only; 0009 is untouched).
--
-- Fixes audit findings F-01, F-02, F-04 and F-06:
--  * Membership rows are no longer insertable via PostgREST at all. Groups
--    and memberships are created exclusively by SECURITY DEFINER RPCs that
--    verify identity, invitation ownership, code hash and expiry server-side.
--  * Invitation RLS uses the JWT email claim (auth.jwt() ->> 'email')
--    instead of querying auth.users, which authenticated users cannot read.
--  * Invitations expire (7 days by default) and only one pending invitation
--    may exist per (group, email).
--  * A shared, database-backed rate limiter backs the edge functions.
-- All existing data is preserved; no rows are deleted or rewritten.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- F-06: invitation expiry + duplicate prevention
-- ---------------------------------------------------------------------------
alter table public.family_invitations
  add column if not exists expires_at timestamptz not null default (now() + interval '7 days');

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'family_invitations_expires_after_created'
      and conrelid = 'public.family_invitations'::regclass
  ) then
    alter table public.family_invitations
      add constraint family_invitations_expires_after_created
      check (expires_at > created_at);
  end if;
end $$;

create unique index if not exists family_invitations_one_pending_per_group_email
  on public.family_invitations (group_id, invitee_email)
  where status = 'pending';

-- ---------------------------------------------------------------------------
-- F-01: remove the unconstrained family_members INSERT policy. From here on,
-- membership rows are created only by the SECURITY DEFINER RPCs below.
-- ---------------------------------------------------------------------------
drop policy if exists "family_members_insert" on public.family_members;

-- ---------------------------------------------------------------------------
-- F-02: invitation select/update policies via the JWT email claim, with
-- status-transition restrictions. Acceptance ('accepted') is impossible
-- through PostgREST; it requires accept_family_invitation() below.
-- ---------------------------------------------------------------------------
drop policy if exists "family_invitations_select" on public.family_invitations;
create policy "family_invitations_select" on public.family_invitations
  for select using (
    invitee_email = lower(coalesce(auth.jwt() ->> 'email', ''))
    or invited_by = auth.uid()
    or exists (select 1 from public.family_members m
               where m.group_id = family_invitations.group_id
                 and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  );

drop policy if exists "family_invitations_update" on public.family_invitations;
create policy "family_invitations_update" on public.family_invitations
  for update using (
    invitee_email = lower(coalesce(auth.jwt() ->> 'email', ''))
    or invited_by = auth.uid()
    or exists (select 1 from public.family_members m
               where m.group_id = family_invitations.group_id
                 and m.user_id = auth.uid() and m.role in ('owner', 'admin'))
  )
  with check (
    (invitee_email = lower(coalesce(auth.jwt() ->> 'email', '')) and status = 'rejected')
    or ((invited_by = auth.uid()
         or exists (select 1 from public.family_members m
                    where m.group_id = family_invitations.group_id
                      and m.user_id = auth.uid() and m.role in ('owner', 'admin')))
        and status = 'revoked')
  );

-- ---------------------------------------------------------------------------
-- RPC: create a family group and its initial owner membership atomically.
-- Only the caller (the group creator) can ever become owner, and only
-- through this function.
-- ---------------------------------------------------------------------------
create or replace function public.create_family_group(p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_group public.family_groups%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated',
      'error', 'Sign in to create a family group.');
  end if;
  if p_name is null or char_length(trim(p_name)) < 1 or char_length(trim(p_name)) > 60 then
    return jsonb_build_object('ok', false, 'code', 'invalid_name',
      'error', 'Enter a group name of 1 to 60 characters.');
  end if;

  insert into public.family_groups (name, created_by)
  values (trim(p_name), v_uid)
  returning * into v_group;

  insert into public.family_members (group_id, user_id, email, role)
  values (v_group.id, v_uid, nullif(v_email, ''), 'owner');

  return jsonb_build_object(
    'ok', true, 'id', v_group.id, 'name', v_group.name,
    'created_by', v_group.created_by, 'created_at', v_group.created_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC: accept an invitation. This is the ONLY way to join a family group.
-- Verifies, server-side: authentication, JWT email == invitee email,
-- pending status, non-expiry, and the SHA-256 of the submitted code.
-- The role and group come from the invitation row, never from the client.
-- ---------------------------------------------------------------------------
create or replace function public.accept_family_invitation(p_invitation_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_inv public.family_invitations%rowtype;
  v_hash text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated',
      'error', 'Sign in to accept an invitation.');
  end if;
  if v_email = '' then
    return jsonb_build_object('ok', false, 'code', 'no_email',
      'error', 'Your account has no email address on file.');
  end if;
  if p_code is null or char_length(trim(p_code)) = 0 then
    return jsonb_build_object('ok', false, 'code', 'missing_code',
      'error', 'Enter the invitation code the organiser shared.');
  end if;

  select * into v_inv from public.family_invitations where id = p_invitation_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found',
      'error', 'Invitation not found.');
  end if;
  if v_inv.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'not_pending',
      'error', 'This invitation is no longer pending.');
  end if;
  if v_inv.expires_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'expired',
      'error', 'This invitation has expired. Ask the organiser to send a new one.');
  end if;
  if lower(v_inv.invitee_email) <> v_email then
    return jsonb_build_object('ok', false, 'code', 'email_mismatch',
      'error', 'This invitation was sent to a different email address. Sign in with that account.');
  end if;

  v_hash := encode(digest(lower(trim(p_code)), 'sha256'), 'hex');
  if v_hash <> v_inv.code_hash then
    return jsonb_build_object('ok', false, 'code', 'bad_code',
      'error', 'That invitation code does not match. Ask the organiser to resend it.');
  end if;

  if exists (select 1 from public.family_members
             where group_id = v_inv.group_id and user_id = v_uid) then
    return jsonb_build_object('ok', false, 'code', 'already_member',
      'error', 'You are already a member of this family group.');
  end if;

  insert into public.family_members (group_id, user_id, email, role)
  values (v_inv.group_id, v_uid, v_email, v_inv.role);

  update public.family_invitations set status = 'accepted' where id = p_invitation_id;

  return jsonb_build_object('ok', true, 'group_id', v_inv.group_id, 'role', v_inv.role);
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'already_member',
      'error', 'You are already a member of this family group.');
end;
$$;

-- ---------------------------------------------------------------------------
-- F-04: shared, persistent rate limiter for edge functions. No direct
-- client access to the backing table (RLS on, no policies); only this
-- SECURITY DEFINER function reads/writes it.
-- ---------------------------------------------------------------------------
create table if not exists public.rate_limit_events (
  id bigint generated always as identity primary key,
  bucket_key text not null,
  created_at timestamptz not null default now()
);

create index if not exists rate_limit_events_bucket_created_idx
  on public.rate_limit_events (bucket_key, created_at);

alter table public.rate_limit_events enable row level security;
-- Intentionally no policies: direct access is denied for every role.

create or replace function public.consume_rate_limit(
  p_bucket_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    return false;
  end if;
  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    return false;
  end if;

  -- Opportunistic housekeeping so the table stays bounded.
  delete from public.rate_limit_events
  where created_at < now() - interval '1 hour';

  select count(*)::int into v_count
  from public.rate_limit_events
  where bucket_key = p_bucket_key
    and created_at >= now() - make_interval(secs => p_window_seconds);

  if v_count >= p_limit then
    return false;
  end if;

  insert into public.rate_limit_events (bucket_key) values (p_bucket_key);
  return true;
end;
$$;

revoke execute on function public.create_family_group(text) from public;
revoke execute on function public.accept_family_invitation(uuid, text) from public;
revoke execute on function public.consume_rate_limit(text, integer, integer) from public;
grant execute on function public.create_family_group(text) to authenticated;
grant execute on function public.accept_family_invitation(uuid, text) to authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to authenticated;

grant select, insert, update, delete on public.rate_limit_events to authenticated;
-- (The grant above is harmless: RLS with no policies still denies all access.)

-- Guard: assert RLS is enabled on every Task 16/17 table.
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public'
    and tablename in ('family_groups', 'family_members', 'family_invitations',
                      'footprint_checks', 'ai_usage', 'rate_limit_events')
  loop
    if not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'public' and c.relname = r.tablename and c.relrowsecurity) then
      raise exception 'RLS not enabled on %', r.tablename;
    end if;
  end loop;
end $$;
