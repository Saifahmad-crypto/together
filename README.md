# TOGETHER - Everything, in one place.

**Phase 1: Foundation** + **Phase 2: Cloud File Sharing Engine.** TOGETHER gives your people one calm, private room. Create a room, share a code or an invitation link, and everyone lands in the same place - on any device. Inside every room, members can now upload, preview and download shared files backed by private Cloudflare R2 storage.

This repository contains the complete Phase 1 and Phase 2 product: a premium marketing site, email/password + Google authentication, a personal dashboard, private rooms with secure codes and invitation links (with QR sharing), room membership and roles, a Shared Files manager with a resumable multipart upload engine, browser-safe previews, single-file and ZIP downloads, upload/download history, configurable quotas, expiry + cleanup jobs, profile/theme/account settings, a hardened server API, Postgres migrations with Row Level Security, and an automated end-to-end test suite.

> **Scope.** Includes Phase 1 (Foundation), Phase 2 (Cloud File Sharing Engine), plus realtime room chat, notifications, and guest access.

---

## What's included

### Product - Phase 1

| Area | What you get |
| --- | --- |
| **Landing page** | Hero with Create / Join CTAs, "How it works", features, security section, footer. Fully responsive, light + dark, restrained motion. |
| **Authentication** | Email/password sign-up and sign-in, Google OAuth, email verification, forgot/reset password, persistent sessions (http-only cookies via SSR), protected routes. |
| **Dashboard** | Personal welcome, create / join shortcuts, **My Rooms**, recent rooms, recent activity, skeleton / empty / error states. |
| **Rooms** | Create with a name + optional description. The server generates an unpredictable, unique code (`XXXX-XXXX`, 8 characters from a 31-character unambiguous alphabet, ~8.5x10^11 combinations). The creator is the owner and rooms are private by default. Every room gets a signed invitation link + QR code. |
| **Joining** | By room code or invitation link (pasted or opened directly). A preview is shown **before** joining: room name, description, member count, owner, invitation details. Invalid, expired, revoked, exhausted, email-mismatched and unverified-account states each have a clear message. |
| **My Rooms** | Owned and joined rooms with role badges, member counts, code copy, open / edit / delete / leave, and typed confirmations for destructive actions. |
| **Invitation links** | Signed, expiring, optionally email-locked and single/multi-use links; QR + copy; per-link status (active / expired / exhausted / revoked); revoke at any time. The link token itself is never stored - only its SHA-256 hash. |
| **Settings** | Display name, avatar colour or `https://` image URL (no uploads), light/dark/system theme (synced to the profile), change password, sign out of all devices, and permanent account deletion behind a typed `DELETE` confirmation. |

### Product - Phase 2 (Shared Files)

| Area | What you get |
| --- | --- |
| **Shared Files section** | Mounted in every room. Shows filename, type, size, uploader and upload date, plus download and (where authorized) delete actions. Search, sort (name / size / date / type), file-type filters, list and grid views, and loading / empty / error states. |
| **Uploads** | Drag-and-drop or file picker; multiple files at once; per-file progress; pause/resume, cancel and retry; per-part retries; duplicate filenames get a `Name (1).ext` suffix; a renamed upload is reported clearly. |
| **Large & resumable uploads** | Files above the multipart threshold are uploaded in parts with presigned part URLs. Server-side upload sessions persist progress; after a network drop or full page reload the room shows an **Active uploads** resume panel, and continuing re-reads the session so only missing parts are sent. |
| **Upload queue UX** | Up to two uploads run concurrently. Queue rows show mode, status, bytes and part progress, with Retry / Pause / Resume / Continue / Cancel / Remove and clear error text. Completed rows hide themselves after a few seconds. |
| **Previews** | Short-lived signed inline URLs for raster images (PNG/JPEG/GIF/WebP/AVIF/BMP), PDF, audio, video and plain text. Text is rendered as text only; HTML, SVG, JavaScript and every other type show metadata + Download and are never rendered or executed inline. |
| **Downloads** | Single files (302 to a short-lived signed attachment URL, preserving the original filename) and multi-file ZIP archives streamed server-side. The UI shows download progress and offers Retry; downloads work for any member after the uploader goes offline. |
| **File management** | Delete by the uploader or the room owner; file expiry; retryable deletion jobs so Postgres and R2 cleanup are coordinated; upload history, download history, per-room and per-account storage usage, and configurable room / account quotas (room quota editable by the owner in Edit room). |
| **Maintenance** | Secret-protected `GET|POST /api/maintenance/process` expires old files, aborts abandoned upload sessions (including unfinished multipart uploads), reconciles pending deletions and retries due cleanup jobs. Ready for Vercel Cron or any scheduler. |

