# TASK 15 — Production Deployment Report

## Deployment

| Item | Value |
|---|---|
| Vercel project | `leaklens` (`prj_1hFnFfQ6CbhcXhUhnrqtlFDiuAjo`, team `ai-youtube-manager`) — existing project reused |
| Production URL | https://leaklens-beta.vercel.app (also aliased: `leaklens-ai-youtube-manager.vercel.app`) |
| Deployment ID | `dpl_9dMPEsynu1Sdhdh2RNyGwjYixu8S` |
| Deployment URL | https://leaklens-5rham1ic1-ai-youtube-manager.vercel.app |
| Status | **READY / PROMOTED** (aliases assigned, `aliasError: null`) |
| Commit deployed | `6295d1db5cda764a53983a6a85a326b50c8476c2` — merge of PR #3 from `arena/086bd444-leaklens` (`a28533b`) into `main` |
| Previous production | `d76636a` (`dpl_FvasYc3nvmSUxMnzeGD3D2pC6v4f`) — superseded by this promotion |

## Pre-deployment verification

- **Branch / code:** local HEAD was `a28533b` on `arena/086bd444-leaklens`, clean tree.
- **Migration 0008:** confirmed applied in the live project (`0008_auth_accounts`,
  version `20261223203921`). No database reset, recreation, or data deletion
  was performed.
- **Environment variables:** unchanged — only the publishable
  `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (production/preview/
  development), both untouched since project creation. The production build
  received both (confirmed in the deployment's build environment list).
  No secrets were printed or modified.
- **Gates:** `npm run typecheck` clean; `npm test` **415/415 passed**;
  `npm run build` succeeded.
- **Auth / redirect configuration:** Supabase `site_url` =
  `https://leaklens-beta.vercel.app`; redirect allow-list includes
  `https://leaklens-beta.vercel.app/**` and
  `https://leaklens-beta.vercel.app/auth/callback`. The app builds all
  callback/reset URLs from `window.location.origin`, so production uses
  `https://leaklens-beta.vercel.app/auth/callback` and
  `https://leaklens-beta.vercel.app/reset-password`.
- **Google OAuth:** `external_google_enabled: true` with a client ID and
  secret configured in Supabase (values not reproduced here). RLS and
  authentication controls were not weakened.

## Remaining blockers / manual checks

1. **Google sign-in has not been exercised end-to-end from a browser.**
   This sandbox cannot reach `vercel.app` or `*.supabase.co`, so the
   OAuth round-trip could not be driven here. Please test
   “Continue with Google” at https://leaklens-beta.vercel.app/login
   (and an email sign-up + confirmation link) before treating Google
   login as verified.
2. No other blockers: deployment is promoted and serving the canonical
   domain; Supabase data/users were not touched.
