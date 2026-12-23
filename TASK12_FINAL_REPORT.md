# Task 12 — Scheduled Automatic Scans: Final Report

**Branch:** `arena/e80a7dad-leaklens` · **Project:** `wqkcwcqsylkosmqzjwdw` (Supabase cloud)
**Date:** 2026-12-23

---

## 1. Status matrix (read this first)

| Claim | Status |
|---|---|
| Schedule schema, RLS, recurrence functions, atomic claim | ✅ Implemented in code **and applied to the cloud database** (migration 0006, verified by introspection) |
| Edge function `scheduled-scans` (execute + run-now) | ✅ Implemented **and deployed** (v5, ACTIVE, `verify_jwt=true`) |
| pg_cron job firing every minute | ✅ **Registered and observed firing** (`* * * * *`, jobid 1) |
| Scheduler secrets (edge env + DB-held cron secret) | ✅ Set (see §8) |
| Full auto-execution pipeline: cron → secret-gated execute → atomic claim → ownership revalidation → **real HTTP call into the existing website-scanner** → run row persisted → failure recorded → schedule finalized → `next_run_at` advanced by SQL-computed next occurrence | ✅ **Verified with real execution** (2026-12-23 15:32 UTC, evidence in §6) |
| Run Now: user-JWT authz → owner check → execution → `trigger_type='manual'` run row → **cadence (`next_run_at`) unchanged** | ✅ **Verified with real execution** |
| Rate limit (60 s), overlap guard, IDOR 404, scheduler-secret 403, invalid-JWT 401 | ✅ **Each verified with a real HTTP probe** (§6) |
| SQL ↔ TypeScript next-run parity (daily/weekly/monthly/DST/clamp) | ✅ **Verified against the live DB function**, locked in as unit tests |
| **Full SUCCESSFUL scheduled scan** (scan persisted with findings) | ⚠️ **Not executed against real DNS** — requires a domain where `_leaklens.<domain>` TXT publishes `leaklens-verify=<nonce>` (the sandbox has no DNS control). The success persistence path is covered by unit tests and mirrors `saveServerWebsiteScan` line-for-line; the failure path is fully E2E-verified. **Scheduling is therefore NOT claimed as "live with completed scans".** |
| Local gates | ✅ `tsc --noEmit` PASS · **vitest 333/333 (23 files)** · `npm run build` PASS |

---

## 2. Files created / modified

### Created
| File | Purpose |
|---|---|
| `supabase/migrations/0006_scan_schedules.sql` | Schema, RLS, recurrence + claim functions, write-guard trigger (applied to cloud) |
| `supabase/functions/scheduled-scans/index.ts` | Execution engine (deployed, single-file by design) |
| `src/lib/schedules.ts` | Client library: validation, next-run preview (SQL mirror), CRUD, Run Now, overview stats |
| `src/pages/ScheduledScans.tsx` | `/scheduled-scans` page (stats, list, create/edit form, pause/resume, run-now, delete-with-confirm, activity, error handling) |
| `src/components/scheduled/OverviewStrip.tsx` | Compact Dashboard section (appended after Recent activity) |
| `src/lib/schedules.test.ts` | 35 unit tests (validation, recurrence, DST, SQL parity, CRUD, run-now, overview) |
| `src/lib/scanSchedulesMigration.test.ts` | 17 static assertions over the migration + edge function source |
| `src/__audit__/scheduledScansFlow.audit.test.tsx` | 13 UI flow tests (create/duplicate/pause/delete/run-now/mobile drawer/nav/strip) |

### Modified
| File | Change |
|---|---|
| `src/App.tsx` | Route `/scheduled-scans` + catch-all `*` → Overview |
| `src/components/layout/Sidebar.tsx` | ONE new nav item **Scheduled Scans** after Website Security, before Findings Center (9 items total) |
| `src/pages/Overview.tsx` | `OverviewStrip` mounted at end of `OverviewBody` (no existing section touched) |
| `src/__audit__/fakeSupabase.ts` | `update`/`delete` query-builder ops for new tests |
| `src/__audit__/websiteFlow.audit.test.tsx`, `seasonalFlow.audit.test.tsx` | Nav assertions updated to 9 items (existing tests strengthened, none deleted) |
| `src/lib/scanSchedulesMigration.test.ts` | Assertions aligned to deployed source intent (auto-pause + no stack leaks) |