### Engineering

- **Astro 7** (SSR, `output: 'server'`) + **React 19** islands + **Tailwind CSS 4**.
- **Supabase**: Auth (GoTrue) for identity and Postgres for data. Two Supabase clients:
  - a **user-scoped cookie client** for auth calls and the visitor's own profile;
  - a **service-role client** used only on the server, only after `requireUser()` and explicit authorization checks.
- **Cloudflare R2 via the S3 API** (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, server-only). The bucket is private; credentials never reach the browser. Object keys are server-generated (`rooms/<roomId>/<fileId>`). Uploads and previews/downloads use short-lived presigned URLs for one specific object (or one multipart part).
- **RLS as defence in depth**: the anon key can read/write nothing directly; signed-in users can read only their own profile / rooms they belong to / files, upload sessions and download history of rooms they belong to, and update only their own profile. All privileged writes go through the server.
- **Node SSR backend**: every privileged operation is an Astro API route with strict Zod validation, consistent JSON envelopes, and authorization that never trusts the client.
- **Cloudflare Workers & Vercel adapters** for deployment (`@astrojs/cloudflare` by default, or `@astrojs/vercel` automatically when `VERCEL` is set).
- **Tests**:
  - `supabase/tests/rls_test.sql` - real Postgres RLS + integrity suite, including the Phase 2 schema, RPCs, cascade and cleanup-job assertions (run with `npm run test:db`).
  - `tests/e2e/*.spec.ts` - Playwright end-to-end tests against the real UI, real Postgres, real PostgREST and an S3-compatible local storage emulator (see [docs/LOCAL-TESTING.md](docs/LOCAL-TESTING.md)).

---

## Quick start

### Option A - hosted Supabase + Cloudflare R2 (the production-shaped setup)

Follow **[docs/SETUP.md](docs/SETUP.md)**. In short:

1. Create a Supabase project and apply all migrations in `supabase/migrations/` in filename order (SQL editor or `supabase db push`).
2. Create a private Cloudflare R2 bucket + API token, configure CORS and a lifecycle rule (all in SETUP.md section 4).
3. Copy `.env.example` -> `.env` and fill in the Supabase keys, `INVITE_TOKEN_SECRET`, R2 credentials, and a `MAINTENANCE_SECRET`.
4. Configure the Auth redirect URLs and email templates (all documented, copy-paste ready).
5. `npm install && npm run dev` -> http://localhost:4321.

### Option B - the bundled local test stack (no Docker, Supabase account or R2 account needed)

```bash
npm install
node scripts/dev-stack/stack.mjs up     # Postgres 16 + PostgREST + auth emulator + S3 emulator
npm run dev                             # http://localhost:4321
```

`.env` in this checkout already points at the local stack (including the S3 emulator on `http://127.0.0.1:19000`). See **[docs/LOCAL-TESTING.md](docs/LOCAL-TESTING.md)** for prerequisites, layout and exactly what the emulators do and do not model.

---

## Environment variables

