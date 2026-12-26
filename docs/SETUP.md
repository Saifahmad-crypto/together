# Setup guide — Supabase, Auth, email, OAuth and deployment

This guide takes you from an empty Supabase project to a running TOGETHER deployment. Everything here uses Supabase's hosted services; if you only want to run the app and tests locally without an account, see [LOCAL-TESTING.md](LOCAL-TESTING.md) instead.

---

## 1. Create the Supabase project

1. Sign in at <https://supabase.com/dashboard> and create a project (choose a region close to your users and keep the generated database password somewhere safe).
2. Open **Project Settings → API** (or **Project Settings → API Keys**) and note:
   - **Project URL** → `PUBLIC_SUPABASE_URL`
   - **anon / publishable key** → `PUBLIC_SUPABASE_ANON_KEY`
   - **service_role key** → `SUPABASE_SERVICE_ROLE_KEY` (**server-only secret**)

> **Key formats.** TOGETHER uses the classic JWT-based `anon` and `service_role` keys because the server-side client must send a `service_role`-claim JWT to PostgREST and the Auth Admin API. If your project only shows the newer `sb_publishable_…` / `sb_secret_…` keys, open the **Legacy API keys** tab and use those (or enable them) — and never put the `service_role` / `sb_secret_…` value anywhere except server environment variables.

3. Copy the environment template and fill it in:

   ```bash
   cp .env.example .env
   ```

   ```ini
   PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
   PUBLIC_SUPABASE_ANON_KEY=<anon key>
   PUBLIC_SITE_URL=http://localhost:4321        # your canonical origin, no trailing slash
   SUPABASE_SERVICE_ROLE_KEY=<service_role key>
   INVITE_TOKEN_SECRET=<at least 32 random characters>
   ```

   Generate the invite secret with:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   `PUBLIC_SITE_URL` is used when building invitation links (`<PUBLIC_SITE_URL>/join?invite=…`). If you leave it empty, the origin of the incoming request is used instead — convenient for Vercel preview deployments. For local development set it to `http://localhost:4321`.

   Keep `INVITE_TOKEN_SECRET` stable across deploys. Changing it immediately invalidates every invitation link that has been shared (room codes keep working).

---

## 2. Apply the database migrations

The migrations are plain SQL and run in order:

| File | What it creates |
| --- | --- |
| `supabase/migrations/20261225000100_schema.sql` | Tables (`profiles`, `rooms`, `room_members`, `room_invitations`, `room_activity`, `rate_limits`), constraints, indexes, triggers, profile-creation trigger on `auth.users`, and the `consume_rate_limit`, `claim_room_invitation`, `release_room_invitation_use` functions. |
| `supabase/migrations/20261225000200_rls.sql` | Row Level Security policies, least-privilege grants for `anon` / `authenticated` / `service_role`, and `execute` revokes on privileged functions. |
| `supabase/migrations/20261226000100_phase2_files_schema.sql` | Phase 2 tables (`files`, `upload_sessions`, `file_downloads`, `file_deletion_jobs`), foreign keys, check constraints, indexes, quota override columns (`profiles.storage_quota_bytes`, `rooms.storage_quota_bytes`), the `files` AFTER DELETE cleanup-job trigger, and the `service_role`-only RPCs `reserve_upload`, `complete_upload_record`, `get_storage_usage`, `expire_files`, `abort_expired_upload_sessions`. No binary data is stored in Postgres. |
| `supabase/migrations/20261226000200_phase2_rls.sql` | Phase 2 Row Level Security: forced RLS on the four file tables, read-only membership-scoped grants for `authenticated`, no access to `file_deletion_jobs`, and function `execute` revokes so the RPCs are callable only by `service_role`. |

### Option A — Supabase CLI (recommended)

```bash
supabase login
supabase link --project-ref <project-ref>
supabase db push          # applies everything in supabase/migrations in filename order
```

### Option B — SQL editor

Open **SQL Editor** in the dashboard, paste the full contents of each file in this order and run it: `20261225000100_schema.sql`, `20261225000200_rls.sql`, `20261226000100_phase2_files_schema.sql`, `20261226000200_phase2_rls.sql`.

