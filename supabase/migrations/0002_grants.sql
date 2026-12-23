-- =============================================================================
-- LeakLens — 0002: table privileges for API roles
-- =============================================================================
-- Why this exists: 0001_init.sql created the tables and RLS policies, but the
-- role that executed it did not have Supabase's default privileges configured,
-- so `anon` / `authenticated` / `service_role` ended up with only
-- REFERENCES, TRIGGER, TRUNCATE — no SELECT/INSERT/UPDATE/DELETE. Every app
-- insert failed with "permission denied for table scans" even though RLS
-- would have allowed it.
--
-- RLS remains the row-level gate: `authenticated` can only ever see/modify
-- rows where auth.uid() = user_id (scans) or the parent scan is owned by
-- auth.uid() (findings). Grants below only restore table-level access.

grant usage on schema public to anon, authenticated, service_role;

grant select, insert, update, delete
  on public.scans, public.scan_findings
  to authenticated;

-- Read-only for anonymous requests: RLS still returns zero rows for them
-- (auth.uid() is null), but the API answers with an empty result instead of
-- a permission error. Anonymous clients can never write.
grant select
  on public.scans, public.scan_findings
  to anon;

grant select, insert, update, delete
  on public.scans, public.scan_findings
  to service_role;
