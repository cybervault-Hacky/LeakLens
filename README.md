# LeakLens

**Catch secrets before they leak.**

LeakLens is a browser-based secret-leak scanner for developers. It helps you
spot accidentally exposed API keys, tokens, passwords, and other sensitive
credentials in your code before they make it public.

> The secret-detection engine runs **entirely in your browser** (`src/services/secretScanner.ts`)
> and produces real, masked findings. Source code is never sent to a server.

## Tech stack

- **React** + **TypeScript**
- **Vite** build tooling
- **Tailwind CSS** for styling
- **Supabase** as the backend foundation (optional — the app runs in demo mode
  without it)
- **Lucide** icons

## Getting started

```bash
npm install
npm run dev
```

Open the printed local URL (default http://localhost:5173).

## Environment variables

Copy `.env.example` to `.env.development` (local dev) and fill in your Supabase
credentials:

```
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
```

For hosted builds, set the same two variables in your hosting provider's
environment settings (e.g. Vercel project settings).

The app renders even when these are blank — it shows clearly-labelled sample
data and a "Demo mode" notice instead of crashing.

### Authentication

Sign-up / sign-in use **real Supabase Auth** (email + password and Google
OAuth) — passwords are never stored by this app. Protected routes require a
non-anonymous session; data access is enforced by the owner-only RLS
policies on every table. Email confirmation is required (Supabase
dashboard: Authentication → Providers → Email, *Confirm email* on). Redirect
URLs live in Authentication → URL Configuration; Google OAuth additionally
needs a Google Cloud OAuth client wired into Authentication → Providers →
Google. Visitors created under the old anonymous-session behaviour are
converted in place on sign-up (same `auth.users` id), so their existing
scans, findings, domains, schedules and preferences stay attached.

### Theme

Light, Dark and System themes are selectable in **Settings → Appearance**
(plus a quick toggle in the sidebar). The choice persists on the device and
is applied before first paint; “System” follows the OS live.

### Scan-history persistence

When Supabase is configured, completed scans are saved as **metadata only**
(scan name, date, file count, finding count, severity, and masked finding
values — never raw source code or unmasked secrets) under the signed-in
account. Without a session, scans still work locally but saving prompts
sign-in.

Apply the database schema from `supabase/migrations/` (see
`supabase/README.md`).

## Project structure

```
src/
  components/
    layout/      Sidebar + AppLayout shell
    ui/          Reusable primitives (Button, Card, DataTable, StatusBadge, …)
  lib/           Supabase client, types, sample data, hooks
  pages/         Overview, New Scan, Scan History, Settings
supabase/        SQL migrations + schema docs
```

## Privacy

LeakLens stores only safe metadata (scan name, date, file count, finding count,
severity, and masked finding values). Raw source code and unmasked secrets are
never uploaded.