| Name | Visibility | Required | Purpose |
| --- | --- | --- | --- |
| `PUBLIC_SUPABASE_URL` | public | yes | Supabase project URL (local stack: `http://127.0.0.1:54321`). |
| `PUBLIC_SUPABASE_ANON_KEY` | public | yes | Public anon / publishable key. Safe in the browser; RLS protects all data. |
| `PUBLIC_SITE_URL` | public | no | Canonical origin used to build invitation links (no trailing slash). When empty, the incoming request's origin is used. |
| `SUPABASE_SERVICE_ROLE_KEY` | **server secret** | yes | Bypasses RLS. Read only by server code via `astro:env/server`; never imported into client components or islands. |
| `INVITE_TOKEN_SECRET` | **server secret** | yes | >= 32 characters. HMAC key for invitation tokens. **Rotating it invalidates every existing invitation link.** |
| `R2_ACCOUNT_ID` | **server secret** | one of these | Cloudflare account id; the endpoint becomes `https://<id>.r2.cloudflarestorage.com`. Leave empty when `R2_ENDPOINT` is set (local emulator or another S3-compatible store). |
| `R2_ENDPOINT` | **server secret** | one of these | Explicit S3-compatible endpoint. Local stack: `http://127.0.0.1:19000`. Custom endpoints automatically use path-style URLs. |
| `R2_ACCESS_KEY_ID` | **server secret** | yes for files | R2 API token access key id (or local emulator key `together-local-s3`). |
| `R2_SECRET_ACCESS_KEY` | **server secret** | yes for files | R2 API token secret (or local emulator secret `together-local-s3-secret`). |
| `R2_BUCKET` | **server secret** | no | Private bucket name, default `together-files`. |
| `R2_REGION` | **server secret** | no | `auto` for Cloudflare R2 (default); the local emulator uses `us-east-1`. |
| `R2_FORCE_PATH_STYLE` | **server secret** | no | `false` for real R2 (default); forced on automatically for custom endpoints. |
| `FILES_MAX_FILE_SIZE_BYTES` | server config | no | Max single-file size, default `104857600` (100 MiB). |
| `FILES_MULTIPART_THRESHOLD_BYTES` | server config | no | Files larger than this use multipart, default `8388608` (8 MiB). |
| `FILES_MULTIPART_PART_SIZE_BYTES` | server config | no | Multipart part size, default `8388608` (clamped to >= 5 MiB for S3/R2). |
| `FILES_ACCOUNT_QUOTA_BYTES` | server config | no | Default per-account storage quota, default `1073741824` (1 GiB). |
| `FILES_ROOM_QUOTA_BYTES` | server config | no | Default per-room storage quota, default `536870912` (512 MiB). |
| `FILES_UPLOAD_URL_TTL_SECONDS` | server config | no | Upload URL lifetime, default `900` (15 min; 30..3600). |
| `FILES_DOWNLOAD_URL_TTL_SECONDS` | server config | no | Download URL lifetime, default `120` (2 min; 15..900). |
| `FILES_PREVIEW_URL_TTL_SECONDS` | server config | no | Preview URL lifetime, default `300` (5 min; 15..900). |
| `FILES_SESSION_TTL_HOURS` | server config | no | Resumable upload session lifetime from creation, default `24` (1..168). |
| `FILES_DEFAULT_EXPIRY_DAYS` | server config | no | Default file lifetime, default `30`; `0` disables automatic expiry. |
| `MAINTENANCE_SECRET` | **server secret** | for maintenance | >= 16 characters; bearer / `x-maintenance-secret` for `/api/maintenance/process`. Empty disables the endpoint (503). |

`.env` is git-ignored; `.env.example` contains placeholders only. On Vercel, add the same names under *Project -> Settings -> Environment Variables*. All `R2_*`, `FILES_*` and `MAINTENANCE_SECRET` values are `server` / `secret` in `astro.config.mjs` and are never bundled into client code.

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

---

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Astro dev server on http://localhost:4321. |
| `npm run build` | `astro check` (types/templates) then `astro build` -> Vercel Build Output API bundle in `.vercel/output` (deployed by Vercel; `@astrojs/vercel` does not emit a standalone `node entry.mjs`, so there is no `npm start`). |
| `npm run check` | `astro check` only. |
| `npm run test:db` | Runs `supabase/tests/rls_test.sql` against Postgres (`LOCAL_DB_URL`/`DATABASE_URL`, default local stack) inside a rolled-back transaction. |
| `npm run test:e2e` | Refreshes the local test stack (`pretest:e2e`), then runs the full Playwright suite (auth, rooms, settings/security, responsive, files). The Playwright config starts or reuses `npm run dev`. |
| `node scripts/dev-stack/stack.mjs status \| up [--keep] \| down \| reset` | Manage the local test stack (see docs/LOCAL-TESTING.md). |

