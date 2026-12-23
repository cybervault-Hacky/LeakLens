# TASK 15 — Premium Dark Mode + Real Authentication — Final Report

Branch: `arena/086bd444-leaklens` (branched from `main` @ `d76636a`).
Existing Supabase project (`wqkcwcqsylkosmqzjwdw`, ap-south-1) and Vercel
project (`leaklens`, `prj_1hFnFfQ6CbhcXhUhnrqtlFDiuAjo`, production alias
`leaklens-beta.vercel.app`) were **preserved** — no new project, no database
reset, no deleted users, no env-var changes (the existing
`VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` publishable pair was reused).

## 1. Premium dark mode (all routes)

- `darkMode: 'class'` + semantic CSS-variable tokens (`canvas`, `surface`,
  `surface-2/3`, `ink`/`ink-muted`/`ink-subtle`, `line`/`line-strong`) in
  `tailwind.config.js` / `src/index.css`. Light: `#f7f8fa` canvas, white
  surfaces. Dark: near-black `#0a0b0d` canvas, charcoal `#121317` surfaces
  stepping up gently, muted slate text, subtle `#23252a` borders — Linear /
  Vercel / Raycast register, no neon, no gradients, no glow.
- Every light-only utility across all pages/components was converted to the
  semantic tokens or given a `dark:` counterpart (badges, chips, inputs,
  tables, toggles, sidebar, toasts, dialogs, charts). SVG charts now read
  `--chart-grid` / `--chart-label` / `--chart-value` / `--brand-stroke`, so
  they re-theme too. Scrollbars, selection, and `color-scheme` follow.
- A blocking inline script in `index.html` applies the stored/system theme
  **before first paint** (no flash); React `ThemeProvider` keeps it
  authoritative thereafter, with 200 ms background transitions.

## 2. Light / Dark / System

- `src/lib/theme.ts` (pure `resolveTheme`, storage helpers, `applyResolvedTheme`)
  + `src/lib/ThemeContext.tsx` (follows OS live only while “System” is
  selected; persists to `localStorage` key `leaklens.theme.v1`).
- Selector in **Settings → Appearance** (Light / Dark / System) plus a
  quick theme-cycling button in the sidebar. Verified: `dark:` rules
  compile into the production CSS; all 14 routes serve HTTP 200 locally.

## 3. Real sign-up / sign-in (Supabase Auth only)

New pages, all outside the app shell: `/login`, `/signup`,
`/forgot-password`, `/reset-password`, `/auth/callback`.
`src/lib/auth.ts` wraps `supabase.auth.*` only — passwords are never stored
or handled outside Supabase Auth. No service-role key exists in browser
code (verified by grep).

- Email + password registration with display name, validation
  (`src/lib/authValidation.ts`: ≥8 chars, letter + number), loading states,
  and a “check your inbox” confirmation state with resend.
- Email + password login with friendly error mapping (“Incorrect email or
  password”, “Please confirm your email…”, rate-limit / network copy).
- **Google OAuth** button wired with PKCE `redirectTo` → `/auth/callback`
  (code exchange, `PASSWORD_RECOVERY` hand-off). ⚠️ **Not live-tested**:
  the Supabase project reports `external_google_enabled: false` with no
  client ID/secret, and the Supabase connector exposes no way to set
  provider credentials. Enabling requires a Google Cloud OAuth client
  (authorized redirect
  `https://wqkcwcqsylkosmqzjwdw.supabase.co/auth/v1/callback`) in
  Authentication → Providers → Google. Until then the button returns an
  honest “Google sign-in is not enabled yet” message.
- Password reset by email → `/reset-password` (recovery-session gated);
  authenticated password change in Settings (hidden for Google-only
  accounts). Session persistence + auto-refresh via supabase-js; logout in
  the sidebar and Settings.

## 4. Security / route protection