No existing scanner engine, scan/finding table, RLS policy, or page was removed or weakened.

---

## 3. Migration 0006 — schema & database controls (APPLIED & VERIFIED)

**Tables**
- `scan_schedules` — `id, user_id→auth.users, domain_id→website_domains (ON DELETE CASCADE), schedule_name, frequency (daily|weekly|monthly), scheduled_time (time), timezone, next_run_at, last_run_at, last_status, enabled, consecutive_failures, last_error (≤300), created_at, updated_at`.
  - Indexes: due-schedule partial index on `(next_run_at) WHERE enabled`, user list index `(user_id, created_at)`.
  - Partial UNIQUE `(domain_id, frequency, scheduled_time, timezone) WHERE enabled` — server-side duplicate-active guard.
- `scheduled_scan_runs` — activity log: `schedule_id, user_id, domain, trigger_type (scheduled|manual), status (running|success|failed), scan_id→website_scans ON DELETE SET NULL, error_summary, started_at, finished_at, duration_ms`. **No findings are ever copied** — reports open the existing `website_scans` report.

**Functions (both `SECURITY DEFINER`, revoked from `public`/`anon`/`authenticated`, granted only to `service_role`)**
- `scan_schedule_next_run(p_frequency, p_time, p_tz, p_anchor, p_after)` — full-DST `AT TIME ZONE` math; weekly anchors on creation weekday; monthly day-of-month clamped (Jan 31 → Feb 28 → Mar 31, no drift).
- `claim_due_scan_schedules(p_limit)` — `FOR UPDATE SKIP LOCKED`, returns only `enabled AND next_run_at <= now()` (or stale `running` > 10 min) rows: **atomic claim, no duplicate execution**.

**BEFORE trigger `scan_schedules_before_write`**
- Client writes (JWT present): domain must exist, belong to the caller, and be verified → **no forging schedules over foreign/unverified domains**.
- Execution columns (`last_run_at/last_status/next_run_at/...`) immutable to clients; `next_run_at` always server-computed (null when disabled); invalid timezone raises.

**RLS (2 policies, both owner-only)**
- `scan_schedules`: owner `ALL`.
- `scheduled_scan_runs`: owner `SELECT` only — run rows are written exclusively by the server engine (service role).
- `anon` has no grants on either table. Existing RLS on all prior tables untouched.

**Infra:** `pg_cron` + `pg_net` extensions enabled. `vault` extension unavailable on this project (error `0A000`, do not retry) → cron secret stored in `public.scheduler_secrets` (RLS enabled, **all API grants revoked** — reachable only by `postgres` inside the database).

---

## 4. Scheduler infrastructure (DEPLOYED)

```
pg_cron (jobid 1, '* * * * *')
  └─ net.http_post → https://<ref>.supabase.co/functions/v1/scheduled-scans
       headers: Authorization: Bearer <publishable>   ← passes platform verify_jwt
                apikey: <publishable>
                x-leaklens-scheduler: <secret>        ← gates the "execute" ACTION
       body: {"action":"execute"}
```

- Function `scheduled-scans`: **ACTIVE, version 5, `verify_jwt=true`**, id `f315deec-3cdd-4633-88e7-e164faded92a`.
- The execute action additionally requires the `x-leaklens-scheduler` header to equal `LEAKLENS_SCHEDULER_SECRET` (function env) — the value lives only in edge-function env + the DB table; **it never appears in the client bundle** (`VITE_*` prefix forbidden by test).
- Credentials: `LEAKLENS_SERVICE_KEY` = the project's legacy `service_role` JWT (edge env only; used for PostgREST and to call `website-scanner`). `LEAKLENS_SCHEDULER_SECRET` = random 48-hex generated this session.
- pg_cron jobs have no retry policy → the function treats every pass independently: transient failures advance the window (one attempt per cadence, no tight retry loop), permanent failures count toward auto-pause.

---

## 5. Auto-execution & Run Now flows (as deployed)

