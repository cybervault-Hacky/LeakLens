# Task 13 — LeakLens Email Notifications & Smart Security Alerts

**Final Report** · Branch `arena/e80a7dad-leaklens` · 2026-12-23

---

## Status matrix (read this first)

| Layer | Status |
|---|---|
| Implemented-in-code | ✅ All features (schema, engine, UI, integrations, templates, weekly, retry) |
| Tested-locally | ✅ 393/393 tests (26 files), tsc clean, production build passes |
| Deployed | ✅ Migration 0007 applied; edge fn `notifications` v3 ACTIVE; `scheduled-scans` v8 ACTIVE; 3 pg_cron jobs live |
| Provider-configured | ❌ **No** — `RESEND_API_KEY` is NOT set (no credential exists in this environment) |
| Email-accepted-by-provider | ❌ **Never** — no request has been or will be made to Resend until a key exists |
| Delivery-verified | ❌ **No** — delivery is explicitly NOT claimed; every email attempt is recorded as `provider_not_configured` |

> **No email has been sent. No email has been accepted by any provider. The system is honest about this at every layer** (Settings status line, engine `email_status`, delivery logs, `status` action).

---

## 1. Files added / changed

**New**
- `supabase/migrations/0007_notifications.sql` — 3 tables + RLS + grants + recipient RPC (applied to cloud, verified)
- `supabase/functions/notifications/index.ts` — centralized server-side engine (1,397 lines; deployed v1→v3)
- `src/lib/notifications.ts` — client library (prefs CRUD, event list, mark-read, emit, provider status, account email, relative time)
- `src/components/notifications/NotificationBell.tsx` — bell + in-app notification centre (panel, empty/error states, mark read/all, deep links)
- `src/components/settings/NotificationSection.tsx` — Settings → “Notification Preferences” section
- `src/lib/__tests__/notifications.test.ts` (24 tests) · `src/lib/__tests__/notificationsMigration.test.ts` (26 tests) · `src/__audit__/notificationsFlow.audit.test.tsx` (10 tests)

**Changed (surgical, no redesigns)**
- `src/lib/persistence.ts` / `src/lib/websitePersistence.ts` — save results now return `scanId` (needed to emit; contract extended, tests updated to assert the id)
- `src/pages/NewScan.tsx` — after a saved scan with findings → `emitNotification({eventType:'secret_leak', scanId})` (fire-and-forget)
- `src/pages/WebsiteSecurity.tsx` — after a persisted website scan → `emitNotification({eventType:'website_scan_completed', scanId})`
- `src/components/layout/AppLayout.tsx` — bell in the mobile top bar; `src/components/layout/Sidebar.tsx` — bell in the desktop brand row
- `src/pages/Settings.tsx` — mounts `<NotificationSection/>` between Workspace and Seasonal Experience (existing sections untouched)
- `src/components/ui/Toggle.tsx` — additive optional `disabled` + `label` (accessible name) props; all existing usages unchanged
- `supabase/functions/scheduled-scans/index.ts` — added `notifyEngine(runId)` awaited after `finalizeSchedule` on the **scheduled** path only (manual Run Now never notifies)
- `src/__audit__/fakeSupabase.ts` — additive `.is()` filter support (needed for read_at updates)

## 2. Migrations

`0007_notifications.sql` — applied via connector and verified by SQL probes:

- **`notification_preferences`** — one row per user (`user_id` unique), 9 boolean toggles with product defaults (critical T, high F, secret T, completion T, sched-fail T, sched-success F, posture T, weekly F, master email T), `updated_at` trigger.
- **`notification_events`** — shared event record for ALL channels: enum `event_type` (critical_finding / high_finding / secret_leak / website_scan_completed / scheduled_scan_failed / scheduled_scan_completed / posture_change / weekly_summary), sanitized `title`/`summary`, `severity`, polymorphic `related_kind`+`related_scan_id` (mirrors `report_history`), `dedupe_key`, `payload jsonb`, `delivery_status`, `email_status` (pending|queued|accepted|failed|skipped|provider_not_configured|rate_limited), `read_at`, `delivered_at`.
- **`notification_delivery_logs`** — per-channel rows on the shared event: `provider`, `provider_message_id`, `delivery_status` (queued|accepted|failed|bounced|skipped), `attempt_count` (NOT NULL default 1), `last_error` (≤300, sanitized), `channel` (email|inapp).
- **`notification_recipient_for_user(uuid)`** — SECURITY DEFINER SQL over `auth.users` (email + verified flag); `EXECUTE` revoked from public/anon/authenticated, granted to `service_role` only. Verified: `svc_can=true, auth_can=false`.

