# Task 19 — Final Security Hardening & Live Verification

**Branch:** `arena/3bf6128d-leaklens` (dev only; not merged into `main`)
**Supabase:** `wqkcwcqsylkosmqzjwdw` · **Frontend:** unchanged, not deployed
**Verdict:** All Task 18 warnings addressed in code/migration. One residual
HTTPS TOCTOU window is documented below (inherent to Deno's TCP TLS API).
Live two-account family lifecycle and Google OAuth end-to-end remain
**NOT EXECUTED** — no test credentials/browser access in this sandbox.

## 1. Rate limiter atomicity + bucket ownership (migration 0011)

`public.consume_rate_limit(text, integer, integer)` rewritten (additive
`create or replace`; 0010 untouched, verified live by `pg_get_functiondef`):

- **Atomicity:** `pg_advisory_xact_lock(hashtext(p_bucket_key))` serialises
  count-then-insert per bucket for the transaction duration — parallel
  callers cannot materially exceed the limit. Persistent `rate_limit_events`
  storage and window expiry/reset preserved; opportunistic 1-hour
  housekeeping retained; unauthenticated/invalid parameters still fail
  closed (`false`).
- **Ownership binding:** the key must be exactly
  `<feature>:<auth.uid()>` with `feature` in the allowlist
  (`scam-url-check`, `ai-gateway`). Forged keys (other users' UUIDs,
  unknown features, malformed keys) return `false` — a user can no longer
  pollute another user's quota. Client-supplied user IDs are never trusted.
- **Privileges:** `EXECUTE` revoked from `public`, granted to
  `authenticated` only (verified live: `auth_can_rl=true`, `anon_can_rl=false`).
- Edge limits preserved: `scam-url-check` 20/600s, `ai-gateway` 12/60s
  (verified `ai-gateway` already uses `ai-gateway:${user.id}`).

*Verification status:* DB-level concurrency/forgery tests require an
authenticated `auth.uid()` context; the connector's SQL session is not a
user JWT, so direct RPC tests could not be executed here. The function
definition, allowlist, lock, and privilege changes were inspected live.
**Simulated:** unit suite unchanged (510 tests). **NOT EXECUTED:** live
concurrent RPC burst + forged-key RPC calls.

## 2. Verified email for family invitations (migration 0011)

`public.accept_family_invitation(uuid, text)` now requires
`auth.jwt() ->> 'email_verified' = 'true'` before any other check
(verified live). Absent or non-`true` values fail closed with
`email_unverified`. This covers email/password users (claim mirrors
confirmation, `mailer_autoconfirm=false`) and OAuth users (provider
verification). No client-supplied email/verification flag is trusted;
SHA-256 code-hash verification, pending/expiry/email-match checks, and
role/group derivation from the invitation row are unchanged.

*Limitation:* the exact JWT claims for real users could not be captured
live (sandbox egress blocks direct Supabase REST access; no test
accounts). The enforcement is fail-safe by construction, but
**email_verified claim behaviour for Google OAuth tokens is NOT EXECUTED**
and must be confirmed by the independent audit / a browser test.

## 3. DNS A/AAAA handling + pinned runtime (`scam-url-check`)

**Two real runtime bugs found and fixed with Deno 2.9.10:**

1. `Deno.resolveDns` returns `Promise<string[]>` — the deployed
   `for await` version always threw. Now awaited directly, explicitly
   for `'A'` and `'AAAA'`; empty total result fails closed.
2. `Deno.connectTls` has no `serverName` option and **skips hostname
   verification for IP literals** (verified empirically). IP-pinning
   HTTPS would silently drop certificate verification — so:
   - **HTTP:** fully pinned — resolve A+AAAA once, validate every
     address, `Deno.connect` to the validated IP literal, original
     hostname in the `Host` header.
   - **HTTPS:** `fetch()` against the hostname (correct SNI + cert
     verification) guarded by pre- and post-fetch DNS resolution;
     the hop is rejected if either lookup fails or the address sets
     differ. **Residual risk (documented in code):** a TOCTOU window
     remains between the post-check and fetch's internal resolution
     for an attacker controlling DNS with zero TTL.

Also fixed: `writer.close()` fully closes a Deno socket (would have
prevented reading responses) and `conn.close()` `BadResource` masking
successful HEADs.

**Runtime tests executed (Deno 2.9.10, dependency-free extract of the
deployed logic):**

- ✅ A+AAAA resolution for `example.com` — public IPv4 + IPv6 only.
- ✅ Pinned HTTP HEAD against a controlled local server: connected to
  IP literal, sent `Host: example.com:<port>`, parsed status 200.
- ✅ `validateUrl`/`isPrivateIp`: loopback, metadata, CGNAT, IPv4-mapped
  IPv6, `::1`, `fe80::/10` blocked; public IPs allowed.
- ✅ Unresolvable host fails closed; `127.0.0.1` hostname rejected
  before connecting.
- ❌ **NOT EXECUTED:** live external pinned HTTPS HEAD / fetch to
  `example.com` — sandbox egress blocks raw TCP (NetworkUnreachable)
  and proxied fetch; DNS queries work. The HTTPS guarded path is
  therefore **statically inspected + typechecked, not live-verified**
  against a public endpoint. Deploy target is the Supabase Edge
  Runtime; final live confirmation belongs to the independent audit.

Deployed: `scam-url-check` **v6** (`verify_jwt: true`), matching the
workspace file. `deno check` passes on the extracted logic.

## 4. Regression gates

| Gate | Result |
|---|---|
| `npm run typecheck` | ✅ pass |
| `npm test` | ✅ **510 passed / 34 files** |
| `npm run build` | ✅ built in 6.83s |
| Migration 0011 | ✅ applied (`20261224050030`), additive only |
| Edge functions | ✅ `scam-url-check` v6 ACTIVE; `ai-gateway` v2 unchanged; all 5 `verify_jwt: true` |

No tests were modified. No UI, theme, or unrelated features changed.
Frontend not deployed; nothing merged into `main`.

## 5. Remaining limitations / readiness

- **NOT EXECUTED:** two-account family lifecycle (invite/accept/revoke,
  isolation, role self-assignment, expiry/replay) — no test accounts.
- **NOT EXECUTED:** Google OAuth end-to-end, password recovery in a
  browser, live rate-limiter concurrency/forgery RPC tests.
- **Documented residual risk:** HTTPS DNS TOCTOU window (see §3).
- **Ready for independent audit** with the above explicitly listed as
  unverified. Do not treat this report as proof of live family/OAuth
  behaviour.
