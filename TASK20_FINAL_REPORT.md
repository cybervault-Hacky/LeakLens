# Task 20 — Final Security Audit + Seasonal Event AI

**Branch:** `arena/3bf6128d-leaklens` · **Supabase:** `wqkcwcqsylkosmqzjwdw`
**Frontend:** not deployed, not merged into `main` · **Edge functions:** `ai-gateway` v3, `scam-url-check` v6 (verified live)

---

## PART A — Independent final security audit

Method: fresh inspection of live `pg_proc` definitions, `pg_policies`,
`pg_indexes`, `list_migrations`, `list_edge_functions`, `list_secrets`,
`get_auth_config`, plus source review. Previous reports were not assumed
correct.

### Overall rating: **STRONG, with 2 documented residual limitations**

| Area | Verdict |
|---|---|
| Rate limiter (0011) | ✅ PASS — advisory-xact-lock atomicity, `<feature>:<auth.uid()>` binding, allowlist, authenticated-only EXECUTE, fail-closed. Verified live via `pg_get_functiondef`. |
| Family invitations | ✅ PASS — SECURITY DEFINER, pinned `search_path`, `email_verified` enforcement, SHA-256 hash, expiry (7-day default), one-pending unique index, RLS isolation, no `family_members_insert`. Verified live. |
| SSRF / scam-url-check v6 | ⚠️ PASS WITH RESIDUAL RISK — HTTP is IP-pinned; HTTPS uses hostname `fetch` with pre/post DNS guards (Deno TCP TLS cannot pin IP + verify hostname). Documented TOCTOU window remains. |
| AI gateway (v3) | ✅ PASS — provider-independent, honest `not_configured`, 16 KB / 2 KB caps, auth, shared rate limit, keys server-side only, Gemini via `x-goog-api-key` header. No keys exist in secrets. |
| Regression | ✅ 543 tests pass, typecheck + build pass. |

### Findings

- **Critical / High:** none found.
- **Medium (remaining warning):** HTTPS DNS-rebinding TOCTOU window in
  `scam-url-check` (pre/post checks narrow it; HEAD-only, 6 s timeout,
  64 KB header cap, rate-limited). Acceptable for a redirect-inspection
  feature; not hidden — documented in the function header.
- **Low (remaining warnings):**
  - `email_verified` claim behaviour for real Google OAuth tokens is
    untested live (no test accounts / sandbox egress). Enforcement is
    fail-safe by construction.
  - Live concurrent/forged-bucket RPC tests not executed (connector SQL
    sessions are not user JWTs). Logic verified statically + live
    definition inspection.
  - Two-account family lifecycle, OAuth end-to-end, password recovery
    in a browser: **NOT EXECUTED**.

### Tests executed vs not

- **Executed (real):** live DB definition/policy/index inspection;
  Deno 2.9.10 runtime tests for pinned HTTP HEAD (local server),
  A/AAAA resolution, blocklist, fail-closed; full vitest suite
  (543 tests — mocked/unit); typecheck; production build.
- **NOT EXECUTED:** live two-account family lifecycle; Google OAuth /
  password recovery end-to-end; live rate-limiter concurrency burst and
  forged-key RPC calls; live HTTPS pinned/fetch against a public
  endpoint from the sandbox (egress proxy blocks raw TCP).

### Production readiness

**Recommended for independent audit sign-off, with the three NOT
EXECUTED items above scheduled for browser-based verification.** The
HTTPS TOCTOU residual risk is accepted and documented. No frontend
deployment was performed.

---

## PART B — Seasonal Event AI implementation

Extends the existing Seasonal Event Theme Engine — no second engine,
scheduler, or country detector.

### What changed

- **`src/lib/seasonal/calendar.ts`** — 10-day lead-in activation
  (`LEAD_IN_DAYS`, `leadInEvent`, `upcomingEvent`, `isInLeadIn`,
  `nextOccurrenceStart`), local-date arithmetic, year-boundary safe.
- **`src/lib/seasonal/seasonal-ai.ts`** (new) — strict
  `validateSeasonalAiConfig` allowlist validator, deterministic
  per-theme fallbacks, gateway request with validated localStorage
  cache and a cached provider probe (skipped in test mode).
- **`src/lib/seasonal/types.ts`** — `SeasonalAiConfig`, `StickerId`,
  placements, densities.
- **`src/lib/seasonal/resolve.ts`** — lead-in resolution + AI config
  (fallback for previews; `off` never consults detection or AI).
- **`src/components/seasonal/Stickers.tsx`** (new) — static inline-SVG
  sticker assets (wreath, pine-branch, holly, bell, diya, lantern,
  petal-branch, …). No animation, no external assets.
- **`src/components/seasonal/SeasonalLayer.tsx` / `seasonal.css`** —
  sticker clusters in corners, `pointer-events-none`, light/dark
  accents, mobile single-cluster layout.
- **`supabase/functions/ai-gateway/index.ts`** (deployed v3) — new
  `seasonal-config` action: server-side event allowlist, prompt built
  server-side only, shared rate limit, Gemini → Groq fallback,
  `not_configured` honesty when no keys exist.
- **`src/pages/Settings.tsx`** — Seasonal Event AI panel: current /
  upcoming event, activation countdown, provider status, light/dark
  previews, restore-defaults.
- **`docs/SEASONAL_AI.md`** — architecture + provider configuration.

### Behaviour

- Eligible events activate 10 days before their start; Automatic/On/Off
  and country rules are enforced by the engine, never by AI.
- No provider keys exist — the system shows "Not configured —
  deterministic appearance in use" and renders validated presets. When
  `GEMINI_API_KEY`/`GROQ_API_KEY` edge secrets are later set, the same
  gateway starts returning validated AI configurations with no code
  changes. No keys were created or requested.

### Tests (543 total, all passing)

- New: `calendar.leadIn.test.ts` (lead-in boundaries, year rollover,
  country scoping, countdowns), `seasonal-ai.test.ts` (validator
  rejects injection/unknown keys/wrong event/bad colors/bad stickers/
  markup greetings; fallback determinism + allowlist; mocked gateway
  AI / not_configured / invalid / unreachable / cache), `resolve.test.ts`
  (lead-in, Off guarantees, preview determinism).
- **Mocked:** all vitest suites (including new ones) and gateway tests.
- **Live:** ai-gateway v3 deployed and listed ACTIVE; DB audit above.

### Known limitations

- AI-generated configurations cannot be exercised end-to-end until a
  provider key is configured (by design).
- Seasonal AI cache is device-local; clearing it is available via
  "Restore default seasonal appearance".
- Legacy `DecorationConfig` particle helpers in `recommend.ts` remain
  (used for `plan.config` / validation tests) but the layer now renders
  sticker clusters only.

## Delivery

- **Commit:** see git log on `arena/3bf6128d-leaklens` (pushed).
- **Database changes:** none in Task 20 (no new migration).
- **Production:** unchanged; awaiting explicit approval before any
  deployment or merge into `main`.