- `ProtectedRoute` gates every app route when Supabase is configured:
  anonymous and signed-out visitors go to `/login?next=…`. Demo mode (no
  Supabase config) keeps the previous open browsing behaviour.
- `ensureUserId()` no longer creates anonymous sessions — it returns the
  existing session’s id only. All data pages now prompt sign-in instead of
  “enable Anonymous sign-ins”.
- Backend authorization was verified, not assumed: all 12 user-owned tables
  (`scans`, `scan_findings`, `website_*`, `finding_states`,
  `report_history`, `scan_schedules`, `scheduled_scan_runs`,
  `notification_*`) have RLS enabled with owner-only policies
  (`auth.uid() = user_id` / parent-scan ownership), checked via SQL against
  the live project. Migration `0008_auth_accounts.sql` (applied) adds a
  guard that fails the migration if any of these tables ever loses RLS.

## 5. Anonymous → account migration

Previously the app auto-created anonymous sessions whose id owned rows.
Now, signing up / linking Google on such a session uses
`auth.updateUser({ email, password })` / `auth.linkIdentity({ provider:
'google' })`, which converts the account **in place with the same
`auth.users.id`** — scans, findings, domains, schedules, reports and
notification preferences stay attached. No data migration or row rewriting
was needed (and none was risked). Anonymous sign-ins remain enabled in
project config (the connector cannot disable them), but the app no longer
creates or depends on them; disabling them in the dashboard is a safe
follow-up once existing anonymous visitors have linked.

## 6. Auth configuration changed (live project)

`update_auth_config`: `site_url` → `https://leaklens-beta.vercel.app`;
redirect allow-list was empty → now
`https://leaklens-beta.vercel.app/**`, `https://leaklens-ai-youtube-manager.vercel.app/**`,
`https://*.vercel.app/**`, `http://localhost:5173/**`,
`http://127.0.0.1:5173/**`. Email confirmation stays **on**
(`mailer_autoconfirm: false`); signup enabled; JWT/refresh-token settings
unchanged. Google provider remains disabled (see §3).

## 7. Testing performed

- `npm run typecheck` — clean.
- `npm test` — **415 passed** (393 pre-existing + 22 new: `theme`,
  `authValidation`, `auth` — covering theme resolution/persistence,
  validation rules, anonymous→permanent linking, Google link vs. OAuth
  redirect, password reset, error mapping, open-redirect protection).
  Three audit tests that asserted the old fake “Jordan Doe” identity /
  anonymous-sign-in copy were updated to the new behaviour.
- `npm run build` — succeeds; `.dark` / `dark:` rules present in output CSS.
- Local dev smoke: all 14 routes return 200; theme bootstrap script present.
- **Honest limits:** this sandbox cannot reach `*.supabase.co` (egress is
  limited to GitHub/npm/PyPI), so **creating a real test account, clicking
  an email confirmation, a live Google OAuth round-trip, and a live
  cross-user REST isolation check could not be executed from here** — they
  are implemented and unit-tested with mocked Supabase Auth, and the
  backend RLS state was verified by SQL. The production preview should be
  exercised for those four flows before calling Google/email verification
  “live-verified”. The remaining steps are documented for the owner:
  enable the Google provider (credentials above), then sign up with a
  disposable inbox and confirm via the emailed link.

## Files

New: `src/lib/{theme,ThemeContext,auth,authValidation,AuthContext}.ts(x)`,
`src/components/auth/{AuthShell,GoogleButton,PasswordField,ProtectedRoute}.tsx`,
`src/pages/{Login,Signup,ForgotPassword,ResetPassword,AuthCallback}.tsx`,
`supabase/migrations/0008_auth_accounts.sql`.
Modified: theme tokens/config, all UI primitives + pages (dark variants),
`Settings` (Appearance + real Account sections), `Sidebar` (real user,
sign-out, theme toggle), `App` routing, `supabase.ts` (session-only),
`.env.example`, `README.md`.
