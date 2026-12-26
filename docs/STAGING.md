# Staging deployment checklist — Vercel + Supabase + Cloudflare R2

This checklist prepares TOGETHER (Phase 1 + Phase 2) for its first hosted **staging** deployment. It is written from an inspection of the repository only: **none of these hosted steps have been executed from this workspace** (no Supabase project, Cloudflare account or Vercel login was available). Items are checkboxes for you to tick off as you perform them. Do not paste real credentials into this repository.

> Companion documents: [SETUP.md](SETUP.md) (step-by-step service setup), [SECURITY.md](SECURITY.md) (trust model), [LOCAL-TESTING.md](LOCAL-TESTING.md) (local stack). This file is the deployment-specific checklist and the authoritative list of Vercel-specific caveats.

---

## 0. Read first — the traps that most often break a first deployment

| # | Trap | What to do |
| --- | --- | --- |
| 1 | **Vercel Cron only runs on production deployments.** It never runs on preview deployments, and each Vercel project has exactly one production branch. | For staging, either (a) create a **separate Vercel project** for staging whose Production Branch is the staging branch, so its deployment is "production" for that project and Cron runs, or (b) keep staging as a preview and drive `/api/maintenance/process` from an **external scheduler** (see §6). Do not assume Cron runs on a preview URL. |
| 2 | **Hobby plans can only schedule a cron once per day.** `0 * * * *` (hourly) fails the deployment on Hobby with *"Hobby accounts are limited to daily cron jobs"*. | The committed `vercel.json` uses the Hobby-safe daily schedule `0 3 * * *`. On Pro (or if you use an external scheduler) change it to `0 * * * *`. |
| 3 | **`PUBLIC_*` variables are inlined at build time.** A local `npm run build` with the local `.env` bakes `http://127.0.0.1:54321` and the local anon key into `.vercel/output` (this was observed during the audit). `.vercel/output` and `.env` are git-ignored and are **not** in the repository, but they exist on disk. | Let **Vercel build** with the project's environment variables. Never run `vercel deploy --prebuilt` from a local build made with the emulator `.env`. If you must deploy from the CLI, use `vercel pull --environment=<env>` then `vercel build` so Vercel's variables are used. |
| 4 | **Changing `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY` or `PUBLIC_SITE_URL` requires a redeploy** — the value is compiled into the bundles. Changing server-only variables also requires a redeploy to take effect (Vercel deployments snapshot env at build time). | Set all variables before the first deploy; redeploy after any change. |
| 5 | **Preview deployment protection blocks external schedulers and smoke tests.** Standard Protection protects preview URLs behind Vercel Authentication. | For an external scheduler hitting a protected preview, send `x-vercel-protection-bypass: <VERCEL_AUTOMATION_BYPASS_SECRET>` as well as the bearer token; or make the staging project's deployment a production deployment (option 1a above), which is not protected under Standard Protection. |
| 6 | **`R2_ENDPOINT` must be empty/unset and `R2_FORCE_PATH_STYLE=false` on Vercel.** A copied local `.env` would point file storage at `http://127.0.0.1:19000`. | Set `R2_ACCOUNT_ID` to the Cloudflare account id, leave `R2_ENDPOINT` unset (or empty), `R2_REGION=auto`, `R2_FORCE_PATH_STYLE=false`. |
| 7 | **The app has no CAPTCHA support.** | Do not enable Supabase Auth CAPTCHA / bot protection on the staging project; sign-up/sign-in requests do not send a captcha token and would fail. |
| 8 | **The real R2 signature/CORS/lifecycle behaviour has never been exercised** — only an S3 emulator that does not check signatures was used locally. | Treat the real-R2 smoke tests in §7 as mandatory before calling staging "done". |

---

## 1. Choose the staging topology

**Option A — dedicated staging Vercel project (recommended; Cron works).**

- One Vercel project per environment (`together-staging`, later `together-production`), both connected to the same GitHub repo.
- In the staging project: **Settings → Git → Production Branch** = your staging branch (e.g. `staging`, or `main` if you use `main` for staging).
- Deployments of that branch are production deployments *for that project*, so Vercel Cron runs (subject to plan limits in §6) and the URL is not behind preview protection by default.
- Uses its own staging Supabase project and staging R2 bucket. Never share credentials or buckets with production.

**Option B — staging as a Preview deployment of the main project (no native Cron).**

