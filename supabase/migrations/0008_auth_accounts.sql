-- =============================================================================
-- LeakLens — real accounts (email/password + Google via Supabase Auth)
-- =============================================================================
-- The application now signs visitors in with real Supabase Auth accounts
-- instead of auto-created anonymous sessions. No schema change is needed
-- for the data itself:
--
--   * Every user-owned table already keys on `auth.users.id` and has an
--     owner-only RLS policy (`auth.uid() = user_id`, or parent-scan
--     ownership for child tables). A permanent account and the anonymous
--     visitor session it replaces share the SAME auth.users.id when the
--     account is linked with `auth.updateUser({ email, password })` or
--     `auth.linkIdentity({ provider: 'google' })`, so all existing rows
--     stay attached without any data migration.
--   * Passwords are never stored by this schema — Supabase Auth owns them.
--
-- This migration is therefore a guard: it fails loudly if any user-owned
-- table ever loses Row Level Security, so a future schema edit cannot
-- silently expose one user's scans, findings, domains, schedules,
-- reports or notification preferences to another user.
-- =============================================================================

do $$
declare
  v_table text;
  v_missing text[] := array[]::text[];
begin
  foreach v_table in array array[
    'scans', 'scan_findings',
    'website_scans', 'website_findings', 'website_domains',
    'finding_states', 'report_history',
    'scan_schedules', 'scheduled_scan_runs',
    'notification_preferences', 'notification_events',
    'notification_delivery_logs'
  ]
  loop
    if not exists (
      select 1 from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = v_table
        and c.relrowsecurity
    ) then
      v_missing := array_append(v_missing, v_table);
    end if;
  end loop;

  if cardinality(v_missing) > 0 then
    raise exception 'Row Level Security is disabled on user-owned table(s): %', array_to_string(v_missing, ', ');
  end if;
end;
$$;
