# Seasonal Event AI

The Seasonal Event AI extends the existing Seasonal Event Theme Engine
(`src/lib/seasonal/`). It does not create a second engine, scheduler, or
country-detection service. The engine remains the authority for event
dates, countries, activation, and user preferences; AI only chooses the
visual treatment for an event that is already eligible.

## Architecture

```
SeasonalMount (mode gate; 'off' loads nothing)
  └─ SeasonalLayer (fixed pointer-events-none overlay, z-30)
       └─ resolveSeasonalPlan()
            ├─ preference (leaklens.seasonal.v1) — automatic | on | off
            ├─ country: manual preference → detectCountry() (IP, no GPS)
            ├─ calendar: activeEvent() in-window, else leadInEvent() (10 days)
            └─ requestSeasonalAiConfig()
                 ├─ localStorage cache (validated on read)
                 ├─ probeAiConfigured() (1h TTL; skipped in test mode)
                 └─ ai-gateway action 'seasonal-config' → validated JSON
                      or deterministic fallbackSeasonalAiConfig()
```

- **Activation:** an eligible event activates `LEAD_IN_DAYS` (10) days
  before its official window start, in local civil dates — the same
  convention as the rest of the calendar. Mode `off` never renders and
  never consults detection or AI.
- **Rendering:** static sticker clusters in UI corners (inline SVG only,
  `pointer-events-none`, `aria-hidden`). No snowfall, no animations, no
  full-screen backgrounds. Bottom clusters are hidden below 640 px.
- **AI safety:** model output is untrusted until
  `validateSeasonalAiConfig` accepts it against a strict allowlist
  (sticker ids, hex accents, placements, densities, markup-free
  greeting ≤ 60 chars). Unknown keys, wrong `eventId`, or any other
  deviation → deterministic fallback. No HTML/CSS/JS ever reaches the DOM.

## AI Gateway integration

One shared gateway: `supabase/functions/ai-gateway` (v3). The browser
sends only `{ action: 'seasonal-config', eventId, country, themeMode }`.
The edge function:

1. Authenticates the caller (`verify_jwt: true`).
2. Validates `eventId` against its server-side allowlist (the 12
   calendar event ids) and `themeMode`/`country` formats.
3. Returns `not_configured` when no provider key is set.
4. Rate-limits via the shared `consume_rate_limit()` RPC
   (`ai-gateway:<user.id>`, 12/min).
5. Builds the prompt server-side from the allowlist only, calls Gemini
   (primary) then Groq (fallback), and returns parsed JSON.

The browser re-validates the result; the strict client schema is the
hard security boundary.

## Provider configuration (when keys are available)

No keys are configured today and none should be created for this task.
When the project owner later enables AI:

1. In the Supabase dashboard, set Edge Function secrets:
   - `GEMINI_API_KEY` (primary) and/or `GROQ_API_KEY` (fallback).
   - No frontend `.env` changes are needed; `.env.example` intentionally
     lists only the Supabase publishable keys.
2. No code changes are required — the gateway starts answering
   `configured: true` and Seasonal AI switches from deterministic
   fallbacks to validated AI configurations automatically.
3. Verify in Settings → Seasonal Experience → Seasonal Event AI
   ("AI provider: Connected"), then confirm a live event shows an
   AI-sourced configuration.

Until then, the gateway honestly reports `not_configured` and every
seasonal surface uses the deterministic presets.

## Files

| File | Role |
|---|---|
| `src/lib/seasonal/calendar.ts` | Lead-in helpers: `leadInEvent`, `upcomingEvent`, `LEAD_IN_DAYS` |
| `src/lib/seasonal/types.ts` | `SeasonalAiConfig`, `StickerId`, placements, densities |
| `src/lib/seasonal/seasonal-ai.ts` | Validator, fallbacks, gateway request + cache |
| `src/lib/seasonal/resolve.ts` | Orchestration incl. lead-in and AI |
| `src/components/seasonal/Stickers.tsx` | Static inline-SVG sticker assets |
| `src/components/seasonal/SeasonalLayer.tsx` | Sticker-cluster rendering |
| `supabase/functions/ai-gateway/index.ts` | `seasonal-config` action |
