# TOGETHER — Cloudflare Workers deployment (preparation)

Status: **prepared, not deployed, not staging-verified.** Existing Vercel
production is untouched (`vercel.json` and `@astrojs/vercel` remain in the
repo for rollback).

## Architecture
- Astro 7.5.3 + `@astrojs/cloudflare@15.0.0` (peer: `astro ^7.5.0`), output: **Workers with Static Assets**
- Config: `cloudflare.config.ts` (adapter v15 no longer reads Wrangler files)
- Entrypoint: `src/worker.ts` — delegates `fetch` to the Astro handler and adds
  a `scheduled` handler (daily 03:00 UTC cron) replacing Vercel Cron; it calls
  `POST /api/maintenance/process` on `PUBLIC_SITE_URL` with
  `Authorization: Bearer $MAINTENANCE_SECRET`
- Runtime: `nodejs_compat`, compatibilityDate `2026-12-01`

## Required Cloudflare environment variables
Set in Dashboard → Worker → Settings → Variables (secrets for `secret` ones).
Names match the `astro:env` schema in `astro.config.mjs` — nothing is hardcoded.

Required (no default):
- `SUPABASE_SERVICE_ROLE_KEY` (secret, server-only)
- `INVITE_TOKEN_SECRET` (secret, ≥32 chars, server-only)
- `MAINTENANCE_SECRET` (secret, ≥16 chars, server-only)

Public variables are **declared in `cloudflare.config.ts`** via
`bindings.text(...)` (cf has no `keep_vars` equivalent — dashboard-only vars
not declared in config are removed on deploy). Their values are read **only**
from the deploy-time process environment (deliberately no local `.env`
fallback — local `.env` holds emulator values) and are strictly validated:
hosted `*.supabase.co` HTTPS URL, non-empty anon key, and
`PUBLIC_SITE_URL` exactly `https://together.saif4hmad.workers.dev`.
Missing/invalid values fail the build immediately (variable names only,
never values). Use the guided prep script, which prompts for the values,
validates them, sets them process-scoped, then builds + type-checks +
dry-runs before an explicit `DEPLOY` confirmation:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\deploy-cloudflare.ps1
```
- `PUBLIC_SUPABASE_URL` (public var)
- `PUBLIC_SUPABASE_ANON_KEY` (public var)
- `PUBLIC_SITE_URL` (public var — final Cloudflare URL, no trailing slash)

Optional (have schema defaults; set to override):
`FILES_*` (max size, multipart, quotas, URL TTLs, session TTL, expiry),
`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`,
`R2_ENDPOINT`, `R2_REGION`, `R2_FORCE_PATH_STYLE`,
`GUEST_SESSION_HOURS`, `GUEST_MAX_ROOMS_CREATED`, `GUEST_MAX_ROOMS_JOINED`.

Required for the cron trigger to actually run (no default):
- `MAINTENANCE_SECRET` (Worker secret, ≥16 chars)
- `PUBLIC_SITE_URL` (Worker var, canonical origin, no trailing slash)

## Build / deploy commands (Cloudflare Workers Builds or manual)
- Build: `npm run build`
- Deploy: `npx cf deploy` (after `npx cf login`), or Workers Builds with
  build `npm run build` + deploy `npx cf deploy --prebuilt` equivalent flow
  per current `cf` CLI docs. Verify against the installed `cf` version at
  deploy time.
- Local Workers preview: `npm run build` then `npx astro preview`

## Known blockers / staging verification required
1. First build in a Workers environment (workerd prerender) — not yet run
   against a real Cloudflare account; `astro preview` smoke test recommended.
2. `node:stream` ZIP streaming (`yazl` + `PassThrough`) under `nodejs_compat`
   — verify a ZIP download end-to-end in staging.
3. Astro SSR cookie handling (Supabase `@supabase/ssr`) under the Cloudflare
   adapter — verify login/guest session persistence in staging.
4. Workers CPU/duration limits for ZIP downloads and the maintenance pass
   (previously Vercel `maxDuration: 300`).
5. Hosted Supabase migrations `20270108` (chat grants) and `20270109`
   (notification preferences) must be applied manually.
6. Console hydration errors can be caused by Cloudflare Auto Minify — disable
   it for this Worker if they appear.