- Push a branch; Vercel creates a preview under the main project. Environment variables come from the **Preview** scope.
- Vercel Cron will **not** run on it, and Standard Protection will block unauthenticated requests unless you use a protection bypass. Use an external scheduler with the bypass header (§6) or run maintenance manually for staging.
- Leave `PUBLIC_SITE_URL` empty on the Preview scope (or set it to a stable preview alias) so invitation links use the request origin.

The remaining sections apply to both; differences are called out.

---

## 2. Supabase staging project

- [ ] Create a **new** Supabase project for staging (do not reuse production). Note the project ref, project URL, database password and region.
- [ ] Choose a region close to your users and to the Vercel function region you will pick in §5 (function → Supabase latency matters for every request).
- [ ] Apply the four migrations **in filename order** (they are forward-only, `create ...` without `if not exists`, no down migrations — run each exactly once on a fresh project):

  1. `supabase/migrations/20261225000100_schema.sql`
  2. `supabase/migrations/20261225000200_rls.sql`
  3. `supabase/migrations/20261226000100_phase2_files_schema.sql`
  4. `supabase/migrations/20261226000200_phase2_rls.sql`

  **SQL editor (most predictable, no extra config in the repo):** paste and run each file in order in **SQL Editor**. Run the whole file as one statement batch. Check the result has no errors before moving to the next file.

  **Supabase CLI (alternative):** this repository intentionally ships no `supabase/config.toml|jsonc`. Run `supabase init` in the repo root first (then commit or ignore the generated config as you prefer), `supabase login`, `supabase link --project-ref <staging-ref>`, then `supabase db push` (newer CLI versions also accept `--remote`; run `supabase db push --help` if the flag is required). Confirm with `supabase migration list` that all four files are recorded as applied. Do not run `supabase db reset` against a linked hosted project.

- [ ] Verify the schema (SQL editor):
  ```sql
  select table_name from information_schema.tables
  where table_schema = 'public'
    and table_name in ('profiles','rooms','room_members','room_invitations','room_activity','rate_limits',
                       'files','upload_sessions','file_downloads','file_deletion_jobs')
  order by 1;  -- expect all 10 rows
  select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and proname in ('reserve_upload','complete_upload_record','get_storage_usage','expire_files','abort_expired_upload_sessions','consume_rate_limit')
  order by 1;  -- expect all 6 rows
  ```
- [ ] Optional but recommended: run the RLS/integrity suite against the staging database (it runs inside a transaction and rolls back). It was verified against local PostgreSQL 16 with the same migrations, **not** against hosted Supabase:
  ```bash
  psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_test.sql
  # expect: ALL RLS & INTEGRITY TESTS PASSED
  ```
  If the hosted `auth.users` table rejects the fixture insert, do **not** weaken the policies — report it and re-check the fixture against the hosted schema. The SQL editor path is unaffected.

### 2.1 API keys

- [ ] **Project Settings → API**: copy the project URL → `PUBLIC_SUPABASE_URL`, the **anon / publishable** key → `PUBLIC_SUPABASE_ANON_KEY`, and the **service_role** key → `SUPABASE_SERVICE_ROLE_KEY`.
- [ ] TOGETHER expects the **classic JWT** anon and `service_role` keys (the admin client sends the `service_role` claim to PostgREST and the Auth Admin API). If the dashboard shows only `sb_publishable_…` / `sb_secret_…`, open the **Legacy API keys** tab and use those. The `service_role` / `sb_secret_…` value is a server-only secret.
- [ ] Never put any of these in `PUBLIC_*` except the URL and the anon key.

### 2.2 Authentication → URL configuration

In **Authentication → URL Configuration** (staging project):

- [ ] **Site URL**: the staging origin, e.g. `https://together-staging.vercel.app` or your staging custom domain (no trailing slash).
- [ ] **Redirect URLs** — add, for each origin you will actually use:
  - `https://<staging-origin>/auth/callback`
  - if developers point their local app at the staging Supabase project: `http://localhost:4321/auth/callback`
  - if using Vercel preview URLs: `https://*-<team-slug>.vercel.app/auth/callback` (confirm the wildcard pattern in the dashboard)
- [ ] Do **not** leave the Site URL at `http://localhost:4321`; email links use `{{ .SiteURL }}` and would send staging users to localhost.

### 2.3 Authentication → email templates (required `token_hash` style)