**Idempotency backbone:** `unique (user_id, dedupe_key)` — retries, double-fired signals, and repeated unchanged findings create exactly ONE event (proved under concurrency, see §13).

## 3. RLS & authorization (probed, not just written)

| Check | Result |
|---|---|
| RLS enabled on all 3 tables | ✅ `tables_ok=3` |
| Policies | ✅ prefs `owner_all`, events `owner_select` + `owner_read_update`, logs `owner_select` — all `auth.uid() = user_id` (`policies_ok=4`) |
| Authenticated INSERT/DELETE on events | ❌ denied — REST insert/delete as a real user JWT → **42501** |
| Column-level update | ✅ `UPDATE(read_at)` granted; `UPDATE(title)` denied (`has_column_privilege` probe) |
| Cross-user read | ✅ listing another user's event id via REST → `[]` |
| Own-row read + prefs read | ✅ REST GET returns own rows only |
| Engine writes | service-role only (client cannot insert events at all) |
| Recipient RPC | service_role only (no API role can call it) |

## 4. Provider integration (Resend) — server-side only

- Single send path inside the edge function: `sendEmail()` → `POST https://api.resend.com/emails` with `Authorization: Bearer <RESEND_API_KEY>` (15s timeout).
- **Gate chain per event** (each outcome recorded): per-type preference → recipient exists (auth.users RPC) → recipient verified → `RESEND_API_KEY`+`LEAKLENS_FROM_EMAIL` present → hourly email rate limit (5/h) → render template → send → record `accepted` **only after a2xx from Resend** (with `provider_message_id`), or `failed`/`provider_not_configured`/`skipped`/`rate_limited` otherwise.
- Provider errors classified: HTTP 429/5xx + network → **transient** (retryable, tagged `transient:`); other 4xx → **permanent** (tagged `perm:`, never retried).
- **Nothing provider-related ever reaches the browser** — client sources contain no provider host, no key names as values, no Bearer strings (static test enforced).

## 5. Environment variables (Edge Function secrets only)

| Secret | State | Purpose |
|---|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS`, `SUPABASE_DB_URL`, `SUPABASE_JWKS` | present (platform) | platform defaults |
| `LEAKLENS_SERVICE_KEY` | present (legacy service-role JWT) | engine's DB + server-to-server calls |
| `LEAKLENS_SCHEDULER_SECRET` | present | gates `emit_scheduled`/`retry`/`weekly` (+ scheduled-scans `execute`) |
| `LEAKLENS_APP_URL` | present — `http://localhost:5174` (dev) | deep links in emails; **must be set to the production origin before go-live** |
| `LEAKLENS_FROM_EMAIL` | present — `LeakLens Security <alerts@leaklens.dev>` | sender; must be a domain verified at Resend |
| **`RESEND_API_KEY`** | **ABSENT — never set** | without it every email resolves to `provider_not_configured` |

No secret is stored in any app table, returned by any API, or printed to any log (logs carry ids/counts/codes only).

## 6. Edge functions deployed

| Function | Version | verify_jwt | Notes |
|---|---|---|---|
| `notifications` (new) | **v3 ACTIVE** (id `2f4d694f-a460-42f2-80ab-3de9799d3a91`) | true | actions: `ingest` (JWT, engine-derived content), `status` (JWT, boolean only), `emit_scheduled`/`retry`/`weekly` (scheduler-secret header) |
| `scheduled-scans` | **v8 ACTIVE** (id `f315deec-3cdd-4633-88e7-e164faded92a`) | true | now calls `notifyEngine(runId)` after every scheduled finalization |
| `website-scanner` | unchanged | true | reused as-is (no detection changes) |

