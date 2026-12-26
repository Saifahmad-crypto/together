# Local testing — the bundled Postgres + PostgREST + auth-emulator + S3-emulator stack

TOGETHER's end-to-end tests run against the **real application UI, real PostgreSQL 16 and real PostgREST**, plus a small **local auth emulator** that stands in for Supabase Auth (GoTrue) because the hosted service cannot run inside CI or on a machine without Docker, and a **local S3-compatible storage emulator** that stands in for Cloudflare R2 (Phase 2 files) because real R2 credentials are not available in tests.

> ⚠️ **The auth emulator is a test harness, not production authentication.** It implements only the slice of the GoTrue HTTP API that the app uses, stores passwords with scrypt, issues HS256 JWTs signed with a fixed local test secret, and writes "emails" to a database outbox instead of sending them. It must never be deployed or pointed at by a real environment. Before release, smoke-test against a hosted Supabase project as described in [SETUP.md](SETUP.md).

> ⚠️ **The S3 emulator is a test harness, not Cloudflare R2.** `scripts/dev-stack/s3-emulator.mjs` wraps `s3rver` (a disk-backed S3 server) with the few operations s3rver lacks (`ListParts`, `AbortMultipartUpload`, bucket CORS). The app talks to it through the real AWS SDK and real presigned URLs, so URL signing, multipart upload/resume, object cleanup and bucket layout are exercised — but the emulator does **not** verify SigV4 signatures or expiry the way R2 does, and it is not a security boundary. It is for local development and tests only; never point a production environment at it.

---

## What runs

