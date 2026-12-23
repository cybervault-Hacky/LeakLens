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

### Scan-history persistence

When Supabase is configured, completed scans are saved as **metadata only**
(scan name, date, file count, finding count, severity, and masked finding
values — never raw source code or unmasked secrets). This requires
**Anonymous sign-ins** to be enabled in the Supabase dashboard:
Authentication → Sign In / Providers → Anonymous. Until then, scans still work
locally but saving fails with a clear message.

Apply the database schema from `supabase/migrations/0001_init.sql` (see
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