**Auto (`execute`)**
1. Recover runs stuck `running` > 15 min (interrupted invocations).
2. `claim_due_scan_schedules(5)` — atomic, `SKIP LOCKED`.
3. Per schedule (each isolated by try/catch — one failure never stops the batch):
   - revalidate domain row exists + belongs to owner + nonce present + verification ≤ 30 days;
   - insert `scheduled_scan_runs (trigger_type='scheduled', status='running')`;
   - **HTTP → existing `website-scanner`** (50 s budget) with `https://<domain>` only — SSRF/redirect/private-IP guards, DoH TXT nonce re-check and rate limits all enforced inside the existing scanner; **no second engine**;
   - success → persist `website_scans` + `website_findings` through the same row shapes as `saveServerWebsiteScan` (findings failure rolls back the scan — never a report-less scan);
   - update run row, then finalize schedule: `last_status/last_error/consecutive_failures`, recompute `next_run_at` via SQL (success **and** transient/permanent failure all advance the window — one attempt per cadence);
   - **auto-pause** (`enabled=false`, `next_run_at=null`) after **3 consecutive permanent failures** (invalid/forbidden/blocked).
4. Logs: ids, domains, codes, timings only — no tokens, findings content, stacks, or raw bodies.

**Run Now (`run`)**
- Platform `verify_jwt` validates the user JWT; handler requires `sub` + `role=authenticated`.
- Owner-scoped read: foreign schedule id → **404 (indistinguishable from missing — no existence leak)**.
- 60 s cooldown per schedule → **429**; atomic claim UPDATE doubles as overlap guard (already-`running` → 429) with stale-claim recovery after 10 min.
- Executes the identical path with `trigger_type='manual'` and **never writes `next_run_at`** (cadence preserved).
- Error mapping to the UI: `rate_limited / not_found / forbidden / scan_failed / unavailable` + friendly messages; no internals leaked.

---

## 6. Real-execution evidence (2026-12-23, cloud project)

| # | Probe | Result |
|---|---|---|
| 1 | Cron fires | `net._http_response` rows created exactly on each minute (`15:20:00`, `15:21:00`, …) |
| 2 | Seeded due schedule (daily 02:30 Asia/Kolkata, `next_run_at` in the past) | Cron pass `15:32:00` → `{"ok":true,"claimed":1,"succeeded":0,"failed":1}` HTTP 200 |
| 3 | Run row written | `trigger_type='scheduled'`, `domain='example.com'`, `status='failed'`, `error='forbidden: Domain ownership could not be revalidated…'`, `duration_ms=1073` |
| 4 | Schedule finalized | `last_status='failed'`, `consecutive_failures=1`, `last_run_at=15:32:02`, **`next_run_at` advanced to `2026-12-23T21:00:00Z` = Dec 24 02:30 IST** (the SQL-computed next daily occurrence — identical to the TS parity expectation) |
| 5 | Verification integrity | The scanner refused the seeded nonce because `_leaklens.example.com` has no matching TXT — i.e. **no verification bypass** |
| 6 | Run Now (real ES256 user JWT from GoTrue) | `{"ok":false,"code":"scan_failed",…,"runId":"c683378c…"}`; run row `trigger_type='manual'`; **`next_run_at` unchanged** (`2026-12-24T15:36:40Z`) |
| 7 | Immediate second Run Now | **429 `rate_limited`** |
| 8 | Run Now on another user's schedule id | **404 `not_found`** (IDOR) |
| 9 | `execute` without the scheduler secret header | **403 `Scheduler access required.`** |
| 10 | Corrupted JWT | **401 `UNAUTHORIZED_ASYMMETRIC_JWT`** (platform gate) |
| 11 | SQL ↔ TS parity | `scan_schedule_next_run` outputs asserted as unit tests (daily IST, weekly Friday NY, Feb clamp ×2, anchor≥after) — all match |
| 12 | First cron passes before secrets were set | `claim_failed` → after `LEAKLENS_SERVICE_KEY` corrected to the service-role JWT → working (documented failure→fix) |

All E2E fixtures (2 schedules, 2 domains, run rows, the temporary test user, probe function) were **deleted after capture**; cron job, function, secrets, and migration remain.