**Cron jobs live:** `leaklens-scheduled-scans` `* * * * *` (jobid 1) · `leaklens-notifications-retry` `*/5 * * * *` (jobid 4) · `leaklens-notifications-weekly` `30 9 * * 1` = Mondays 09:30 UTC (jobid 5). Jobs authenticate with the publishable key (public by design) + the scheduler-secret header; verified pattern copied from the working job 1.

## 7. Scanner integration points (no detection logic touched)

- **Secret Scanner** → `NewScan.persist()` after `saveScan` succeeds with ≥1 finding: browser signals `secret_leak` + scan id **only**. Engine re-reads `scans`+`scan_findings` server-side, computes *new-only* findings via FNV-1a signatures (`type|masked_value|file`) against prior events (last 200), emits `secret_leak` (worst severity) and additionally `critical_finding` when critical secrets are present (independently gated). Masked values only — `scan_findings` never stores raw secrets and templates render `masked_value` exclusively.
- **Website Security** → `persistScan` after save: signals `website_scan_completed` + scan id. Engine emits completion + **new** Critical/High findings (signature over `title|category|affected`, respecting existing status/severity data) + posture change when score moves ≥10 points (one alert per ±10 bucket — no repetitive alerts). Unchanged findings across rescans produce no new events (signature dedupe).
- **Scheduled Scans (Task 12)** → `scheduled-scans` awaits `notifyEngine(runId)` after `finalizeSchedule` on the cron path. Engine reads the run row, accepts only `trigger_type='scheduled'` and terminal status, key `schedfail|schedok:<runId>` (retried executions can never double-notify), failure gated by `scheduled_scan_failure`, success by `scheduled_scan_success` (default off). Manual Run Now → engine returns `skipped_manual` (UI already shows it).
- **Findings Center / Reports / Overview / etc.** — untouched; events deep-link into them.

## 8. In-app notification centre

