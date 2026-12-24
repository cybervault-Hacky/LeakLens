# Task 17 — Security Remediation & Hardening: Final Report

Branch: `arena/3bf6128d-leaklens` (development only — **not merged, not
deployed to production**). Supabase project `wqkcwcqsylkosmqzjwdw`
preserved; no data deleted, no existing rows rewritten, migration 0009
untouched.

## 1. Audit findings and final status

| Finding | Severity | Status |
|---|---|---|
| F-01 Family membership privilege escalation | High | **FIXED** (0010) |
| F-02 Family invitation authorization (`auth.users` lookup) | High | **FIXED** (0010) |
| F-03 DNS rebinding / SSRF | Medium | **FIXED** (IP-pinned raw-socket HEAD) |
| F-04 Rate limiting | Medium | **FIXED** (shared DB-backed limiter) |
| F-05 Unified SSRF IP validation | Medium | **FIXED** (unified blocklist) |
| F-06 Invitation expiration | Low | **FIXED** (0010) |
| F-07 Assistant history privacy | Low | **FIXED** (Clear History control) |
| F-08 AI gateway request safety | Low | **FIXED** (size/content-type/key header) |

## 2. Exact files modified

- `supabase/migrations/0010_family_security_hardening.sql` (new, applied)
- `supabase/functions/scam-url-check/index.ts` (deployed, v3)
- `supabase/functions/ai-gateway/index.ts` (deployed, v2)
- `src/lib/family.ts` (RPC-based create/accept)
- `src/lib/ssrf.ts` (unified blocklist)
- `src/pages/FamilySafety.tsx` (loading state, per-group invite form)
- `src/components/assistant/AssistantPanel.tsx` (Clear History)
- `src/lib/ssrf.test.ts` (new), `src/lib/family.test.ts` (new),
  `src/lib/ai/ai.test.ts` (rate-limit + redaction coverage)

## 3. New migration details (0010, version `20261224035214`)

Pre-flight inspection confirmed all family tables were **empty** and no
duplicate pending invitations existed, so no remediation of existing data
was needed. Changes are additive:

- `family_invitations.expires_at timestamptz NOT NULL DEFAULT now() + 7 days`
  plus a `expires_at > created_at` check constraint.
- Unique partial index: one pending invitation per `(group_id, invitee_email)`.
- **Dropped** the `family_members_insert` policy entirely — membership
  rows can no longer be created via PostgREST.
- Replaced `family_invitations_select` / `_update` with JWT-claim
  (`auth.jwt() ->> 'email'`) policies. Update transitions are restricted:
  invitees may only set `rejected`; inviters/owners/admins only `revoked`.
  `accepted` is unreachable via PostgREST.
- `create_family_group(text)` — SECURITY DEFINER RPC creating the group
  and its initial owner membership atomically; only the caller can be owner.
- `accept_family_invitation(uuid, text)` — SECURITY DEFINER RPC that
  verifies, server-side: authentication, JWT email == invitee email,
  pending status, non-expiry, and `SHA-256(lower(trim(code))) == code_hash`.
  Role and group come from the invitation row, never the client.
- `rate_limit_events` table (RLS enabled, no policies — direct access
  denied) plus `consume_rate_limit(bucket, limit, window)` SECURITY
  DEFINER function. All three RPCs: `search_path` pinned, execute revoked
  from `public`, granted to `authenticated` only.

## 4. RLS policy changes

Verified live after applying: `family_members` now has only select/delete
policies; invitations use JWT-claim policies; `rate_limit_events` has no
policies. Existing tables' policies were not modified.

## 5. Family invitation security results

- Direct-API self-insert as owner/admin: **impossible** (no insert policy).
- Wrong email, wrong code, expired, already-accepted/reused, unknown
  invitation: all rejected inside the RPC with distinct codes; the client
  surfaces them verbatim (tested via mocked RPC calls — simulated tests).
- Reject/revoke remain client updates but are now constrained by the new
  `WITH CHECK` policy to the only legal transitions.
- Real two-account live testing still required (see §9) because the sandbox
  cannot create authenticated sessions against `*.supabase.co`.