> All four files are plain forward migrations (they use `create table` / `create index` / `create trigger`, not `if not exists`) and there are no down migrations. Run each one **once, in order, on a fresh project**; running the same file twice will fail with "already exists". To re-apply locally on the bundled test stack, use `node scripts/dev-stack/stack.mjs reset`, which drops and recreates the schemas first. With the Supabase CLI, `supabase db push` records applied migrations and won't re-run them; to change the schema later, add a new dated migration file.

### Verify

The repository ships a self-checking RLS & integrity suite. Against the linked remote database:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_test.sql
```

It runs inside a transaction that is rolled back, so it leaves no data behind, and prints `ALL RLS & INTEGRITY TESTS PASSED` when every assertion holds. (Against the local test stack, `npm run test:db` does the same.)

> The Phase 2 migration creates the file tables, policies and RPCs. Realtime chat, messaging and presence are intentionally not part of Phase 2; future phases must ship their own migrations, authorization and RLS tests.

---

## 3. Configure Supabase Auth

### 3.1 URL configuration

In **Authentication → URL Configuration**:

- **Site URL**: `http://localhost:4321` for local development (change to your production origin when deployed).
- **Redirect URLs** — add every origin you will use, with the callback path:
  - `http://localhost:4321/auth/callback`
  - `http://localhost:4321/auth/callback?next=*` — Supabase matches the path; adding the plain URL is what matters
  - `https://<your-production-domain>/auth/callback`
  - preview URLs such as `https://*-<team>.vercel.app/auth/callback` if you use Vercel previews

All email links and OAuth flows land on `/auth/callback`, which finishes the sign-in and then redirects to a sanitised same-origin `next` path.

### 3.2 Email templates

TOGETHER's callback understands both link styles, but the **token-hash style is required** so that a link works even when opened in a different browser from the one that started the flow:

| Link style | Callback handling |
| --- | --- |
| `{{ .ConfirmationURL }}` (GoTrue default) | arrives as `?code=…` → `exchangeCodeForSession` (PKCE; only works in the same browser) |
| `{{ .TokenHash }}` (recommended below) | arrives as `?token_hash=…&type=…` → `verifyOtp` (works in any browser) |

In **Authentication → Email Templates**, use these values:

**Confirm signup**

```html
<h2>Confirm your email for TOGETHER</h2>
<p>Welcome to TOGETHER. Confirm this address to finish setting up your account.</p>
<p><a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=signup&next=%2Fdashboard">Confirm my email</a></p>
<p>If you didn't create an account, you can ignore this email.</p>
```

**Reset password**

```html
<h2>Reset your TOGETHER password</h2>
<p>Someone asked to reset the password for this account. If that was you, choose a new password below.</p>
<p><a href="{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=recovery&next=%2Freset-password">Choose a new password</a></p>
<p>This link works once and expires shortly. If you didn't ask for this, you can ignore this email.</p>
```

Notes:

- Both links include `next`. The confirm link sends the verified visitor to `/dashboard`; the recovery link sends them to `/reset-password` with a session, where they choose a new password. The callback never redirects to auth pages or to off-site URLs.
- Make sure **Site URL** matches your app origin (e.g. `https://together.example.com`), because `{{ .SiteURL }}` is used in the templates. On localhost it is `http://localhost:4321`.
- GoTrue only keeps one valid one-time token per user and type, so requesting a new verification or reset email supersedes the previous link — this is expected.
- The app resends verification emails from its own "check your inbox" screen (`supabase.auth.resend`) and sends reset emails from "Forgot password" (`resetPasswordForEmail`), both with `emailRedirectTo` pointing at `/auth/callback?next=…`.

**Custom SMTP.** Supabase's built-in email service is heavily rate-limited and meant for development. Before going live, configure **Project Settings → Authentication → SMTP Settings** with your own provider (Resend, Postmark, SES, …) and a verified sender address.

### 3.3 Email/password provider