In **Authentication → Email Templates**, replace the confirm-signup and reset-password templates:

Confirm signup:

```html
<h2>Confirm your email for TOGETHER</h2>
<p>Welcome to TOGETHER. Confirm this address to finish setting up your account.</p>
<p><a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=signup&next=%2Fdashboard">Confirm my email</a></p>
<p>If you didn't create an account, you can ignore this email.</p>
```

Reset password:

```html
<h2>Reset your TOGETHER password</h2>
<p>Someone asked to reset the password for this account. If that was you, choose a new password below.</p>
<p><a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=recovery&next=%2Freset-password">Choose a new password</a></p>
<p>This link works once and expires shortly. If you didn't ask for this, you can ignore this email.</p>
```

- [ ] Confirm signup template saved with `token_hash` + `type=signup`.
- [ ] Confirm reset template saved with `token_hash` + `type=recovery` + `next=%2Freset-password`.
- [ ] **Project Settings → Authentication → SMTP Settings**: configure custom SMTP with a verified sender for staging (Supabase's built-in mailer is heavily rate-limited and unsuitable even for a realistic staging test). Keep the sender domain's SPF/DKIM/DMARC consistent with the staging domain.

### 2.4 Authentication → providers and protection

- [ ] **Providers → Email**: enabled, **Confirm email ON** (TOGETHER requires a verified email for email-locked invitations and shows a verification banner otherwise).
- [ ] **Providers → Google** (only if you will smoke-test Google sign-in on staging): enable it with the staging project's OAuth credentials. In Google Cloud Console, the **Authorised redirect URI** must be `https://<staging-project-ref>.supabase.co/auth/v1/callback` (a separate Supabase project has its own ref — add this URI to the OAuth client; add the staging origin to **Authorised JavaScript origins**). Leaving Google disabled is acceptable for a first staging pass; "Continue with Google" will simply error.
- [ ] **Leaked password protection**: enabled.
- [ ] **JWT expiry / refresh token rotation**: defaults are fine (the SSR client refreshes in middleware).
- [ ] **CAPTCHA / bot protection: leave OFF** (the app does not send captcha tokens).
- [ ] Do **not** enable anonymous sign-ins.

---

## 3. Cloudflare R2 staging bucket

- [ ] Create a **new private bucket** for staging, e.g. `together-files-staging`. Keep **Public access disabled**; do not enable the `r2.dev` subdomain or attach a custom domain to it.
- [ ] Create a scoped **R2 API token**: permission **Object Read & Write**, limited to the staging bucket only, with a rotation/TTL policy. Record Access Key ID, Secret Access Key and the Cloudflare Account ID.
- [ ] Do **not** use production R2 credentials or the production bucket on staging.
- [ ] **CORS policy** on the staging bucket (**Settings → CORS Policy**). Replace the origin with the exact staging origin(s); do not add `localhost` or `*` unless you truly need them:

  ```json
  [
    {
      "AllowedOrigins": ["https://<staging-origin>"],
      "AllowedMethods": ["GET", "HEAD", "PUT"],
      "AllowedHeaders": ["Content-Type", "Range"],
      "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Content-Disposition"],
      "MaxAgeSeconds": 3600
    }
  ]
  ```

  Why each piece: **PUT** for direct single-shot and multipart part uploads; **GET/HEAD** for previews and downloads; `Content-Type` is sent by the browser on single-shot uploads and is part of the presigned PUT; **`ETag` must be exposed** or the browser cannot report completed multipart parts and uploads stall at "completing"; `Range` lets audio/video/PDF previews seek.

- [ ] **Lifecycle rule** (**Settings → Object Lifecycle Rules**): scope whole bucket, action **Abort incomplete multipart uploads** after **1 day**. This is the backstop for the app's own abandoned-upload maintenance. Do **not** add a rule that deletes completed objects (file expiry/deletion is owned by the app + `file_deletion_jobs`).
- [ ] Confirm the bucket is empty and private; keep the bucket location hint in mind when picking the Vercel function region.

---

## 4. Environment variables — exact names and where they belong

There are **24 variable names** in total: 3 public (inlined into the browser bundle at build time), 20 server-only (never reach the browser), and 1 read only by Vercel (`CRON_SECRET`).

### 4.1 Vercel project environment variables

Set these in **Vercel → Project → Settings → Environment Variables** for the environment(s) the staging deployment uses (Production on the dedicated staging project / Preview on the main project). Mark the server-only ones **Sensitive** where your plan offers it.

| Variable | Scope | Required | Staging value | Notes |
| --- | --- | --- | --- | --- |
| `PUBLIC_SUPABASE_URL` | Public (client bundle) | yes | `https://<staging-ref>.supabase.co` | Inlined at build time. Must be `https://` for production; `envField` validates it as a URL. |
| `PUBLIC_SUPABASE_ANON_KEY` | Public (client bundle) | yes | staging anon JWT (legacy key) | Inlined at build time. Safe in the browser; RLS protects data. |
| `PUBLIC_SITE_URL` | Public (client bundle) | recommended | `https://<staging-origin>` (no trailing slash) | Canonical origin for invitation links. Empty = use request origin (fine for previews). Inlined at build time. |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server-only secret** | yes | staging service_role JWT | Bypasses RLS; used only in server modules after authorization checks. |
| `INVITE_TOKEN_SECRET` | **Server-only secret** | yes | random, >= 32 chars (generate separately from production) | Rotating it invalidates existing invitation links. |
| `R2_ACCOUNT_ID` | **Server-only** | yes (unless `R2_ENDPOINT`) | Cloudflare account id | Endpoint is derived as `https://<id>.r2.cloudflarestorage.com`. |
| `R2_ACCESS_KEY_ID` | **Server-only secret** | yes | staging R2 token access key id | |
| `R2_SECRET_ACCESS_KEY` | **Server-only secret** | yes | staging R2 token secret | |
| `R2_BUCKET` | **Server-only** (treated as secret by the schema) | yes | `together-files-staging` | |
| `R2_ENDPOINT` | **Server-only** | **leave unset/empty** | *(empty)* | **Must not** be set to the local emulator URL. Any value here overrides `R2_ACCOUNT_ID` and forces path-style URLs. |
| `R2_REGION` | **Server-only** | no (default `auto`) | `auto` | Never `us-east-1` on real R2 (that is only for the emulator). |
| `R2_FORCE_PATH_STYLE` | **Server-only** | no (default `false`) | `false` | Custom endpoints force path-style automatically. |
| `FILES_MAX_FILE_SIZE_BYTES` | **Server-only** config | no (default `104857600`) | `104857600` | 100 MiB. Enforced at init and at completion via `HeadObject`. |
| `FILES_MULTIPART_THRESHOLD_BYTES` | **Server-only** config | no (default `8388608`) | `8388608` | Files larger than this use multipart. |
| `FILES_MULTIPART_PART_SIZE_BYTES` | **Server-only** config | no (default `8388608`) | `8388608` | Clamped to >= 5 MiB. |
| `FILES_ACCOUNT_QUOTA_BYTES` | **Server-only** config | no (default `1073741824`) | `1073741824` | 1 GiB default per-account quota. |
| `FILES_ROOM_QUOTA_BYTES` | **Server-only** config | no (default `536870912`) | `536870912` | 512 MiB default per-room quota (owner can override per room). |
| `FILES_UPLOAD_URL_TTL_SECONDS` | **Server-only** config | no (default `900`) | `900` | Clamped 30–3600. |
| `FILES_DOWNLOAD_URL_TTL_SECONDS` | **Server-only** config | no (default `120`) | `120` | Clamped 15–900. |
| `FILES_PREVIEW_URL_TTL_SECONDS` | **Server-only** config | no (default `300`) | `300` | Clamped 15–900. |
| `FILES_SESSION_TTL_HOURS` | **Server-only** config | no (default `24`) | `24` | Clamped 1–168. Resumable upload lifetime from creation. Note: the maintenance reaper currently aborts sessions older than **24h** (hard-coded in `runMaintenance`), so a value below 24 stops resume earlier but R2 multipart uploads are still only cleaned up after 24h. |
| `FILES_DEFAULT_EXPIRY_DAYS` | **Server-only** config | no (default `30`) | `30` | `0` disables file expiry. |
| `MAINTENANCE_SECRET` | **Server-only secret** | yes (for maintenance) | random, >= 16 chars | Bearer / `x-maintenance-secret` for `/api/maintenance/process`. Empty or < 16 chars disables the endpoint (503). |
| `CRON_SECRET` | **Server-only**, read by Vercel only (not by the app) | only if using Vercel Cron | **same value as `MAINTENANCE_SECRET`** | Vercel sends it as `Authorization: Bearer <CRON_SECRET>` on cron invocations. Use letters/numbers/base64url — no line breaks or leading/trailing spaces. |

Rules:

- `astro.config.mjs` declares exactly 23 names (3 public + 20 server-only) as `astro:env` fields. `PUBLIC_*` are `context: 'client', access: 'public'`; everything else is `context: 'server', access: 'secret'` — all server variables are typed `secret` in the schema, so they are read at runtime on the server and are never inlined into client bundles. `CRON_SECRET` is not in the schema because the app never reads it; Vercel does.
- `R2_ACCOUNT_ID` **or** `R2_ENDPOINT` is required, plus `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. If they are missing, file routes answer `503 STORAGE_UNAVAILABLE` while the rest of the app keeps working.
- `PUBLIC_SUPABASE_URL` and `PUBLIC_SUPABASE_ANON_KEY` are required by the env schema; `PUBLIC_SUPABASE_URL` must be a valid URL. `SUPABASE_SERVICE_ROLE_KEY` and `INVITE_TOKEN_SECRET` (>= 32 chars) are required server secrets.
- Generate secrets (run twice, use one value per variable):
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  ```
  Use different values for `INVITE_TOKEN_SECRET` and `MAINTENANCE_SECRET`; do not reuse production values.

### 4.2 Variables that must **not** be set on Vercel

| Variable | Why not |
| --- | --- |
| `R2_ENDPOINT=http://127.0.0.1:19000`, `R2_FORCE_PATH_STYLE=true`, `R2_REGION=us-east-1`, `R2_ACCESS_KEY_ID=together-local-s3`, `R2_SECRET_ACCESS_KEY=together-local-s3-secret`, `MAINTENANCE_SECRET=together-local-maintenance-secret-change-me` | Local emulator values (present in the git-ignored local `.env`). Setting any of them on Vercel breaks or weakens staging. |
| `DATABASE_URL`, `LOCAL_DB_URL`, `TOGETHER_STACK_DIR`, `SUPABASE_DB_PASSWORD`, `SUPABASE_ACCESS_TOKEN` | Test/local tooling only (`scripts/dev-stack`, `scripts/db-tests`). The deployed app never opens a Postgres connection directly — it uses Supabase's HTTPS APIs. |
| `VERCEL_SUPPORT_LARGE_REQUEST_BODY`, `VERCEL_SUPPORT_LARGE_FUNCTIONS` | Not needed: JSON bodies are capped at 16 KiB and the function bundle is ~28 MB uncompressed (limit 250 MB). |
| Anything prefixed `PUBLIC_` that is actually secret | `PUBLIC_*` is shipped to browsers. There are only three legitimate public variables. |

---

## 5. Vercel project settings

- [ ] **Import** the GitHub repo as a new Vercel project (or link the existing one). Framework preset: **Astro** (detected).
- [ ] **Root Directory**: repository root `./`.
- [ ] **Build Command**: `npm run build` (`astro check && astro build`). Output is produced by `@astrojs/vercel` into `.vercel/output` — do **not** set an Output Directory override.
- [ ] **Install Command**: default (`npm install`; `package-lock.json` is committed).
- [ ] **Node.js Version**: `26.x` (adapter 12 defaults to `nodejs26.x`; 22.x and 24.x are also supported by the adapter — keep the project setting and local Node consistent). The built function currently declares `"runtime": "nodejs26.x"` in `.vc-config.json`.
- [ ] **Fluid compute**: ON (default for new projects). `maxDuration: 300` in `astro.config.mjs` is within the Fluid limits: Hobby max 300s, Pro max 800s (default 300s on Fluid for every plan). If Fluid is disabled on the project, the plan's non-Fluid duration cap applies; lower `maxDuration` to match before deploying or the build/deploy can reject the value.
- [ ] **Function Region**: pick the region closest to the **staging Supabase project** (Project Settings → Functions → Region, or `regions` in `vercel.json`). Vercel's default is `iad1` (Washington, D.C.). The region does not change R2 URLs (R2 is reached over Cloudflare's network from the function), but it directly affects DB/auth latency for every page and API call, and R2 latency for ZIP downloads.
- [ ] **Deployment Protection**: on a dedicated staging project (production deployment), Standard Protection leaves the production domain reachable while protecting generated/preview URLs. If you use preview deployments as staging, either send the protection-bypass header from automation or keep automated smoke tests signed in as Vercel users. Avoid "All Deployments" protection if Vercel Cron should call maintenance (cron targets production domains; verify the first run in the Schedules tab).
- [ ] **Git**: Production Branch = staging branch (Option A) or main with Preview scope (Option B).
- [ ] **Environment Variables**: enter all values from §4.1 before the first build. `PUBLIC_*` must be present at build time.
- [ ] **Schedules / Cron Jobs**: `vercel.json` in the repo root registers:
  ```json
  {
    "$schema": "https://openapi.vercel.sh/vercel.json",
    "crons": [{ "path": "/api/maintenance/process", "schedule": "0 3 * * *" }]
  }
  ```
  - `0 3 * * *` = daily at 03:00 UTC. **Works on Hobby** (once per day minimum; Hobby may fire any time within the 03:00 UTC hour) and on Pro.
  - For Pro/Enterprise staging where hourly cleanup is wanted, change the schedule to `0 * * * *` (Pro allows once per minute; 100 cron jobs per project).
  - Vercel Cron sends `GET` to the path with `Authorization: Bearer <CRON_SECRET>` (only when `CRON_SECRET` is set in the project environment). The endpoint returns `401 MAINTENANCE_UNAUTHORIZED` if the header does not match `MAINTENANCE_SECRET`, and `503 MAINTENANCE_UNAUTHORIZED` if `MAINTENANCE_SECRET` is unset/short. **Set `CRON_SECRET` and `MAINTENANCE_SECRET` to the same value.**
  - Cron Jobs are marked "legacy" by Vercel in favour of Schedules but the `vercel.json` `crons` syntax remains the supported way to register them. After deploying, confirm the job appears under **Observability → Schedules → Cron Jobs** and that one invocation returns 200 with a JSON summary in its logs.
  - Cron invocations are best-effort and may be missed or duplicated; the maintenance pass is idempotent by design (expiry is state-based, jobs are claimed, stale claims are re-queued).
  - If `npm run build` is run locally (not `vercel build`), `.vercel/output/config.json` will not contain the `crons` array; Vercel merges `vercel.json` at deploy time. To inspect the merged output locally: `npx vercel build` (requires a linked project and `vercel pull`), then check `.vercel/output/config.json` for `crons`.