---

## 7. Routes / navigation

- **Route:** `/scheduled-scans` (new page); unknown paths fall back to Overview.
- **Sidebar:** exactly one item — **Scheduled Scans** / "Automatically monitor verified websites" — positioned after *Website Security*, before *Findings Center*; icon + active states + mobile drawer handled by the existing nav components; all other items/icons/order preserved (9 total).
- **Dashboard:** `OverviewStrip` appended after *Recent activity* — active schedules, next upcoming, most recent run, "Create schedule" quick action. No existing Overview section removed or rearranged.
- **Activity → report:** "View report" navigates to `/website` with `{ state: { openScanId } }`, opening the existing Website Security report (deep-link already supported).

---

## 8. Tests & local gates

```
npx tsc --noEmit           → PASS (exit 0)
npx vitest run             → 333/333 tests, 23 files PASS
   (baseline 268 + schedules 35 + migration 17 + flow 13 = 333; no existing test deleted or weakened)
npm run build              → PASS (only the pre-existing >500 kB chunk warning)
```

Coverage highlights: create/validation, duplicate-active prevention, daily/weekly/monthly recurrence, timezone + DST (US spring/fall), SQL parity, RLS/static policy assertions, ownership revalidation & auto-pause logic (static), disabled behavior, run-now mapping, demo-mode never-throws, mobile drawer, nav exact-match, OverviewStrip, delete-with-confirm.

---

## 9. Environment / configuration

**Already configured on the cloud project (this session):**
- Migration 0006 applied; `pg_cron`, `pg_net` enabled; `scheduler_secrets` row present.
- Edge secrets: `LEAKLENS_SERVICE_KEY` (legacy service_role JWT), `LEAKLENS_SCHEDULER_SECRET`.
- Cron job `leaklens-scheduled-scans` registered (`* * * * *`).

**For a fresh deployment, required setup (no supabase CLI in this repo — done via Supabase connector/dashboard):**
1. Apply `supabase/migrations/0006_scan_schedules.sql`.
2. Enable `pg_cron` + `pg_net` (Dashboard → Integrations, or `create extension`).
3. Set the two edge secrets (Dashboard → Edge Functions → Secrets).
4. Insert the scheduler secret into `public.scheduler_secrets`.
5. Register the cron job (SQL in §4).
6. Deploy `supabase/functions/scheduled-scans` with `verify_jwt=true`.

No `.env` additions are needed for the browser app (the page uses the existing client).

---

## 10. Known limitations & honest boundaries

1. **No verified full-success scheduled scan yet** — proving persistence of a *successful* scan end-to-end needs a domain whose DNS the operator controls (`_leaklens.<domain>` TXT = `leaklens-verify=<nonce>`). Everything up to and including the scanner call, plus the entire failure/record/finalize path, is E2E-verified; the success path is unit-tested and structurally identical to the existing client saver.
2. **Vault unavailable** on this project (`0A000`) → cron secret lives in `public.scheduler_secrets` instead of Supabase Vault. Equivalent secrecy (RLS + no API grants), slightly less standard.
3. **Cron bearer is the public publishable key** (platform `verify_jwt` requires a JWT; new-style secret values are not retrievable via the management API). Action-level authorization is enforced by the `x-leaklens-scheduler` secret — tested (403 without it).
4. **Security Score posture mirror**: the edge function recomputes category/total posture inline (mirrors `src/lib/websiteReport.ts`) because platform edge functions deploy as single files — a documented drift risk if the client formula changes.
5. **Single-file edge function** (no cross-function imports available through the connector) → scanner reuse happens over internal HTTP with the service credential; this also satisfies the "no duplicate scanner engine" constraint.
6. Free-plan limits respected: ≤5 schedules claimed per pass, ≤8 concurrent cron jobs (we use 1), function well under 10 min.
7. Manual runs count toward the 3-strike auto-pause (same policy as scheduled runs) — a permanently invalid schedule cannot be brute-forced forever.
8. Scope respected: no GitHub/email/teams/billing, no new scanner engines, no unrelated redesigns; Security Overview, Secret Scanner, Website Security, Findings Center, Reports, History, Help, Settings, Seasonal UI all intact.