| Component | Port | Notes |
| --- | --- | --- |
| PostgreSQL 16.4 | `5499` | Local cluster in `<stack-dir>/pgdata`; database `together`; trust auth (local only). |
| PostgREST | `54323` | Serves the `public` schema with `anon` / `authenticated` / `service_role` JWT roles — this is what enforces RLS in tests exactly like Supabase's API gateway. |
| Auth emulator (`scripts/dev-stack/auth-emulator.mjs`) | `54324` | Node HTTP server modelling the Supabase Auth API slice listed below. |
| Gateway proxy (`scripts/dev-stack/proxy.mjs`) | `54321` | What `PUBLIC_SUPABASE_URL` points at: `/auth/v1/*` → emulator, `/rest/v1/*` → PostgREST. |
| S3 emulator (`scripts/dev-stack/s3-emulator.mjs`) | `19000` (public), `19001` (internal) | What `R2_ENDPOINT` points at for local file tests. `s3rver` backing store in `<stack-dir>/s3-data`; bucket `together-files`; keys `together-local-s3` / `together-local-s3-secret`. |
| Astro dev server | `4321` | Started by `npm run dev` (or by Playwright's `webServer`). |

### Auth emulator API slice

- `POST /auth/v1/signup` (email/password, writes a `signup` email to the outbox; duplicate emails are rejected; no session until verified)
- `POST /auth/v1/token?grant_type=password|refresh_token`
- `POST /auth/v1/logout?scope=local|global` (global revokes every session of the user)
- `GET /auth/v1/user`, `PUT /auth/v1/user` (password change / metadata)
- `POST /auth/v1/recover`, `POST /auth/v1/resend`, `POST /auth/v1/verify` (one-time action tokens; issuing a new token of the same type supersedes older ones)
- `GET /auth/v1/admin/users/:id`, `DELETE /auth/v1/admin/users/:id` (service-role only — used by account deletion)
- Test-only endpoints: `GET|DELETE /auth/v1/__test/outbox` (read/clear "sent" emails), `POST /auth/v1/__test/reset` (truncate users, outbox and rate limits).

Emails are represented by the same `token_hash`-style action links the real email templates produce (see [SETUP.md §3.2](SETUP.md#32-email-templates)), so `/auth/callback` is exercised in its real form.

**Not modelled:** OAuth providers (Google), real SMTP delivery, MFA, identity linking, email change, rate limits inside GoTrue itself (the app's own Postgres rate limiter is real and is tested), and GoTrue's exact error wording in every edge case.

### S3 emulator API slice

The emulator is started by `stack.mjs` with the same bucket name and credentials as `.env` (`R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`). It speaks enough of the S3 API for the app's storage adapter:

- `PutObject`, `GetObject`, `HeadObject`, `DeleteObject`, `CreateMultipartUpload`, `UploadPart`, `CompleteMultipartUpload`
- `ListParts` (server-side verification of reported multipart parts), `AbortMultipartUpload` (cancel + abandoned-upload cleanup), `ListMultipartUploads`
- Bucket CORS headers so browsers can `PUT` directly to presigned URLs
- Diagnostics: `GET http://127.0.0.1:19000/__health` and `GET http://127.0.0.1:19000/__admin/uploads` (lists in-progress multipart uploads with their `key`; tests use this to prove abandoned uploads are aborted)

**Not modelled:** SigV4 signature/expiry enforcement (unsigned requests succeed against the emulator, unlike real R2), R2 lifecycle rules, R2's exact XML error wording, per-object size limits, and real network latency. The E2E tests therefore assert that the app *issues* short-lived signed URLs but do not use the emulator to prove signature rejection — that is a real-R2 smoke-test item (see [SETUP.md §6.1](SETUP.md#61-post-deploy-smoke-test)).

---

## One-time setup

Requirements: **Node.js 22+** (developed on v26), npm, and — for the browser tests — Playwright's Chromium (`npx playwright install chromium`). The stack binaries are Windows x64 executables (`pg_ctl.exe`, `postgrest.exe`); on macOS/Linux either adapt `scripts/dev-stack/stack.mjs` (paths for `pg_ctl` / `postgrest`) or test against a hosted Supabase project.

The stack keeps its binaries and database **outside the repository** in a stack directory:

- Environment variable `TOGETHER_STACK_DIR`, default `<os temp>/opencode/sb-local` (on this machine `C:\Users\saif4\AppData\Local\Temp\opencode\sb-local`).

Expected layout:

```
<stack-dir>/
  bin/
    pg/pgsql/bin/{initdb,pg_ctl,postgres,psql,createdb}.exe   # PostgreSQL 16.4 Windows x64 binaries
    postgrest/postgrest.exe                                    # PostgREST Windows x64 binary (v12+)
  pgdata/                                                      # cluster created by initdb
  s3-data/                                                     # S3 emulator bucket store (cleared by up/reset)
  logs/                                                        # postgrest.log, auth-emulator.log, s3-emulator.log, proxy.log, …
  stack.json                                                   # PIDs of the running services
```

1. Download the PostgreSQL 16.x Windows x64 binaries zip (from EnterpriseDB) and the PostgREST Windows x64 release zip (github.com/PostgREST/postgrest/releases), extract so that `pgsql\bin\*.exe` sits under `<stack-dir>\bin\pg\pgsql\bin\` and `postgrest.exe` under `<stack-dir>\bin\postgrest\`.
2. Initialise the cluster and create the database (PowerShell):

   ```powershell
   $stack = "$env:TEMP\opencode\sb-local"
   $pg = "$stack\bin\pg\pgsql\bin"
   & "$pg\initdb.exe" -D "$stack\pgdata" -U postgres -A trust -E UTF8 --locale=C
   & "$pg\pg_ctl.exe" -D "$stack\pgdata" -l "$stack\postgres.log" -o "-p 5499" start
   & "$pg\createdb.exe" -h 127.0.0.1 -p 5499 -U postgres together
   ```

3. Configure `.env` for the stack (the committed-in-this-checkout local `.env` is already set up this way):

   ```ini
   PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
   PUBLIC_SUPABASE_ANON_KEY=<local anon JWT, role "anon", signed with the local test secret>
   SUPABASE_SERVICE_ROLE_KEY=<local service_role JWT, role "service_role", same secret>
   PUBLIC_SITE_URL=http://localhost:4321
   INVITE_TOKEN_SECRET=<any 32+ random characters>

   # Local S3-compatible storage emulator (stands in for Cloudflare R2)
   R2_ACCESS_KEY_ID=together-local-s3
   R2_SECRET_ACCESS_KEY=together-local-s3-secret
   R2_BUCKET=together-files
   R2_ENDPOINT=http://127.0.0.1:19000
   R2_REGION=us-east-1
   R2_FORCE_PATH_STYLE=true
   MAINTENANCE_SECRET=together-local-maintenance-secret-change-me
   ```

   `R2_ACCOUNT_ID` must be empty/absent locally (the custom `R2_ENDPOINT` is used instead). The local S3 emulator registers exactly the key pair above. The `FILES_*` variables are optional; defaults are listed in `.env.example`.

   The stack signs its JWTs with `LOCAL_JWT_SECRET` (default `together-local-dev-jwt-secret-change-me-0123456789`, override with the env var — never reuse it for anything real). Generate matching local keys with:

   ```bash
   node scripts/dev-stack/print-local-keys.mjs
   ```

   Copy the three printed lines into `.env` (the local keys in this checkout were generated the same way).

---

## Everyday commands

```bash
node scripts/dev-stack/stack.mjs status     # what is up
node scripts/dev-stack/stack.mjs up         # (re)start services, reset the database and clear emulator storage from scratch
node scripts/dev-stack/stack.mjs up --keep  # (re)start services, keep existing database and storage data (use after editing an emulator)
node scripts/dev-stack/stack.mjs reset      # drop + re-apply bootstrap.sql, all migrations, emulator schema; clear S3 data
node scripts/dev-stack/stack.mjs down       # stop PostgREST, auth emulator, S3 emulator and proxy (PostgreSQL stays up)
```

`up` / `reset` re-apply, in order: `scripts/dev-stack/bootstrap.sql` (emulates what Supabase provides: `anon`/`authenticated`/`service_role`/`authenticator` roles, the `auth` schema, `auth.users` and `auth.uid()` helpers), all `supabase/migrations/*.sql` sorted by filename (Phase 1 + Phase 2), and `scripts/dev-stack/emulator-schema.sql` (emulated sessions, refresh tokens, action tokens, outbox). `up`/`reset` also delete `<stack-dir>/s3-data` so every test run starts with an empty bucket. Logs are in `<stack-dir>/logs/` (including `s3-emulator.log`).

Then run the app:

```bash
npm run dev      # http://localhost:4321
```

You can "receive" emails through the test outbox, e.g. after signing up in the browser:

```bash
curl "http://127.0.0.1:54321/auth/v1/__test/outbox?email=you@example.com"
```

Each message has an `action_link` you can open in the browser.

---

## Running the tests

### Database suite (RLS + integrity, real PostgreSQL)

```bash
npm run test:db
# → ALL RLS & INTEGRITY TESTS PASSED
```

Runs `supabase/tests/rls_test.sql` via `scripts/db-tests/run.mjs` against `LOCAL_DB_URL` (default `postgres://postgres@127.0.0.1:5499/together`). Needs PostgreSQL running (the other services are not required). Everything happens in one transaction that is rolled back.

### End-to-end suite (Playwright)

```bash
npm run test:e2e
```

`pretest:e2e` runs `stack.mjs up`, which refreshes the database from the migrations, then Playwright runs every spec in `tests/e2e/` with one worker. The Playwright config starts `npm run dev` itself when nothing is listening on port 4321, and reuses a running dev server otherwise. To run a subset against an already-running stack (without wiping data):

```bash
npx playwright test tests/e2e/rooms.spec.ts --reporter=list
npx playwright test -g "sign out of all devices"
```

What the specs cover:

| Spec | Focus |
| --- | --- |
| `auth.spec.ts` | Landing page content + CTAs, branded 404, route protection redirects and JSON 401s, signup → email verification → session persistence → sign-out, duplicate signup, resend superseding older links, wrong-password/login/next-path/logout, forgot → reset → old password rejected, unknown-email reset does not leak, single-use link replay. |
| `rooms.spec.ts` | Create room from the UI dialog (`?new=1` deep link too), server-generated `XXXX-XXXX` code format, invitation link format + independent HMAC/SHA-256 verification against the database, QR/share dialog, members, owner edit, join by code (lower-case input, preview before join, invalid/unknown codes, already-member state), invite links (email-locked, single-use exhaustion, wrong account, revoke, revoked link refused), expired + tampered tokens, leave, delete with typed confirmation and full cascade, authorization for outsiders and members (404/403 matrix, no smuggling of roles/ids). |
| `settings-security.spec.ts` | Profile validation/save/persistence, avatar colour + https image URL, theme (light/dark/system, instant apply, profile sync, reload without flash, other device, sidebar toggle, guest local preference), change password, sign out of all devices (other browser sessions die), delete account (typed `DELETE`, cascade, owned rooms removed for members), unauthenticated API controls, rate limits (room-code preview 12/min, invite preview 20/min, `Retry-After`, per-user buckets persisted in Postgres), RLS through the public REST API with the anon key and signed-in user JWTs. |
| `responsive.spec.ts` | Landing, login, signup, forgot-password, dashboard (empty + populated), My Rooms, create dialog, join, room detail, share dialog and settings at **390×844 (phone), 820×1180 (tablet) and 1440×900 (desktop)** with a horizontal-overflow assertion on each; phone navigation (landing menu, app drawer, New room from the phone header, Escape to close); dark theme at desktop and phone widths. Screenshots are written to `test-results/screenshots/responsive/`. |
| `files.spec.ts` | Phase 2 end-to-end: (1) Shared Files manager — multi-file picker upload, duplicate filename (`notes (1).txt`), search, type filter, sorting, grid/list views, plain-text preview rendered as text (no HTML/SVG execution), image preview via short-lived signed URL, HTML never previewed inline and downloaded as an `application/octet-stream` attachment, download failure + Retry, history dialog, delete control; (2) large multipart upload (17 MiB, 3 parts) with an injected network failure on part 2, verified single-part persistence after a full page reload, Continue by re-selecting the file, only missing parts re-sent, byte-identical download, no dangling multipart upload in the emulator; (3) second device after the uploader goes offline — signed-URL download, member preview, ZIP (API + UI) inspected entry-by-entry, upload/download history, `download_count`, member/stranger/anonymous authorization matrix (404/403/401) and a non-member room page without Shared Files; (4) quotas/limits — room quota override via Edit room API + UI upload rejection, account quota override, size/name validation, uploader/owner/member delete rules, soft-delete row + `done` deletion job + object verified gone in the emulator, activity entries; (5) maintenance — `410 FILE_EXPIRED` before cleanup, abandoned multipart + single uploads, unauthorized maintenance calls rejected, authorized pass expires/aborts/deletes rows + emulator objects, `file_deletion_jobs` `done`, second pass idempotent. |

Notes:

- `globalSetup` (`tests/e2e/global-setup.ts`) checks the stack is reachable and wipes users, rooms, rate limits and the outbox before the run. `pretest:e2e` (`stack.mjs up`) additionally recreates the database from all migrations and clears the S3 emulator data directory.
- `files.spec.ts` talks to the S3 emulator directly for verification (`HeadObject` via the AWS SDK, `/__admin/uploads`, `/__health`) and uses `MAINTENANCE_SECRET` from `.env` (default local value `together-local-maintenance-secret-change-me`) to call the maintenance endpoint. It also uploads buffers of 17 MiB in the browser, so allow a few minutes for the spec.
- The S3 emulator does not validate presigned URL signatures; tests assert that URLs are freshly signed, time-limited and attachment-typed, but signature *rejection* must be smoke-tested against real R2 (see SETUP.md 6.1).
- Tests create unique accounts (`makeUser(prefix)` → `e2e+<prefix>-<random>@together.test`) and sign them in by opening the emulated verification link in a real browser context. React islands must be hydrated before typing; `gotoHydrated` / `waitForHydration` in `tests/e2e/helpers.ts` wait for Astro to finish hydrating.
- Rate limits are real: a single test that sends more than 12 room-code previews or 20 invitation previews from one account within a minute will (intentionally) receive `429`. Tests that deliberately exhaust a bucket delete their own rows from `public.rate_limits` afterwards so later tests keep their budgets.
- Failure screenshots go to the OS temp directory (`<temp>/opencode/together-e2e/artifacts`) rather than the repo, to avoid file-sync tools on Windows locking artefacts; the HTML report is written to `test-results/html`.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `The local test stack is not running at http://127.0.0.1:54321` | `node scripts/dev-stack/stack.mjs up` (or `up --keep` to keep existing data). If you started the stack from a terminal/background job that has since exited, its child processes may have been stopped — run `up --keep` again from a normal terminal. |
| `PostgreSQL binaries not found at …` | Set `TOGETHER_STACK_DIR` to your stack directory or create the layout above. |
| `PostgREST binary not found at …` | Same — download `postgrest.exe` into `<stack-dir>/bin/postgrest/`. |
| Tests time out waiting for hydration | The dev server is compiling or errored — check the terminal running `npm run dev`, or the Astro log if you started it in the background. |
| Elements disappear or clicks do nothing right after navigation | The React island had not hydrated yet; use `gotoHydrated` / `waitForHydration` (see `tests/e2e/helpers.ts`). |
| A test gets `429 RATE_LIMITED` unexpectedly | A previous run in the same minute used that account's budget. Re-run the full suite (`npm run test:e2e`), which resets the database, or clear `public.rate_limits`. |
| Changed the emulator and behaviour didn't change | Restart it with `node scripts/dev-stack/stack.mjs up --keep` (keeps data). |
| File tests fail with `503 STORAGE_UNAVAILABLE` or connection refused on `127.0.0.1:19000` | The S3 emulator is not running or `.env` is missing the local `R2_*` values. Run `node scripts/dev-stack/stack.mjs status`; if `s3 emulator` is down, `stack.mjs up --keep` (or `up`, which also clears old objects). Check `<stack-dir>/logs/s3-emulator.log`. |
| `files.spec.ts` fails with a stale active upload or unexpected `QUOTA_EXCEEDED` | `up --keep` preserved the database and bucket from an interrupted run. Use `node scripts/dev-stack/stack.mjs up` (or `npm run test:e2e`, whose pretest resets both the database and `s3-data`). |
| Maintenance test gets `401 MAINTENANCE_UNAUTHORIZED` | `.env`'s `MAINTENANCE_SECRET` differs from the one the test expects, or the dev server was started before the variable was added - restart `npm run dev` and set `MAINTENANCE_SECRET=together-local-maintenance-secret-change-me`. |
| `stack.mjs up` fails with `the database system is starting up` / connection refused on 5499 | After a crash or forced process kill PostgreSQL replays its WAL and can take a minute before accepting connections. Wait until `psql -h 127.0.0.1 -p 5499 -U postgres -d postgres -c "select 1"` succeeds, then rerun `stack.mjs up --keep`. Do not start a second PostgreSQL on the same data directory. |
| `EBUSY` / `EPERM` on files under `.astro` or test artifacts (Windows, OneDrive-synced folders) | Keep the repo out of OneDrive sync or pause sync while the dev server and tests run. |