## 6. SSRF and DNS rebinding protection

`scam-url-check` no longer fetches hostnames. It resolves DNS once
(`Deno.resolveDns`), rejects if **any** A/AAAA result is non-public, then
connects to a validated IP literal via `Deno.connect` / `Deno.connectTls`
with the original hostname in the `Host` header and TLS `serverName`
(SNI + certificate verification). HTTP/1.1 HEAD only, 6 s per-hop timeout,
64 KB header cap, max 3 hops, every hop re-validated independently.
Fail-closed on DNS/validation/transport errors. Cloud metadata
(169.254.169.254, metadata.google.internal) is blocked at both the
hostname and resolved-IP layers.

**Remaining limitation:** `Deno.connectTls`'s `serverName` support is
runtime-dependent; if the runtime ignores it, HTTPS checks fail closed
(certificate verification against the IP) instead of accepting an
unverified certificate. HTTP/2 is not used (HEAD over HTTP/1.1 only).

## 7. Rate-limit implementation

`consume_rate_limit()` (migration 0010) counts recent events in a shared
Postgres table per bucket key, inserts only when under the limit, and
prunes events older than 1 hour opportunistically. Both edge functions use
it with the authenticated user's id in the key:

- `scam-url-check`: default 20 / 600 s (`SCAM_CHECK_RATE_LIMIT`,
  `SCAM_CHECK_RATE_WINDOW_SECONDS`), 429 + `Retry-After`, fail-closed 503
  if the limiter itself errors.
- `ai-gateway`: default 12 / 60 s (`AI_RATE_LIMIT`,
  `AI_RATE_WINDOW_SECONDS`). The previous per-isolate in-memory counter
  (reset on cold starts, inconsistent across isolates) is removed.

## 8. Test results

- `npm run typecheck` — **pass**.
- `npm test` — **510 passed / 34 files** (Task 16 baseline: 438).
  New: `ssrf.test.ts` (every blocked IPv4/IPv6 range + public addresses,
  malformed literals, `validateFetchableUrl` including bracketed `[::1]`),
  `family.test.ts` (RPC-only create/accept, all server rejection codes,
  reject/revoke transitions, code generation/hashing/validation),
  `ai.test.ts` additions (rate-limit mapping, client-side redaction).
  The SSRF tests caught two real bugs during this task (198.51.100.0/24
  mask written as /32; bracketed IPv6 literals not un-bracketed) — both
  fixed in `src/lib/ssrf.ts` **and** the deployed edge copy.
- `npm run build` — **pass**.
- Live verification: migration 0010 present; policies, RPCs (SECURITY
  DEFINER + search_path), and `expires_at` confirmed by query;
  `scam-url-check` v3 and `ai-gateway` v2 ACTIVE with `verify_jwt: true`.

**Simulated vs live:** all new unit tests mock the Supabase client or test
pure functions — they do not exercise live RLS, the RPCs, or the pinned
socket code. The Deno edge-function code was not executed in this
environment (no Deno runtime, no authenticated session).

## 9. Remaining vulnerabilities / limitations

1. **Live two-account family-flow testing not yet performed** — invite
   accept/reject/revoke, expiry, and duplicate-pending behaviour need a
   browser session with two real accounts.
2. **Pinned-socket HEAD client is untested against live HTTPS servers**
   in this environment; the `serverName` fallback fails closed if
   unsupported (see §6).
3. `rate_limit_events` pruning is opportunistic (per call, 1-hour cutoff)
   — adequate for current scale, not a hard guarantee under a single
   hot bucket.
4. `ai-gateway` `status` action is not rate-limited (read-only config
   probe; acceptable).
5. AI providers remain **NOT CONFIGURED** (no keys created, per brief);
   Gemini (primary) / Groq (fallback) activate unchanged when keys are
   later added to edge secrets.

## 10. Recommendation

**READY for a fresh independent security audit** — all eight findings are
addressed at the database/server level with automated gates green. Not
yet cleared for production deployment until the live two-account family
flow and pinned-socket redirect checks are exercised in a browser.