---

## 6. Maintenance without Vercel Cron (previews, Hobby alternatives, local schedulers)

Use any scheduler that can send an authenticated HTTPS `GET`/`POST`:

```bash
curl -sS -X GET "https://<staging-origin>/api/maintenance/process" \
  -H "Authorization: Bearer $MAINTENANCE_SECRET"
# preview with protection enabled: add
#   -H "x-vercel-protection-bypass: $VERCEL_AUTOMATION_BYPASS_SECRET"
# expect 200 and:
# {"data":{"expiredFiles":0,"abandonedUploads":0,"requeuedJobs":0,"reconciledFiles":0,
#          "jobs":{"done":0,"pending":0,"failed":0,"skipped":0},"finishedAt":"..."}}
```

- Keep `MAINTENANCE_SECRET` only in the scheduler's secret store; never put it in a URL query string or commit it.
- A daily external schedule is enough for staging; hourly is better for production. A GitHub Actions `schedule` workflow (repository secret `MAINTENANCE_SECRET`, optional `VERCEL_AUTOMATION_BYPASS_SECRET`) is a simple option, but remember GitHub disables scheduled workflows after 60 days of repository inactivity.
- Without any scheduler, expired files and abandoned upload sessions stay in the database (and unfinished multipart uploads stay in R2 until the bucket lifecycle rule aborts them after 1 day); pending deletion jobs are only retried on demand.