In **Authentication → Providers → Email**, make sure Email is enabled and **Confirm email** is on (the default). TOGETHER requires a verified email before joining email-locked invitations, and shows a "Verify your email address" banner until the address is confirmed.

Password rules: 8–72 characters with at least one letter and one number (enforced in the UI and by the server route). Sign-up collects a `display_name` in user metadata; a database trigger copies it into `public.profiles`.

### 3.4 Google OAuth

1. In the [Google Cloud Console](https://console.cloud.google.com/):
   - Create (or pick) a project and configure the **OAuth consent screen** (External; app name, support email, developer contact; add scopes `email`, `profile`, `openid`; add test users while the app is in testing).
   - Go to **Credentials → Create credentials → OAuth client ID → Web application**.
   - **Authorised JavaScript origins**: your app origins, e.g. `http://localhost:4321` and `https://together.example.com`.
   - **Authorised redirect URI** (this one points at Supabase, not at the app):
     `https://<project-ref>.supabase.co/auth/v1/callback`
   - Save and copy the **Client ID** and **Client secret**.
2. In Supabase: **Authentication → Providers → Google** → enable it, paste the Client ID and Client secret, save.
3. Leave the Google provider's "Skip nonce checks" off. No extra redirect URLs are needed on the Google side for other origins: every OAuth sign-in returns to Supabase's `/auth/v1/callback` and Supabase then redirects to the `redirectTo` our button supplies, which is `<app origin>/auth/callback?next=…`.

How it works in the app: the "Continue with Google" button calls `supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: <origin>/auth/callback?next=/dashboard, queryParams: { prompt: 'select_account' } } })`. Supabase returns to `/auth/callback?code=…`, the callback exchanges the code for a session (http-only cookies via `@supabase/ssr`), and the database trigger creates the profile using the Google name/avatar metadata. Google-only accounts have no password; Settings offers "Set a password" so they can also sign in with email.

### 3.5 Sessions and security settings

- **JWT expiry**: the default (1 hour) with refresh-token rotation works well with the SSR cookie client; each request in middleware calls `supabase.auth.getUser()`, which refreshes expired access tokens and persists the rotated cookies.
- **Refresh token reuse interval** and **time-box**: defaults are fine.
- **Leaked password protection**: enable it (HaveIBeenPwned check) for stronger password hygiene.
- Do **not** disable email confirmations for production.

---

## 4. Configure Cloudflare R2 (Phase 2 file storage)

TOGETHER stores file bytes only in a **private Cloudflare R2 bucket**, reached through the S3-compatible API from server code. Postgres stores file metadata and history only (never binary data). The browser uploads/downloads directly to/from R2 using short-lived presigned URLs, so the bucket must allow your app origins via CORS.

### 4.1 Create the private bucket

1. Sign in to the [Cloudflare dashboard](https://dash.cloudflare.com/) and open **R2 Object Storage**.
2. **Create bucket** - e.g. `together-files` (this becomes `R2_BUCKET`). Choose a location hint close to your users.
3. Keep **Public access disabled**. Do **not** enable the `r2.dev` public subdomain or attach a public custom domain for this bucket. TOGETHER never exposes permanent object URLs; everyone downloads through the server-issued, short-lived presigned URLs.
4. Note your **Account ID** (R2 overview / dashboard URL) - this becomes `R2_ACCOUNT_ID`.

### 4.2 Create a scoped API token

1. In R2, open **Manage R2 API Tokens -> Create API token**.
2. Permission: **Object Read & Write**. Limit the token to the `together-files` bucket (do not grant access to all buckets), and set a TTL/rotation policy that suits you.
3. Save the **Access Key ID** -> `R2_ACCESS_KEY_ID`, **Secret Access Key** -> `R2_SECRET_ACCESS_KEY`, and the Account ID -> `R2_ACCOUNT_ID`.
4. Leave `R2_ENDPOINT` empty and `R2_FORCE_PATH_STYLE=false` for Cloudflare (the server derives `https://<account-id>.r2.cloudflarestorage.com` and uses `R2_REGION=auto`).

These values are server-only secrets (`astro:env/server`, `access: 'secret'`). They are never sent to the browser.

### 4.3 Bucket CORS policy

The upload engine uses `XMLHttpRequest` to `PUT` straight to presigned URLs and reads the response `ETag` to report completed parts; previews load media via `GET`. In the bucket's **Settings -> CORS Policy**, add a policy like this (replace the origins with every origin that serves the app - local, preview and production):

```json
[
  {
    "AllowedOrigins": [
      "http://localhost:4321",
      "https://your-domain.example"
    ],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["Content-Type", "Range"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Content-Disposition"],
    "MaxAgeSeconds": 3600
  }
]
```

Notes:

- `ETag` **must** be exposed, otherwise the browser cannot read the ETag of each uploaded part and multipart completion cannot be reported.
- `Content-Type` must be allowed for single-shot uploads (the browser sends the file's MIME type; the presigned URL is signed with that same `Content-Type`).
- Vercel preview deployments have changing origins; either add a wildcard pattern for your preview domain or restrict file actions to stable origins.
- Signed query parameters do not need to be listed in `AllowedHeaders`.

### 4.4 Lifecycle rule (backstop for abandoned multipart uploads)

TOGETHER's maintenance pass aborts abandoned multipart uploads itself (see 4.6), but add a bucket lifecycle rule as a safety net in case the scheduler stops:

- R2 bucket -> **Settings -> Object Lifecycle Rules -> Add rule**.
- Scope: the whole bucket.
- Action: **Abort incomplete multipart uploads** after **1 day**.

Do not add a lifecycle rule that deletes completed objects; file expiry is managed by the app (files are flagged expired and removed through `file_deletion_jobs`, so Postgres and R2 stay consistent). If you want a hard bucket-level backstop for very old objects, choose a window longer than `FILES_DEFAULT_EXPIRY_DAYS` plus your maintenance interval and accept that it may leave metadata rows behind to be reconciled.

### 4.5 Environment variables

Add these to `.env` (local) or Vercel Project Settings (production):

```ini
R2_ACCOUNT_ID=<cloudflare account id>
R2_ACCESS_KEY_ID=<R2 API token access key id>
R2_SECRET_ACCESS_KEY=<R2 API token secret>
R2_BUCKET=together-files
R2_ENDPOINT=
R2_REGION=auto
R2_FORCE_PATH_STYLE=false

# Optional tuning (defaults shown)
FILES_MAX_FILE_SIZE_BYTES=104857600
FILES_MULTIPART_THRESHOLD_BYTES=8388608
FILES_MULTIPART_PART_SIZE_BYTES=8388608
FILES_ACCOUNT_QUOTA_BYTES=1073741824
FILES_ROOM_QUOTA_BYTES=536870912
FILES_UPLOAD_URL_TTL_SECONDS=900
FILES_DOWNLOAD_URL_TTL_SECONDS=120
FILES_PREVIEW_URL_TTL_SECONDS=300
FILES_SESSION_TTL_HOURS=24
FILES_DEFAULT_EXPIRY_DAYS=30

MAINTENANCE_SECRET=<long random secret, >= 16 chars>
```

- **Upload configuration:** `FILES_MAX_FILE_SIZE_BYTES` caps one file; `FILES_MULTIPART_THRESHOLD_BYTES` switches files to multipart; `FILES_MULTIPART_PART_SIZE_BYTES` sets the part size (clamped to at least 5 MiB, as S3/R2 require for every part except the last). `FILES_SESSION_TTL_HOURS` controls how long an unfinished upload can be resumed. URL TTLs are clamped server-side (upload 30-3600 s, download/preview 15-900 s).
- **Quota configuration:** `FILES_ACCOUNT_QUOTA_BYTES` and `FILES_ROOM_QUOTA_BYTES` are the defaults. A room **owner** can override the room quota per room in **Edit room -> Storage quota (MB)** (leaving it empty resets to the server default). A per-account override can be set by an administrator:
  ```sql
  update public.profiles set storage_quota_bytes = 2147483648 where id = '<user uuid>';
  ```
  In-progress upload reservations count against quota until completed, cancelled or reaped.
- **Expiry:** `FILES_DEFAULT_EXPIRY_DAYS` sets each new file's `expires_at` (0 = no expiry). Expired files are hidden immediately and return `410 FILE_EXPIRED`; the maintenance pass removes them from storage. Per-file expiry can also be adjusted in SQL for testing or custom retention.
- If the R2 variables are missing, file routes return `503 STORAGE_UNAVAILABLE`; the rest of the app keeps working.

### 4.6 Schedule the maintenance pass

`GET|POST /api/maintenance/process` requires `Authorization: Bearer <MAINTENANCE_SECRET>` (or `x-maintenance-secret`). Each call:

1. expires files past `expires_at` (enqueues deletion jobs),
2. aborts upload sessions past their expiry (aborts R2 multipart uploads and removes unfinished rows),
3. reconciles `deletion_pending` files that have no active deletion job,
4. re-queues stale `processing` deletion jobs (claimed > 10 minutes ago),
5. processes due `file_deletion_jobs` (deletes R2 objects, marks rows `deleted`, retries with attempts/`run_after`).

It returns a JSON summary `{ expiredFiles, abandonedUploads, requeuedJobs, reconciledFiles, jobs: { done, pending, failed, skipped }, finishedAt }` and is idempotent. If `MAINTENANCE_SECRET` is empty or shorter than 16 characters the endpoint returns `503 MAINTENANCE_UNAUTHORIZED`.

**Vercel Cron:** the repository ships a root `vercel.json` that schedules `GET /api/maintenance/process` **daily at 03:00 UTC** (`0 3 * * *`). That is the most frequent schedule Vercel Hobby allows - Hobby accounts reject hourly expressions at deploy time. On Pro/Enterprise (or with an external scheduler) you can change it to hourly (`0 * * * *`). Vercel Cron only runs on **production** deployments, never on previews. Set `CRON_SECRET` equal to `MAINTENANCE_SECRET` in the project's environment variables (Vercel sends `Authorization: Bearer $CRON_SECRET` automatically; characters must be header-safe, e.g. base64url).

Any external scheduler can call the endpoint with the same bearer token. The endpoint takes the maintenance secret; normal user session cookies are not accepted. It is not reachable without the secret. See [STAGING.md](STAGING.md) for the full staging checklist (separate staging project vs preview, CRON_SECRET rotation, protection bypass for preview URLs).

### 4.7 Verify locally

Run:

```bash
npm run test:db   # includes Phase 2 RLS + RPC + cascade + cleanup-job assertions
npx playwright test tests/e2e/files.spec.ts
```

The end-to-end suite drives the real AWS SDK against a local S3-compatible emulator (not R2) with the same code path, presigned URLs and bucket layout. Before relying on real R2 in production, do the smoke test in 6.1.

---

## 5. Run locally

```bash
npm install
npm run dev
```

Open <http://localhost:4321>, sign up with a real address (or a plus-addressed inbox) you can receive mail on, click the link in the email, and you land on the dashboard.

Useful checks:

```bash
npm run check     # astro check (types + templates)
npm run build     # production build → .vercel/output
```

---

## 6. Deploy to Vercel

TOGETHER uses `@astrojs/vercel` with `output: 'server'`, so every page and API route runs on demand on Vercel's Node.js runtime (Fluid compute / serverless functions). For a first staged rollout, follow the complete, exact-name checklist in **[STAGING.md](STAGING.md)**; the summary below is the quick path.

1. Push the repository to GitHub/GitLab/Bitbucket and **Import Project** in Vercel. The framework preset is detected as Astro; keep the defaults:
   - Install command: `npm install`
   - Build command: `npm run build`
   - Output: handled by the adapter (`.vercel/output`)
2. Under **Settings → Environment Variables**, add for Production (and Preview if you want previews to work):
   - `PUBLIC_SUPABASE_URL`
   - `PUBLIC_SUPABASE_ANON_KEY`
   - `PUBLIC_SITE_URL` = `https://<your-domain>` (leave unset on previews so invitation links use the preview origin)
   - `SUPABASE_SERVICE_ROLE_KEY` (mark as sensitive)
   - `INVITE_TOKEN_SECRET` (mark as sensitive; keep it identical across environments if invitation links should survive a redeploy — they always survive restarts as long as the secret is unchanged)
   - `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (mark as sensitive), `R2_REGION=auto`; leave `R2_ENDPOINT` empty and `R2_FORCE_PATH_STYLE=false` for Cloudflare R2
   - `MAINTENANCE_SECRET` (mark as sensitive) and, if you use Vercel Cron, `CRON_SECRET` with the same value
   - Optional: `FILES_*` limits/quota/TTL overrides (see 4.5) and `FILES_DEFAULT_EXPIRY_DAYS`
   - The exact 24-variable table with scopes and defaults is in [STAGING.md §4](STAGING.md#4-environment-variables--exact-names-and-where-they-belong).
3. Back in Supabase: add `https://<your-domain>/auth/callback` to **Authentication → URL Configuration → Redirect URLs** and update the **Site URL** to `https://<your-domain>` (this also updates the `{{ .SiteURL }}` used in email templates). Add the production origin to the Google OAuth client's **Authorised JavaScript origins**.
4. Back in Cloudflare R2: add the production origin to the bucket's **CORS policy** (`AllowedOrigins`, see 4.3), and confirm the lifecycle rule from 4.4 is active.
5. Deploy. `maxDuration` is set to 300 seconds in `astro.config.mjs` (Hobby maximum with Fluid compute; Pro allows up to 800). Ordinary API routes finish in well under a second; multipart uploads go directly between the browser and R2 so large files never run through the function. ZIP downloads stream through a function (one R2 object at a time, up to 100 files) and are bounded by `maxDuration` and the 100-file limit - for very large archives raise `maxDuration` on Pro or download files individually. Live Vercel timeout/size behaviour for very large ZIPs has not been exercised in this environment.
6. The root `vercel.json` registers the daily maintenance cron (`0 3 * * *`, Hobby-safe; change to `0 * * * *` on Pro). If you prefer an external scheduler, call `/api/maintenance/process` with `Authorization: Bearer <MAINTENANCE_SECRET>` instead; Vercel Cron only runs on production deployments, not previews. Verify one scheduled run succeeds in **Observability -> Schedules -> Cron Jobs -> View Logs**.
7. Set `PUBLIC_SITE_URL` correctly before sharing invitations — links are derived from it at read time by the owner's browser session (the server returns fully-formed URLs built from `PUBLIC_SITE_URL` or the request origin).

### 6.1 Post-deploy smoke test

On the deployed URL:

1. Sign up with email → confirm → land on the dashboard.
2. Sign out, sign in with "Continue with Google".
3. Create a room → copy the invitation link → open it in a private window with a second account → preview → join.
4. Settings → change display name and theme → reload → still applied.
5. Forgot password → reset link → new password works, old one doesn't.
6. Sign out of all devices → another browser's session is rejected on its next request.
7. **Files against real R2:**
   - In the room, upload a small file with the picker and a second file by drag-and-drop. Both appear in Shared Files and show progress while uploading.
   - Upload a file larger than `FILES_MULTIPART_THRESHOLD_BYTES` (e.g. 20 MiB). Confirm it completes and downloads byte-identical.
   - Start a large upload, interrupt the network (browser devtools offline) until the row shows an interruption, restore the network, reload the page, and use **Active uploads → Continue** by re-selecting the same file. Confirm it resumes and completes.
   - Preview an image, a PDF, an audio file, a video and a text file; upload an `.html` file and confirm it is only offered as a download (never rendered).
   - Download one file and a multi-file ZIP from a second browser signed in as another member, then close the uploader's browser and download again - it must still work.
   - Delete a file as its uploader and as the room owner; confirm the object is gone from the R2 bucket (list `rooms/<roomId>/` in the dashboard) and a `file_deletion_jobs` row is `done` in Postgres.
   - Call `GET /api/maintenance/process` with the bearer secret from a terminal/Vercel Cron and confirm `{ "expiredFiles": ..., "jobs": { "failed": 0, ... } }`. Set a file's `expires_at` in the past in SQL and confirm the next pass removes it from the bucket and marks it `deleted`.
   - Confirm `GET /api/files/<id>/download` from a non-member account returns `404`, and that a non-member cannot see the Shared Files section.

---

## 7. Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| Sign-up succeeds but no email arrives | Supabase's built-in SMTP is rate-limited and can be delayed/blocked. Check **Logs → Auth**, wait for the limit window, or configure custom SMTP. |
| Email link goes to `localhost` in production | **Site URL** in Supabase is still `http://localhost:4321`, or the templates use `{{ .SiteURL }}` with the wrong value. Update Site URL (and the templates if you hard-coded an origin). |
| Email link opens the app but shows "link invalid or expired" | The link was already used, the token was superseded by a newer email, or the template still uses `{{ .ConfirmationURL }}` (PKCE `code`) and was opened in a different browser. Switch the templates to the `token_hash` form above. |
| Google sign-in returns `redirect_uri_mismatch` | Authorised redirect URI in Google Cloud must be exactly `https://<project-ref>.supabase.co/auth/v1/callback`. |
| Google sign-in returns to the app with "link-invalid" | `<origin>/auth/callback` is missing from Supabase **Redirect URLs**. |
| Invitation links say `localhost` after deploying | `PUBLIC_SITE_URL` is not set for that Vercel environment; set it to the production origin and redeploy. |
| 500 from API routes mentioning `SUPABASE_SERVICE_ROLE_KEY` | The service-role key is missing/misnamed in that environment. |
| `astro check` complains about `INVITE_TOKEN_SECRET` length | The secret must be at least 32 characters. |
| Someone rotated `INVITE_TOKEN_SECRET` | Existing invitation links stop working (by design). Room codes and membership keep working; create new links. |
| File uploads fail with `503 STORAGE_UNAVAILABLE` | R2 credentials are missing in that environment: set `R2_ACCOUNT_ID` (or `R2_ENDPOINT`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET`. |
| Browser upload fails immediately with a CORS/network error | Add the app origin to the R2 bucket CORS policy with `PUT` in `AllowedMethods`, `Content-Type` in `AllowedHeaders` and `ETag` in `ExposeHeaders` (see 4.3). |
| Multipart upload gets stuck at "completing" or parts are reported missing | The browser could not read part ETags - expose `ETag` in the R2 CORS policy. Parts are verified against `ListParts` server-side, so a hidden ETag makes every report fail. |
| `SignatureDoesNotMatch` from R2 | Check `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`, leave `R2_REGION=auto`, and make sure `R2_ENDPOINT` is empty when using `R2_ACCOUNT_ID`. |
| Uploads rejected with `413 QUOTA_EXCEEDED` | The room or account quota is full. Delete files, ask the owner to raise the room quota in Edit room, or raise `FILES_ROOM_QUOTA_BYTES` / `FILES_ACCOUNT_QUOTA_BYTES` (or a profile's `storage_quota_bytes`). |
| Deleted files still appear in the R2 bucket | Check `public.file_deletion_jobs` for `pending`/`failed` rows and call `/api/maintenance/process` with the maintenance secret. R2 outages or a wrong bucket name leave jobs pending for retry. |
| Maintenance endpoint returns `401 MAINTENANCE_UNAUTHORIZED` or `503` | Send `Authorization: Bearer <MAINTENANCE_SECRET>` (or `x-maintenance-secret`). If it returns 503, `MAINTENANCE_SECRET` is empty or shorter than 16 characters. For Vercel Cron, set `CRON_SECRET` to the same value. |
| Expired files or abandoned uploads are never cleaned up | No scheduler is calling `/api/maintenance/process`. Add the Vercel Cron / external scheduler from 4.6 and confirm it uses the maintenance secret. |
