-- 0011 — Task 19 final hardening (additive only; 0009/0010 untouched).
--
-- Fixes the Task 18 residual warnings:
--  * consume_rate_limit() is now atomic under concurrency: a per-bucket
--    advisory transaction lock serialises count+insert, so parallel
--    callers cannot materially exceed the configured limit.
--  * Bucket identity is bound to auth.uid(): the key must be
--    "<feature>:<caller-uuid>" with a feature from the allowlist. A user
--    can no longer consume another user's quota by forging a bucket key.
--  * accept_family_invitation() additionally requires the JWT
--    email_verified claim to be exactly 'true'. Supabase Auth issues this
--    claim in access tokens (mirroring email confirmation for email
--    sign-ups and provider verification for OAuth). If the claim is
--    absent or false the invitation is rejected — fail safe, never
--    silently bypassed.
-- No data is deleted or rewritten. rate_limit_events is empty in
-- production; family tables are empty in production.

create or replace function public.consume_rate_limit(
  p_bucket_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_parts text[];
  v_feature text;
begin
  if v_uid is null then
    return false;
  end if;
  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    return false;
  end if;

  -- Bind the bucket to the caller: "<feature>:<auth.uid()>".
  v_parts := regexp_split_to_array(coalesce(p_bucket_key, ''), ':');
  if array_length(v_parts, 1) <> 2
     or v_parts[1] not in ('scam-url-check', 'ai-gateway')
     or v_parts[2] <> v_uid::text then
    return false;
  end if;
  v_feature := v_parts[1];

  -- Serialise concurrent consumption of this bucket. The lock is held
  -- until the transaction ends, so the count-then-insert below is
  -- atomic with respect to other callers of the same bucket.
  perform pg_advisory_xact_lock(hashtext(p_bucket_key));

  -- Opportunistic housekeeping so the table stays bounded.
  delete from public.rate_limit_events
  where created_at < now() - interval '1 hour';

  if (select count(*)::int from public.rate_limit_events
      where bucket_key = p_bucket_key
        and created_at >= now() - make_interval(secs => p_window_seconds)) >= p_limit then
    return false;
  end if;

  insert into public.rate_limit_events (bucket_key) values (p_bucket_key);
  return true;
end;
$$;

create or replace function public.accept_family_invitation(p_invitation_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_email_verified text := coalesce(auth.jwt() ->> 'email_verified', '');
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
  -- Require an explicitly verified email identity. Supabase Auth issues
  -- the email_verified claim in access tokens; absent or false values
  -- fail closed.
  if v_email_verified <> 'true' then
    return jsonb_build_object('ok', false, 'code', 'email_unverified',
      'error', 'Verify your email address before accepting invitations.');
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

revoke execute on function public.consume_rate_limit(text, integer, integer) from public;
revoke execute on function public.accept_family_invitation(uuid, text) from public;
grant execute on function public.consume_rate_limit(text, integer, integer) to authenticated;
grant execute on function public.accept_family_invitation(uuid, text) to authenticated;