---

## 7. Post-deploy smoke tests (staging)

Run these against the staging URL after the first successful deployment. None of them have been executed by this workspace's audit.

**Platform basics**

- [ ] `GET /api/health` → `200 {"data":{"status":"ok","database":"ok",...}}`. `503`/`degraded` means Supabase URL/key/database is wrong in that environment.
- [ ] `GET /` renders the landing page with HTTPS assets; `/login` and `/signup` load.
- [ ] Sign up with a real inbox → receive the confirm email → link opens the staging origin (not localhost) → land on `/dashboard` → session survives a reload and a second browser after sign-in.
- [ ] Wrong password is rejected; forgot password → reset email → new password works, old one does not.
- [ ] Google sign-in works (if enabled in §2.4); otherwise confirm it fails gracefully and note it as not configured.
- [ ] Create a room → invitation link starts with `https://<staging-origin>/join?invite=...` → open in a private window with a second account → preview → join.

**Files against real R2 (the items never exercised locally)**

- [ ] Upload a small file (picker) and a second file (drag-and-drop). Both appear in Shared Files with progress; no CORS error in the browser console.
- [ ] Upload a file larger than `FILES_MULTIPART_THRESHOLD_BYTES` (e.g. 20 MiB). It completes; the downloaded copy is byte-identical (compare a checksum).
- [ ] Start a large upload, interrupt the network (devtools offline) until the row shows interruption, restore, reload the page, and use **Active uploads → Continue** by re-selecting the same file. Only missing parts are sent; upload completes.
- [ ] Preview an image, a PDF, an audio file, a video and a text file. Upload an `.html` and an `.svg`; both must be offered only as downloads (never rendered) and download as `application/octet-stream`.
- [ ] Download a single file from a second browser/device signed in as another member; then close the uploader's browser and download again. Confirm the browser receives an R2 presigned URL (no app-proxied bytes for single-file downloads) and that the URL expires.
- [ ] Select several files → **Download ZIP** → archive opens and every entry matches the originals. Time a larger ZIP (e.g. several 20 MiB files) and watch for `504 FUNCTION_INVOCATION_TIMEOUT` at 300s.
- [ ] Check the R2 bucket directly: objects exist only under `rooms/<roomId>/<fileId>`; the bucket is not publicly reachable (open an unsigned object URL in a private window → 403/404 from R2). Confirm presigned URLs contain `X-Amz-Expires` and `X-Amz-Signature` and no permanent URL is exposed anywhere in the UI or API responses.
- [ ] Delete a file as the uploader and another as the room owner. Confirm it disappears from the listing, the object is gone from the R2 bucket, and `public.file_deletion_jobs` shows a `done` row with `attempts >= 1`.
- [ ] As a third account that is not a member: `GET /api/files/<ready-file-id>/download` → `404 FILE_NOT_FOUND`; `POST /api/rooms/<room-id>/files/zip` → `404 ROOM_NOT_FOUND`; the room page shows "not yours to open" with no Shared Files section.
- [ ] Quota/limit: set a tiny room quota via Edit room and try uploading above it → `413 QUOTA_EXCEEDED`; upload a name with path characters and confirm it is sanitized; upload a duplicate name and confirm the `(1)` suffix.
- [ ] **Maintenance:** open **Observability → Schedules → Cron Jobs → View Logs** and confirm the scheduled invocation returned `200` with a JSON summary. Or call it manually as in §6 and confirm `200`; without the bearer token confirm `401`. Set one file's `expires_at` into the past in SQL, run maintenance, then confirm the file is gone from the bucket, its row is `deleted`, and the job is `done`.
- [ ] **Abandoned upload:** start a multipart upload, never finish it, and wait **24 hours** plus a maintenance run (the reaper's cutoff is hard-coded to 24h regardless of `FILES_SESSION_TTL_HOURS`); confirm the session row is aborted and the multipart upload is gone from R2 (bucket → Manage multipart uploads / `ListMultipartUploads`).

**Logs and secrets**

- [ ] Vercel runtime logs for the smoke tests contain no `service_role` key, R2 secret, `MAINTENANCE_SECRET`/`CRON_SECRET`, `INVITE_TOKEN_SECRET`, or signed URL query strings. (The app only logs action names and error messages, never env values, headers or tokens — see [SECURITY.md §6](SECURITY.md). Logging must still be checked on the real platform because Vercel adds its own request metadata.)
- [ ] In the browser devtools, search the loaded JS bundles and network responses for `service_role`, `R2_SECRET_ACCESS_KEY`, `MAINTENANCE_SECRET`, `r2.cloudflarestorage.com` credentials, and `127.0.0.1` — none should appear. `PUBLIC_SUPABASE_URL`, the anon key and `PUBLIC_SITE_URL` are expected to appear (they are public).
- [ ] Confirm the deployment's **Function** `maxDuration` shows 300 (`vercel inspect <deployment-url> --json` → `timeout`) and the runtime is a supported Node version.

---

## 8. Vercel platform limits vs. the TOGETHER architecture

Measured/inspected on this repo and from Vercel's documentation (December 2026); live behaviour on Vercel has **not** been measured here.

| Limit | Current value | Impact on TOGETHER | Action / architectural note |
| --- | --- | --- | --- |
| Function max duration | Set to **300s** in `astro.config.mjs` (Hobby max 300s with Fluid; Pro max 800s; default 300s with Fluid). | **Multipart uploads are unaffected** — bytes go browser → R2 with presigned URLs; the function only signs URLs, verifies parts and completes the upload. **ZIP downloads and the maintenance pass are bounded by this.** | Fine for staging-sized archives. A ZIP that takes longer than 300s (large total size × slow client) is terminated with `504`. For production with large archives on Pro, raise `maxDuration` toward 800 and/or change the ZIP architecture (e.g. smaller per-request archive limits or client-side ZIP from signed single-file URLs). Not changed here — Phase 2 scope is frozen. |
| Request body size | 4.5 MB default; 20 MiB opt-in (Public Beta, Pro, 4 GB memory) | File bytes never come through a function. JSON API bodies are capped at 16 KiB by `readJsonBody`. | No change needed. |
| Response body size | 4.5 MB for non-streamed responses; **streamed responses are exempt** (`supportsResponseStreaming: true` is set by the adapter). | Single-file downloads are `302` redirects to R2. ZIP responses are streamed (`Readable.toWeb`), so the 4.5 MB cap does not apply; duration does. | No change needed. Watch for proxy buffering/timeouts only if you place another proxy in front. |
| Function bundle size | 250 MB uncompressed (5 GB large-function beta) | Current function: ~28.4 MB uncompressed, ~1 MB static. | Plenty of headroom. Keep an eye on it if heavy dependencies are added later. |
| Cron jobs | Vercel Cron (legacy). Hobby: 100 jobs, **once per day minimum**; Pro/Enterprise: 100 jobs, once per minute. **Runs only on production deployments.** No automatic retry; delivery is best-effort and can duplicate. | Committed `vercel.json`: daily `0 3 * * *` (Hobby-safe). Hourly cleanup on Pro: `0 * * * *`. Previews get no cron. | Maintenance is idempotent (state-based expiry, claimed jobs, stale-claim requeue after 10 min), so missed/duplicate runs are safe. On previews, use an external scheduler (§6) or accept manual runs. |
| Regions | Single region by default (`iad1`); Pro can set multiple regions. | Every page/API call, and every ZIP object read, goes from the function to Supabase/R2. | Set the project region nearest the staging Supabase project. |
| Fluid compute / concurrency | On by default; 2 GB/1 vCPU Hobby, up to 4 GB/2 vCPU Pro; 1,024 file descriptors shared per instance. | ZIP streaming opens one R2 object stream at a time (lazy entries); no file-descriptor pressure. `maxDuration: 300` assumes Fluid. | Ensure Fluid is on; if it is disabled, lower `maxDuration` to the plan cap. |
| Timeout for build (`astro check` + build) | A few minutes; build machine is Vercel's. | Local build took ~2 minutes mostly in bundling. | No issue expected. `PUBLIC_*` must be set for the build. |

**Architectural bottom line:** multipart uploads are fully compatible with Vercel's limits because no file bytes traverse the function. Large ZIP downloads are compatible only within the 300s function duration (and function egress/CPU cost): acceptable for staging and modest archives, but a production library with very large multi-file ZIPs will need the duration raised on Pro, a tighter ZIP size cap, or client-side archive assembly from signed URLs. Those are production decisions, not part of this staging preparation.

---

## 9. Rollback and cleanup

- Vercel: promote the previous deployment (Instant Rollback) or disconnect the staging branch. Cron definitions follow the deployment; the previous deployment's `CRON_SECRET` snapshot is restored with it.
- Supabase: the four migrations have **no down migrations** and are forward-only. To reset staging, create a fresh staging project and re-apply them; do not drop tables in a shared database.
- R2: deleting the staging bucket removes all staging objects; multipart uploads left incomplete are aborted by the lifecycle rule after one day. Deleting rows in Postgres does not delete R2 objects — use the app's delete flow or the maintenance pass so `file_deletion_jobs` drives storage cleanup.
- Never point a staging Vercel project at the production Supabase project or production R2 bucket "just for a quick test".