---

## Cloudflare R2 setup (summary)

Full step-by-step instructions, CORS JSON, lifecycle rule and deployment notes are in **[docs/SETUP.md section 4](docs/SETUP.md#4-configure-cloudflare-r2-phase-2-file-storage)**. In short:

1. Create an R2 bucket (e.g. `together-files`). Keep **public access disabled**; TOGETHER never exposes permanent object URLs.
2. Create an **R2 API token** with Object Read & Write permission scoped to that bucket; save the Access Key ID and Secret Access Key as `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`, and set `R2_ACCOUNT_ID`.
3. Add a bucket **CORS policy** allowing your app origin(s) to `PUT` (single uploads send `Content-Type`), `GET` and `HEAD`, exposing the `ETag` header (the browser upload engine reads ETags to report completed parts).
4. Add a **lifecycle rule** to abort incomplete multipart uploads after a day, as a backstop to the app's own abandoned-upload cleanup.
5. Set `R2_BUCKET`, `FILES_*` and `MAINTENANCE_SECRET` as needed and schedule a periodic call to `/api/maintenance/process` (Vercel Cron or any scheduler).

The bucket is always private: downloads and previews are short-lived presigned URLs generated on the server only after room membership and file status are checked, and every cleanup path deletes the object through a retryable `file_deletion_jobs` row.

---

## Storage quotas, expiry and maintenance

- **Limits:** `FILES_MAX_FILE_SIZE_BYTES` is enforced at upload authorization (declared size) and again at completion (actual object size from `HeadObject`). `FILES_MULTIPART_THRESHOLD_BYTES` and part size control multipart behavior; R2 requires every part except the last to be >= 5 MiB.
- **Quotas:** Defaults come from `FILES_ACCOUNT_QUOTA_BYTES` and `FILES_ROOM_QUOTA_BYTES`. A **room owner** can set a per-room override in **Edit room -> Storage quota (MB)** (empty resets to the server default). Per-account overrides live in `public.profiles.storage_quota_bytes` (set by an administrator in SQL). Reservations from in-progress uploads count against both quotas until they complete, are cancelled, or are reaped as abandoned.
- **Expiry:** Uploads receive `expires_at = now() + FILES_DEFAULT_EXPIRY_DAYS` (no expiry when 0). Expired files disappear from listings and downloads return `410 FILE_EXPIRED`; the maintenance pass marks them `deleted` (reason `expired`) and queues storage cleanup.
- **Abandoned uploads:** Sessions older than `FILES_SESSION_TTL_HOURS` (24h minimum for the maintenance reaper) can no longer be resumed; maintenance aborts their multipart upload in R2, removes the unfinished row/session, and records an `upload_aborted` deletion job.
- **Deletion jobs:** Deleting a file marks it `deletion_pending`, enqueues a `file_deletion_jobs` row (trigger) and attempts immediate cleanup; on failure the job stays `pending` and the maintenance pass retries it. Deleting a room or account cascades rows and enqueues cleanup jobs for their objects; the maintenance pass drains them. Stale `processing` claims older than 10 minutes are re-queued, and `deletion_pending` files without an active job are reconciled.
- **Maintenance endpoint:** `GET` or `POST /api/maintenance/process` with `Authorization: Bearer <MAINTENANCE_SECRET>` or `x-maintenance-secret: <MAINTENANCE_SECRET>`. It returns `{ expiredFiles, abandonedUploads, requeuedJobs, reconciledFiles, jobs: { done, pending, failed, skipped }, finishedAt }`. The root `vercel.json` schedules it daily at 03:00 UTC (`{ "crons": [{ "path": "/api/maintenance/process", "schedule": "0 3 * * *" }] }`) - the most frequent schedule Vercel Hobby allows; change to `"0 * * * *"` on Pro/Enterprise. Configure `MAINTENANCE_SECRET` in the project first (Vercel sends `Authorization: Bearer $CRON_SECRET`; set `CRON_SECRET` to the same value, or call from your own scheduler). A missing/wrong bearer token returns `401 MAINTENANCE_UNAUTHORIZED`; an unset or too-short `MAINTENANCE_SECRET` returns `503 MAINTENANCE_UNAUTHORIZED`. Vercel Cron runs only on production deployments. See [docs/STAGING.md](docs/STAGING.md).

---

## Project structure

```
src/
  components/
    app/        Dashboard, rooms, join, room detail, settings, create-room dialog, shell.
    auth/       Login / signup / forgot / reset / verify forms, Google button
    files/      SharedFilesSection, FilePreviewDialog, FileHistoryDialog, FileTypeIcon
    landing/    Marketing sections (Astro + small React islands)
    ui/         Design system: Button, Field, Dialog, ConfirmDialog, Toast, Avatar, QR, feedback.
  layouts/      BaseLayout (theme bootstrap), AppLayout (authenticated shell)
  lib/
    files/      upload-engine.ts (browser XHR upload state machine), shared.ts (MIME policy, names, formatting)
    rooms/      codes + token crypto (server-only)
    server/     http helpers, auth guard, rate limiter, rooms/profiles services, files.ts (file engine), storage.ts (R2 S3 adapter), Supabase clients
    api-client, theme, auth-redirect, navigation, format, types, validation (client-side mirrors)
  middleware.ts Session validation, route protection, security headers
  pages/        Astro pages + /api routes + /auth/callback + /auth/signout
  styles/       Tailwind 4 theme tokens, base styles, utilities
supabase/
  migrations/   20261225000100_schema.sql, 20261225000200_rls.sql,
                20261226000100_phase2_files_schema.sql, 20261226000200_phase2_rls.sql
  tests/        rls_test.sql
tests/e2e/      Playwright specs + helpers
scripts/
  dev-stack/    Local Postgres + PostgREST + auth emulator + S3 emulator + gateway proxy (test-only)
  db-tests/     Runner for the RLS SQL suite
docs/           SETUP.md, STAGING.md, LOCAL-TESTING.md, SECURITY.md
```

---

## API surface

All endpoints live under `/api`, require an authenticated session (401 JSON otherwise) unless noted, validate input strictly and never trust client-supplied ownership, roles or ids. Errors use `{ "error": { "code", "message", "details"? } }`; successes use `{ "data": ... }` (downloads and ZIPs stream bytes).

### Phase 1

| Method & path | Purpose |
| --- | --- |
| `POST /api/rooms` | Create a room (owner = caller) + its first "Room link" invitation. Rate-limited per user. |
| `GET /api/rooms` | Caller's owned and joined rooms. |
| `POST /api/rooms/preview` | Preview a room by `{ code }` or `{ token }` without joining. Rate-limited per user and per IP. |
| `POST /api/rooms/join` | Join by `{ code }` or `{ token }`; idempotent for existing members. Rate-limited. |
| `GET /api/rooms/:id` | Room detail for members (members, invitations for the owner, activity, `storageQuotaBytes`). 404 for non-members. |
| `PATCH /api/rooms/:id` | Owner only: rename / change description / set `storageQuotaBytes` (number or `null` to reset). |
| `DELETE /api/rooms/:id` | Owner only: delete the room and everything in it (files and cleanup jobs included). |
| `POST /api/rooms/:id/leave` | Members only: leave. The owner must delete or transfer instead (409 `OWNER_CANNOT_LEAVE`). |
| `POST /api/rooms/:id/invitations` | Owner only: create an invitation (label, optional email lock, expiry, max uses). |
| `DELETE /api/invitations/:id` | Owner only: revoke an invitation. |
| `GET /api/dashboard` | Aggregated dashboard data for the caller. |
| `GET /api/profile`, `PATCH /api/profile` | Read / update the caller's own profile. |
| `POST /api/account/password` | Change password (requires the current password for email accounts). Rate-limited. |
| `POST /api/account/signout-all` | Revoke every session of the account. |
| `POST /api/account/delete` | Permanently delete the account (`{ "confirmation": "DELETE" }`); owned files are cleaned up via deletion jobs. |
| `GET /api/health` | Liveness probe. |
| `GET /auth/callback` | Email-link + OAuth landing point (`?code=` or `?token_hash=&type=`). Sanitises `next`. |
| `POST /auth/signout` | Form post used by the sidebar: sign out of this browser, redirect locally. |

### Phase 2 - files

| Method & path | Purpose |
| --- | --- |
| `GET /api/rooms/:id/files` | Members: ready, unexpired files (with `canDelete`, download counts, expiry), `usage` (room/account bytes + quotas), `config`, and the caller's resumable `activeUploads`. Query: `q`, `type`, `sort`, `order`. |
| `POST /api/rooms/:id/files/upload` | Members: authorize an upload (`{ fileName, sizeBytes }`). Server checks membership, quota, size and sanitizes the name, reserves a unique name, creates the `files` + `upload_sessions` rows, and returns either a single presigned PUT (`mode: "single"`) or multipart part URLs (`mode: "multipart"`). 413 `QUOTA_EXCEEDED` / `FILE_TOO_LARGE`. |
| `GET /api/upload-sessions/:id` | Uploader only: session state with verified parts and fresh presigned URLs (used to resume after pause/reload). 410 `UPLOAD_SESSION_EXPIRED`. |
| `POST /api/upload-sessions/:id/parts` | Uploader only: refresh presigned URLs for specific missing part numbers. |
| `POST /api/upload-sessions/:id/part-complete` | Uploader only: report a completed part; the server verifies it against storage's `ListParts` before recording it. |
| `POST /api/upload-sessions/:id/complete` | Uploader only: verify the real object (size, and for multipart complete the upload server-side), mark the file `ready`, record activity. Idempotent. |
| `DELETE /api/upload-sessions/:id` | Uploader only: cancel an upload, abort an in-progress multipart upload and enqueue cleanup. |
| `DELETE /api/files/:id` | Uploader or room owner only: delete a file (soft-delete `deletion_pending` -> `deleted`, retryable R2 cleanup). 403 `DELETE_FORBIDDEN` for other members; 404 for non-members. |
| `GET /api/files/:id/download` | Members: record download history and return `302` to a short-lived signed attachment URL with the original filename. 404 for non-members, 410 if expired. |
| `GET /api/files/:id/preview` | Members: metadata + `{ kind, url, expiresAt }` inline signed URL for safe types (image/PDF/audio/video/text); `preview: null` for everything else. |
| `POST /api/rooms/:id/files/zip` | Members: stream a ZIP of selected `fileIds` (up to 100) with unique entry names; records per-file ZIP downloads. |
| `GET /api/rooms/:id/history` | Members: recent uploads (including deleted/expired ones) and download history (single + ZIP), with uploader/downloader display names. |
| `GET\|POST /api/maintenance/process` | Secret-protected maintenance pass (see above). |

Upload invariants: object keys are generated server-side as `rooms/<roomId>/<fileId>`; the client never chooses a key or URL. Uploaders can only read/complete/abort their own upload sessions. Names are sanitized server-side (path traversal, control characters, Windows-forbidden characters and reserved names are stripped or replaced; empty names become `untitled`), duplicates are resolved atomically in Postgres (`Report (1).pdf`, `REPORT (2).PDF`). MIME type and category are derived from the extension allowlist in `src/lib/files/shared.ts`, not from the browser. Previews only cover safe types and are served inline with an explicit `Content-Type`; downloads and everything else are `attachment` (`text/plain` for text previews, `application/octet-stream` for unknown/unsafe types), so uploaded HTML/SVG/JS is never rendered or executed as the app origin.

Rate limits are persisted in Postgres (`public.rate_limits`, incremented by `consume_rate_limit`) so they hold across serverless instances: room-code preview 12/min/user and 60/min/IP; invitation-link preview 20/min/user and 90/min/IP; join 15/min/user and 60/min/IP; room creation 20/hour/user; invitation creation 60/hour/user; password change 10/15 min/user; file upload initiations 240/hour/user; upload session polls/part refreshes/part reports 2400/hour/user; deletions and upload aborts 240/hour/user; download/preview ticket issuance 1200/hour/user; file listing and history 1200/min/user. 429 responses include `Retry-After`.

---

## Database

Four forward-only migrations, applied in order:

1. **`20261225000100_schema.sql`** - tables `profiles`, `rooms`, `room_members`, `room_invitations`, `room_activity`, `rate_limits`, foreign keys with deliberate `on delete` behaviour, check constraints, unique indexes (normalised room code, one membership per room/user, invitation nonce + token hash), supporting indexes, `updated_at` triggers, a trigger creating a profile when an auth user is inserted, and the SECURITY DEFINER functions `consume_rate_limit`, `claim_room_invitation`, `release_room_invitation_use`.
2. **`20261225000200_rls.sql`** - enables RLS on every table, revokes broad privileges, grants the minimum, adds the matching policies, and locks down every function's `execute` privilege.
3. **`20261226000100_phase2_files_schema.sql`** - tables `files`, `upload_sessions`, `file_downloads`, `file_deletion_jobs`; status/category/deletion-reason checks; foreign keys with cascade/set-null rules; partial unique index for active filenames per room; expiry and deletion-tracking indexes; quota override columns (`profiles.storage_quota_bytes`, `rooms.storage_quota_bytes`); an `AFTER DELETE` trigger on `files` that enqueues a cleanup job (`upload_aborted` for unfinished uploads, `row_deleted` for cascades); and the `service_role`-only RPCs `reserve_upload`, `complete_upload_record`, `get_storage_usage`, `expire_files`, `abort_expired_upload_sessions`. No binary data is stored in Postgres.
4. **`20261226000200_phase2_rls.sql`** - enables/forces RLS on the four file tables, grants `authenticated` only `SELECT` on `files`, `upload_sessions`, `file_downloads` scoped to rooms they belong to (and own upload sessions only), denies all access to `file_deletion_jobs`, and revokes function execution from `public`/`anon`/`authenticated` so the RPCs are callable only by `service_role`.

Deleting a room cascades to its memberships, invitations, activity, files, upload sessions and download rows; cascade-removed file rows enqueue deletion jobs for the maintenance worker. Deleting an auth user cascades to their profile, owned rooms and memberships, and their uploads. Deleting an account through the app removes the auth user via the Admin API and then drains cleanup jobs.

The RLS suite (`supabase/tests/rls_test.sql`) impersonates `anon`, `authenticated` and `service_role` exactly like PostgREST (`SET LOCAL ROLE` + `request.jwt.claims`) and checks catalog invariants, anon denial, cross-user isolation, owner-only writes, invitation claiming semantics, rate-limit atomicity, cascade behaviour, Phase 2 file visibility (own rooms only), upload reservation/quotas/naming/idempotency, expiry + abandoned-upload sweeps and deletion-job enqueueing.

---

## Security summary

Full notes in [docs/SECURITY.md](docs/SECURITY.md). Highlights:

- The service-role key and all R2 / file / maintenance secrets are only read through `astro:env/server` in server modules; they are never passed to an island or `client:*` component.
- Every room/invitation/file/account operation runs `requireUser()` first and then authorizes on the server from session identity + database state. Request bodies are parsed with strict schemas; ids, roles, ownership, storage keys and URLs in a body are ignored or rejected.
- Non-members get `404 ROOM_NOT_FOUND` / `FILE_NOT_FOUND` (or `UPLOAD_NOT_FOUND`) and a generic "not yours to open" room page. Members get `403 DELETE_FORBIDDEN` / `NOT_ROOM_OWNER` where applicable. Product listings never reveal another member's email.
- The R2 bucket is private. Every upload/download/preview URL is a short-lived presigned URL scoped to one object (or one part); no permanent object URL or credential is ever sent to the browser. Signed upload URLs are only issued after membership, quota, size and name checks; completion never trusts client-reported sizes/ETags (multipart parts are verified against storage's `ListParts`, and final size/MIME against `HeadObject`).
- Uploaded content is untrusted: filenames are sanitized, duplicate names resolved server-side, only an extension allowlist produces previewable types, text is shown as text in `<pre>`, and HTML/SVG/JS are downloaded as `application/octet-stream` attachments. User-provided strings are rendered as text (React/Astro escaping, no `set:html`).
- Rate limiting uses the database, keyed per user and per client IP. File routes add per-user budgets for upload initiation, session polling, deletion and download/preview tickets.
- Database and storage deletion are coordinated through `file_deletion_jobs`: files are hidden immediately (`deletion_pending`), then the object is deleted with retries; the maintenance pass reconciles and retries pending work, so a transient R2 outage does not silently orphan objects.
- Sessions are http-only cookies set by the SSR client; middleware validates them with `auth.getUser()` on every request. Security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`) are applied in middleware; authenticated pages are `noindex`.
- Validation messages are safe to display; internal errors are logged server-side without secrets.

---

## Verification status

Verified in this development environment:

- `npm run build` (`astro check` + `astro build`) passes; the Vercel Build Output bundle is produced in `.vercel/output`.
- `npm run test:db` passes against real PostgreSQL 16 with all four migrations applied (`ALL RLS & INTEGRITY TESTS PASSED`).
- `npm run test:e2e` passes: **37/37** Playwright tests against the real UI, Postgres, PostgREST, the auth emulator and the S3 emulator - 32 Phase 1 tests (auth, rooms, settings/security, responsive) plus 5 Phase 2 tests in `tests/e2e/files.spec.ts` (multi-file upload, duplicate names, search/sort/filter/views, safe previews, download retry, history; a 17 MiB multipart upload resumed after an injected network failure and full page reload; second-device download after the uploader went offline, ZIP, and an authorization matrix for strangers/anon; quotas/limits, delete permissions and storage cleanup; and a maintenance pass that expires files, aborts abandoned uploads and drains deletion jobs).
- The local stack harness (Postgres + PostgREST + auth emulator + S3 emulator) is **test-only** and is not used in production; see the caveats below.

**Not exercised here** (no hosted Supabase project, Google OAuth client, Cloudflare R2 account or Vercel login was available in this environment):

- Hosted Supabase Auth (GoTrue) behaviour end-to-end, real email delivery, and the Google OAuth consent flow.
- Real Cloudflare R2 (the app was tested against the AWS SDK + real presigned URLs + a local S3-compatible emulator; R2's signature validation, CORS behaviour on the real edge and real lifecycle rules must be smoke-tested once credentials exist).
- A live Vercel deployment, Vercel Cron scheduling and serverless timeout/size behaviour for large uploads/ZIP streaming.

The application code paths for those are standard Supabase/Cloudflare/Vercel flows and are documented in [docs/SETUP.md](docs/SETUP.md); smoke-test them against the real services before release.

---

## Documentation

- [docs/SETUP.md](docs/SETUP.md) - Supabase project, migrations, Auth, email templates, OAuth, Cloudflare R2 bucket/token/CORS/lifecycle, quotas, maintenance scheduling and Vercel deployment.
- [docs/STAGING.md](docs/STAGING.md) - staging deployment checklist: blockers/traps, exact 24 env vars, Vercel/Supabase/R2 settings, Cron vs previews, real-service smoke tests and platform limits.
- [docs/LOCAL-TESTING.md](docs/LOCAL-TESTING.md) - the bundled Postgres/PostgREST/auth-emulator/S3-emulator stack and how to run every test locally.
- [docs/SECURITY.md](docs/SECURITY.md) - threat model notes, authorization matrix, secrets handling, file security, rate limits.