- **Bell** mounted in both existing headers: desktop `Sidebar` brand row (right-aligned) and `AppLayout` mobile top bar — same component, per-mount state.
- Loads **lazily on open** (never before; keeps first paint and existing flow tests unaffected). Unread badge (red dot + “N unread” aria-label), panel with recent events (type label, title, summary, severity dot, relative time, read/unread), click → marks read (`read_at`-only update) + navigates to the related page; **Mark all read**; empty state (“You're all caught up”); loading/error/demo states all honest.
- **Shared event, separate channels:** one `notification_events` row drives both in-app and email; delivery logs record `channel='inapp'` (accepted the moment the row exists) and `channel='email'` separately — never duplicate event records.

## 9. Weekly summary (opt-in only)

- Cron Mondays 09:30 UTC → `weekly` action → for every user with `weekly_summary=true AND email_enabled=true` **and ≥1 scan in the past7 days** (verified email required at send time).
- **Real stats only** (all queried from DB, scoped through owner scans — finding tables have no `user_id`): website scans, secret scans, new findings, new critical/high, resolved (`finding_states` updated this week), current posture (latest completed score), and one recommended next action taken verbatim from the newest critical (else high) finding's remediation text — a sensible default when nothing is open. No invented scores.
- Duplicate prevention: `weekly:<userId>:<YYYY-MM-DD>` — a second run same day creates **0** (probe-verified).

## 10. Email templates (6 required + posture variant)

Single responsive HTML layout (600px table-based, mobile-safe), LeakLens brand header `#0f1115` + diamond mark, CTA `#2563eb`, severity chips (CRITICAL red / HIGH orange / INFO blue), info rows (domain/scan/schedule/duration), short bullet summary, secure deep link (`LEAKLENS_APP_URL` + path), footer with preference-management link and the standing line “LeakLens never emails full secret values or credentials.” Templates: critical finding, high finding, secret leak (extra masking note), scan completed, scheduled failed, scheduled completed, weekly summary, posture change. Every dynamic value passes `sanitizeLine` (CR/LF/control stripped — header-injection proof) then `escapeHtml`. Subjects prefixed `[LeakLens]` and sanitized to a single line. No stack traces, no server internals, no verification claims beyond “verified address” gating.

## 11. Tests & gates

- **`npx vitest run` → 393/393 passing (26 files)** — includes all pre-existing tests (nothing removed or weakened; three existing assertions were *extended* for the new `scanId` field and the 9 added Settings toggles).
- New coverage: prefs defaults/mapping/CRUD/auth/demo/error paths · event list mapping + unread counts · mark read (read_at-only) + mark all · emit contract (client sends exactly `action/event_type/related_scan_id` — no content, no recipient) · provider status boolean-only · relative time · migration static audit (3 tables, RLS ×3, grant matrix incl. `update(read_at)`, `unique(user_id,dedupe_key)`, SECURITY DEFINER recipient fn + revokes, no credential columns) · engine source audit (client-type allowlist, scheduler-secret gate, recipient via rpc only, sanitizeLine on titles/subjects, `provider_not_configured` before any send, accepted-only-after-2xx, verified-recipient gate, all dedupe keys, dual rate limits, retry cap + `perm:` skip, ≥7 template branches, masked-only items, weekly dedupe, catch-all handler) · scheduled-scans `notifyEngine` placement (scheduled path only) · client sources contain no provider credentials · UI flow (section renders with honest address/provider state, existing sections intact, per-type toggles flip, master switch disables sub-toggles, save failure honest and writes nothing, bell mounts ×2, panel lists + navigates + marks read, mark-all, empty state, load-error state).
- **`npx tsc --noEmit` → clean.** **`npm run build` → passes** (only the pre-existing >500 kB chunk warning).

## 12. Provider setup still required (explicit)

To enable email delivery, an operator must:
1. Create a Resend account + API key → `supabase functions secrets set RESEND_API_KEY=...` (or dashboard → Edge Function secrets). **Never** put it in the client bundle, `.env.development`, or any table.
2. Verify the sending domain for `leaklens.dev` (DNS: SPF/DKIM) — until verified, Resend would reject sends anyway.
3. Set `LEAKLENS_FROM_EMAIL` to the verified sender (currently `LeakLens Security <alerts@leaklens.dev>`).
4. Set `LEAKLENS_APP_URL` to the production origin (currently `http://localhost:5174` for dev deep links).
5. Confirm `action:'status'` returns `provider_configured: true` (Settings shows the live boolean).

Until then: **Settings displays “not configured”, events are created for the centre, and every email attempt is logged `skipped / provider_not_configured` — nothing is ever claimed as delivered.**

## 13. Actual delivery verification evidence (real probes, live project)

All probes ran against the deployed function via `pg_net` with real JWTs/secrets; responses read from `net._http_response`. **Every probe result:**

| # | Probe | Result |
|---|---|---|
| 1 | `status` with real user JWT | `200 {ok:true, provider_configured:false}` — honest unconfigured state |
| 2 | `ingest website_scan_completed` (own completed scan + critical finding) | `200 created` → exactly2 events (`website_scan_completed`, `critical_finding`), both `email_status=provider_not_configured` |
| 3 | Concurrent duplicate ingest (two racing requests) | both `200`; **exactly1 row per dedupe key** (unique-violation → duplicate path) — idempotency held under race |
| 4 | `ingest secret_leak` pointing at a website scan | `404 not_found` (kind-mismatched scan never processed) |
| 5 | `ingest critical_finding` from a client (forgery attempt) | `400 invalid_event` — only the2 client types accepted |
| 6 | `ingest` with no Authorization | `401 unauthorized` |
| 7 | `emit_scheduled` with wrong scheduler secret | `403 Scheduler access required.` |
| 8 | `emit_scheduled` (correct secret, real failed scheduled run) | `200 {failed_event, created:true}` → `scheduled_scan_failed` event, email → `provider_not_configured` |
| 9 | `retry` action | `200 {retried:0, skipped:0}` (nothing transient pending) |
| 10 | `weekly` (opted-in user with activity) | `200 {considered:1, created:1}` → weekly event with real stats; **second run same day** `{considered:1, created:0, skipped:1}` — duplicate prevention proven |
| 11 | REST list events as user (own4 + foreign1 seeded) | returns **only own4**; foreign id → `[]` |
| 12 | REST INSERT event as authenticated user | `42501 permission denied for table notification_events` |
| 13 | REST DELETE foreign event as authenticated user | `42501` (no delete grant at all) |
| 14 | Privilege probes | `update(read_at)=true`, `update(title)=false`, `insert=false`, logs `select=true` |
| 15 | Delivery logs after all probes | `inapp=4`, `email=4`, **all4 email rows `skipped` with `RESEND…` last_error** — zero false “accepted” |
| 16 | **Live cron full loop**: due schedule seeded → waited ≤75s | pg_cron claimed it → scanner rejected the fake domain (`invalid: Missing verification nonce.`) → run `failed` + schedule `last_status=failed` → **`scheduled_scan_failed` notification event created by `notifyEngine`** → email `provider_not_configured` + log row. Task-12 → Task-13 integration proven end-to-end with real infrastructure. |
| 17 | Recipient RPC | `service_role EXECUTE=true`, `authenticated=false` |

**Email-accepted evidence: none — by design (no key exists). Delivery-verified: no. This is the truthful state.**

Cleanup after probes: all probe users/identities/domains/scans/findings/schedules/runs/events/logs/prefs deleted (verified `0` rows), `probe_tokens` helper dropped. Remaining infrastructure:3 tables, recipient RPC,3 cron jobs, deployed functions.

## 14. Known limitations

1. **No `RESEND_API_KEY`** → zero emails sent; delivery unverified until an operator completes §12. In-app centre is fully functional regardless.
2. `LEAKLENS_APP_URL` is the dev origin — email deep links point at localhost until changed.
3. `alerts@leaklens.dev` must be domain-verified at Resend before any send would succeed.
4. Anonymous-only accounts have no email → email channel skips (`no email on account`); in-app still delivers.
5. Weekly stats scope findings through up to500 recent scans (per week) — extreme-volume accounts would need pagination (not a real constraint at current scale).
6. Cross-scan “new finding” detection uses deterministic metadata signatures (FNV-1a, last200 events); renaming a check title counts as “new” (by design, metadata-only).
7. Posture alerts fire on ≥10-point moves, bucketed per ±10 — small drift never alerts (anti-spam by design).
8. Manual Run Now intentionally produces no notification (visible in UI already).
9. No edge-function log tool in this environment — behavior evidenced via `net._http_response`, DB rows, and source audits instead.
10. Retry job caps at3 attempts/24h and skips permanent errors; provider webhooks (bounces/complaints) are out of scope without a provider account.

## 15. Scope compliance

- ✅ Extended, never rebuilt: existing scanners, finding tables, persistence, scheduled scans (Task 12), Findings Center, Reports, Overview, Settings layout, Seasonal UI all untouched except the listed surgical hooks.
- ✅ All sending server-side; endpoints authn+authz (JWT for ingest/status, secret header for scheduler actions); event ownership validated in-engine (`user_id` match → else404); cross-user access blocked (probed); header-injection impossible (sanitizeLine + auth.users-only recipients + address format check); dynamic content escaped; no secrets/tokens in emails or logs; dual rate limits (30 events/h,5 emails/h); idempotency DB-enforced; provider failures classified and retried safely; disabled prefs respected (per-type gate before any send); no marketing mail; only verified emails.
- ✅ Errors: distinct codes (`invalid_event`, `invalid_scan`, `not_found`, `rate_limited`, `unauthorized`, `forbidden`, `provider_not_configured`, `config`, `unhandled`) + in-app status line reflecting the engine's real provider state; queued/accepted/failed/skipped distinguished in schema and logs; `accepted` written only after provider2xx.
- ✅ No GitHub/teams/billing/scanners/redesigns/detection changes; no app-wide audit; no production deployment push (functions/secrets/cron live in the existing dev project as with prior tasks).

---

**Bottom line:** a reliable, secure, fully integrated notification system — schema, RLS, centralized engine, both scanner hooks, Task-12 scheduled-scan integration, in-app centre, Settings preferences, six branded templates, weekly digest, retry cron — all implemented, locally tested (393/393), deployed, and probe-verified against the live project, with email delivery **honestly blocked and reported** until a Resend key is provided.
