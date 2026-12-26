# Security notes

This document describes how TOGETHER (Phase 1 accounts/rooms + Phase 2 cloud files) protects accounts, rooms and stored files, where the trust boundaries are, and what was verified. It is meant to be read alongside the code; each claim below maps to a specific file.

---

## 1. Secrets and trust boundaries

| Secret | Where it lives | Who can see it |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Server env only, read through `astro:env/server` in `src/lib/server/supabase.ts` (`createAdminClient()`). | Only server modules under `src/lib/server/**` and `src/pages/api/**` / page frontmatter. Never passed as a prop to a `client:*` island. |
| `INVITE_TOKEN_SECRET` | Server env only (`astro:env/server`, min length 32 enforced at startup). | Server modules only (`src/lib/server/rooms.ts` → `src/lib/rooms/tokens.ts`). |
| `R2_ACCOUNT_ID`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_REGION`, `R2_FORCE_PATH_STYLE` | Server env only (`astro:env/server`, `access: 'secret'`), read in `src/lib/server/storage.ts`. | Server storage adapter only (`src/lib/server/storage.ts`). Never sent to the browser; never embedded in a presigned URL (only the access key id appears inside the signed credential scope, which is normal for SigV4 and is not secret on its own). |
| `MAINTENANCE_SECRET` | Server env only (`astro:env/server`, `access: 'secret'`), read in `src/pages/api/maintenance/process.ts`. | Maintenance route only. Compared in constant time; at least 16 characters required or the route returns 503. |
| `CRON_SECRET` | Vercel project env only; never read by application code. Set to the same value as `MAINTENANCE_SECRET` so Vercel Cron sends it as `Authorization: Bearer <CRON_SECRET>`. | Vercel's scheduler only. Treat it as a secret and redeploy after rotating it. |
| `FILES_*` limits/quotas/TTLs | Server env only (`astro:env/server`, typed `secret`), read in `src/lib/server/storage.ts`. | Not secret in the credential sense, but never shipped to the browser. |
| `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY` | Public by design. | Shipped to the browser. The anon key can read/write nothing on its own — see §5. |
| User session | Supabase SSR auth cookies (`sb-<ref>-auth-token`, http-only when set by `/auth/callback`; the browser Supabase client may refresh it from JS). | The user's browser. Never logged. |

- `.env` is git-ignored; `.env.example` holds placeholders only.
- No secret is interpolated into an error message returned to a client. Unexpected errors are logged server-side and surfaced as a generic `INTERNAL_ERROR`.
- The **local test stack** (`scripts/dev-stack/`) uses fixed, public test secrets, a fake auth emulator and a local S3 emulator (`s3rver` wrapper, which does **not** verify SigV4 signatures or URL expiry). It is for development and tests only and must never receive real credentials or be exposed publicly.
- The R2 bucket is private. TOGETHER never creates public bucket URLs (`r2.dev` / custom domains) and never returns a permanent object URL: every upload, preview and download uses a freshly signed, short-lived, single-object (or single-part) URL with the response `Content-Disposition`/`Content-Type` fixed by the server where applicable. Object keys are generated server-side (`rooms/<roomId>/<fileId>`); the client cannot choose or influence the key.

Trust boundary: everything that arrives in an HTTP request is untrusted — including the `user` object's `user_metadata` (the display name is taken from the `public.profiles` row, not from metadata, once the profile exists) and every id, role or token in a body or query string.

---

## 2. Authentication

- Identity comes exclusively from `context.locals.user`, set in `src/middleware.ts` by calling `supabase.auth.getUser()` on **every** request. `getUser()` asks the Auth server to validate the JWT (not merely decode it), so revoked sessions and deleted users stop working immediately. This call also refreshes expired access tokens and persists rotated cookies.
- `requireUser(context)` in `src/lib/server/auth.ts` is the first statement of every API handler that needs a session; unauthenticated calls return `401 { error: { code: "UNAUTHENTICATED" } }` as JSON (API routes are never redirected to HTML by middleware).
- Protected pages (`/dashboard`, `/rooms`, `/rooms/:id`, `/join`, `/settings`, `/reset-password`) redirect to `/login?next=…` (303). `/reset-password` without a session redirects to `/forgot-password?notice=link-expired`.
- `next` parameters pass through `safeNextPath` (`src/lib/navigation.ts`): only same-origin paths starting with a single `/`, no `//`, no backslashes, no scheme, no control characters, no auth pages as destinations. The `/auth/signout` form action applies the same rule (`localRedirectTarget`).
- Email verification is required before login (`email_confirmed_at` checked by GoTrue). Session issuing happens only through Supabase Auth; the app never mints its own tokens.
- Password changes (`POST /api/account/password`) require the current password for email accounts, verified on a throwaway client so the active session is not disturbed. Rate-limited per user (10 per 15 minutes).
- "Sign out of all devices" calls `supabase.auth.signOut({ scope: 'global' })`, revoking every refresh session for the account; other browsers' cookies fail on their next request.
- Account deletion requires the literal confirmation `"DELETE"` in the body (Zod `z.literal`) and uses the Admin API (`admin.auth.admin.deleteUser`) to delete the auth user; database cascades remove the profile, the rooms the user owns (with memberships, invitations, activity, files, upload sessions and download history) and the user's memberships/files elsewhere. Cascade-removed file rows fire a trigger that enqueues `file_deletion_jobs`; the route then drains due jobs so R2 objects are deleted (failed jobs remain pending for the maintenance retry). The local session cookies are then cleared.
- OAuth state/PKCE is handled by `@supabase/ssr` and the `/auth/callback` route (`exchangeCodeForSession` for `?code=`, `verifyOtp` for `?token_hash=&type=`). The callback only accepts known OTP types and never redirects off-origin.

---

## 3. Authorization model

Roles in a room: **owner** (the creator, exactly one per room) and **member**. Membership is stored only in `public.room_members`; it is never inferred from a code, an invitation, a request body or `user_metadata`.

| Action | Unauthenticated | Signed in, not a member | Member | Owner |
| --- | --- | --- | --- | --- |
| Preview by valid code / link | 401 | allowed (limited fields) | allowed | allowed |
| Join by code / link | 401 | allowed if target valid | idempotent success, no new row | idempotent success |
| `GET /api/rooms/:id` | 401 | **404 `ROOM_NOT_FOUND`** | 200 (owner contact + code; **no** invitations, **no** emails) | 200 (plus invitations with status) |
| `PATCH /api/rooms/:id` | 401 | **403 `NOT_ROOM_OWNER`** | **403 `NOT_ROOM_OWNER`** | allowed |
| `DELETE /api/rooms/:id` | 401 | 403 | 403 | allowed |
| `POST /api/rooms/:id/invitations` | 401 | 403 | 403 | allowed |
| `DELETE /api/invitations/:id` | 401 | 403 | 403 | allowed (own room only) |
| `POST /api/rooms/:id/leave` | 401 | 404 | allowed | **409 `OWNER_CANNOT_LEAVE`** |
| Read/update own profile | 401 | own only | own only | own only |
| Dashboard / rooms list | 401 | own data only | own data only | own data only |
| `GET /api/rooms/:id/files`, `GET /api/rooms/:id/history` | 401 | **404 `ROOM_NOT_FOUND`** | 200 (ready files + room usage + **own** active uploads) | 200 |
| `POST /api/rooms/:id/files/upload` | 401 | **404 `ROOM_NOT_FOUND`** | allowed after quota/size/name checks (413 on quota/size) | allowed |
| `GET /api/upload-sessions/:id`, `POST …/parts`, `POST …/part-complete`, `POST …/complete`, `DELETE /api/upload-sessions/:id` | 401 | **404 `UPLOAD_NOT_FOUND`** | **404 `UPLOAD_NOT_FOUND`** unless caller is the session's uploader | uploader only; 404 for everyone else |
| `GET /api/files/:id/download`, `GET /api/files/:id/preview` | 401 | **404 `FILE_NOT_FOUND`** | 200 (stream / signed preview ticket); 410 if expired | 200 |
| `POST /api/rooms/:id/files/zip` | 401 | **404 `ROOM_NOT_FOUND`** | 200 for that room's ready files; non-room or non-ready ids inside an owned room → **404 `FILE_NOT_FOUND`** | 200 |
| `DELETE /api/files/:id` | 401 | 404 `FILE_NOT_FOUND` | **own uploads only**; someone else's file → **403 `DELETE_FORBIDDEN`** (no existence leak beyond a valid id they already hold) | any file in the room |
| `PATCH /api/rooms/:id` with `storageQuotaBytes` | 401 | 403 `NOT_ROOM_OWNER` | 403 `NOT_ROOM_OWNER` | allowed |
| `GET\|POST /api/maintenance/process` | 401 (`MAINTENANCE_UNAUTHORIZED`) | 401 (session cookies are not accepted) | 401 | 401 |

Notes:

- Owner-only checks read the room's `owner_id` from the database after loading the room (not from the request). A non-member who somehow knows a room UUID receives `403 NOT_ROOM_OWNER` for owner-only actions (they already hold the id) and `404` for member-only actions and room reads; the room page renders the same generic "This room isn't yours to open" view for any non-member, with no room data in the HTML. Outsiders never learn room names, descriptions, owners or even whether a UUID exists from `GET /api/rooms/:id` (always 404).
- Request schemas strip unknown keys (Zod default) and `joinTargetSchema` is `.strict()` and accepts exactly one of `code` or `token`, so attempting to smuggle `role`, `ownerId`, `userId` or `isOwner` in a request body has no effect (verified in `tests/e2e/rooms.spec.ts`).
- Invitation creation/revocation resolves the invitation's room and requires `room.owner_id === user.id`.
- Preview responses contain only what the visitor needs to decide: room name, description, member count, owner display name/avatar colour, whether the caller is already a member, and (for links) invitation metadata. Owner email, member emails, the room code, invite URLs and invitation ids/hashes are never included. The E2E suite asserts the owner's email is absent from member-visible HTML and API responses.
- Members and activity show display names and avatar colours only; email addresses are never shown to other members.
- File authorization is summarised in the table above and detailed in §4.1. Non-members cannot infer whether a file or upload session exists: download/preview/delete return the same `404 FILE_NOT_FOUND`, session routes return `404 UPLOAD_NOT_FOUND`, and listing/history/upload/zip return `404 ROOM_NOT_FOUND`.

---

## 4. Room codes and invitation tokens

Room codes (`src/lib/rooms/codes.ts`, `tokens.ts`):

- 8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (31 unambiguous symbols, no `0/O`, `1/I/L`), generated with `crypto.randomBytes` and rejection sampling so every character is uniformly distributed. ≈ 8.5 × 10¹¹ combinations. Displayed as `XXXX-XXXX`; input is normalised (case, spaces, dashes) before validation.
- Uniqueness is enforced by a unique index on the normalised code; creation retries on collision (astronomically unlikely).
- Codes are guessable in principle (that is the point of a shareable code), so lookups are rate-limited per account and per IP (§6) and a code only grants a *preview*; joining is an explicit, authenticated, logged action.

Invitation tokens (`src/lib/rooms/tokens.ts`, `src/lib/server/rooms.ts`):

- `token = base64url(HMAC-SHA256(INVITE_TOKEN_SECRET, "<invitation uuid>.<nonce>"))` — 43 characters, 256 bits. The nonce is 128 bits of `crypto.randomBytes`.
- The database stores `nonce` and `token_hash = sha256(token)` (hex) only. A leaked database dump does not yield usable invitation links. Tokens are re-derived server-side from the invitation id + nonce when the owner's session lists them, so rotating `INVITE_TOKEN_SECRET` immediately invalidates every existing link.
- Lookup is by a deterministic HMAC of the presented token (`token_hash`) — no scanning; comparing hashes is done by the database index. Unknown, malformed and tampered tokens yield the same `404 INVITE_INVALID`.
- Enforcement: `revoked_at`, `expires_at`, `max_uses` vs `use_count`, and optional `email` binding. The email lock requires a verified account whose email equals the invitation's email (case-insensitive) — otherwise `403 INVITE_EMAIL_MISMATCH` (with only a masked hint such as `p@example.com`) or `403 EMAIL_NOT_VERIFIED`.
- Use counting is atomic: `claim_room_invitation(p_invitation_id, p_user_id)` takes a row lock and increments `use_count` only if the invitation is still redeemable and the user is not already a member (existing members re-opening a link never consume a use). If the subsequent membership insert fails, `release_room_invitation_use` decrements it again. Both functions are `SECURITY DEFINER`, take the acting user id as a parameter, and are executable **only by `service_role`** — callers cannot pass someone else's id because the server passes the session user's id.
- Invitation status (`active` / `expired` / `exhausted` / `revoked`) is computed by the server; the UI never decides redeemability.

### 4.1 File storage security (Phase 2)

All file logic lives in `src/lib/server/files.ts` and `src/lib/server/storage.ts`; routes under `src/pages/api/**/files*` and `src/pages/api/upload-sessions/**` are thin wrappers that call `requireUser()` first. The browser-side upload engine (`src/lib/files/upload-engine.ts`) is untrusted and only ever receives per-object presigned URLs.

- **Upload authorization:** `POST /api/rooms/:id/files/upload` requires an authenticated session and current room membership, sanitizes the filename (`sanitizeFileName` strips path segments, control characters, Windows-reserved characters/names and trailing dots/spaces; empty names become `untitled`), derives MIME type/category from an **extension allowlist** (never from the browser), rejects invalid sizes and sizes over `FILES_MAX_FILE_SIZE_BYTES`, and atomically reserves quota + a deduplicated name in Postgres (`reserve_upload`, which locks the room/account usage rows and raises `QUOTA_EXCEEDED` / `FILE_TOO_LARGE`). Object keys are generated server-side as `rooms/<roomId>/<fileId>`; the request cannot supply a key or storage URL. A failed storage call rolls the reservation back and aborts any multipart upload it created.
- **Size and metadata are verified server-side:** single uploads are checked with `HeadObject` (MIME type must match the authorized type; size must not exceed the authorized size) and recorded at their actual size. Multipart uploads initiate the S3/R2 upload server-side and issue presigned URLs per part; each `part-complete` report is verified against the storage provider's `ListParts` result (part number, ETag, and exact part size — last part may be smaller), not trusted from the client. Completion re-lists the parts, refuses to finish if any expected part is missing or the wrong size, completes the multipart upload server-side, checks `HeadObject`, and marks the file `ready` through `complete_upload_record` only if the real object matches. Completion is idempotent for the uploader.
- **Session ownership / IDOR:** `GET /api/upload-sessions/:id`, `POST …/parts`, `POST …/part-complete`, `POST …/complete` and `DELETE /api/upload-sessions/:id` load the session by id **and** `uploader_id = session user`; anyone else (including other room members and the room owner) gets `404 UPLOAD_NOT_FOUND`. Expired sessions return `410 UPLOAD_SESSION_EXPIRED` and are discarded/cleaned. `POST …/parts` only signs part numbers within the session's own `part_count` for its own key and upload id.
- **Private storage and short-lived URLs:** the R2 bucket is private. Upload URLs are presigned `PUT`s valid for `FILES_UPLOAD_URL_TTL_SECONDS` (default 900 s, capped at 3600 s); download URLs are presigned `GET`s valid for `FILES_DOWNLOAD_URL_TTL_SECONDS` (default 120 s, capped at 900 s) with `response-content-disposition: attachment` and the original filename; preview URLs are presigned `GET`s valid for `FILES_PREVIEW_URL_TTL_SECONDS` (default 300 s, capped at 900 s) with `inline` disposition only for allowlisted safe types. Every call re-checks membership and file status (`ready`, not expired) on the server before signing. No permanent object URL is ever produced.
- **Previews are allowlisted:** only raster images (`.png/.jpg/.jpeg/.gif/.webp/.avif/.bmp`), PDF, audio (`.mp3/.wav/.ogg/.m4a/.aac/.flac`), video (`.mp4/.webm/.mov` types) and plain text (`.txt/.md/.csv/.json/.log` etc., capped for inline display) get a preview ticket. HTML, SVG, JavaScript and all other extensions are classified `other` and return `preview: null`; the dialog only shows metadata and a Download button. Text previews are fetched via the signed URL and rendered in a `<pre>` element (no HTML parsing); images/audio/video use native elements, PDFs use a browser-viewer iframe pointed at a signed URL whose response `Content-Type` is forced to `application/pdf`. Downloads never preview: the signed response forces `text/plain; charset=utf-8` for text and `application/octet-stream` for unknown/risky types, so uploaded markup or scripts are not executed on the app origin.
- **Download authorization & history:** `GET /api/files/:id/download`, `GET /api/files/:id/preview` and `POST /api/rooms/:id/files/zip` require membership of the file's room. Unknown ids and non-member requests return the same `404 FILE_NOT_FOUND`; ZIP requests for a room the caller isn't in return `404 ROOM_NOT_FOUND`, and ids not belonging to the room (or not `ready`) return `404 FILE_NOT_FOUND`. Expired files return `410 FILE_EXPIRED`. Downloads are served from private storage after the uploader may be long offline — no browser-to-browser transfer is involved. Every single-file ticket and every file included in a ZIP inserts a `file_downloads` row (user, file name snapshot, kind, bytes) for history; these are history rows, not security decisions.
- **Deletion coordination:** only the uploader or the room owner can delete a file (`403 DELETE_FORBIDDEN` otherwise). Deleting marks the row `deletion_pending` (hidden immediately from listings/downloads), records `deleted_at`/`deleted_by`/reason and inserts a `file_deletion_jobs` row; inline cleanup is best-effort and the job stays `pending` on storage failure. Room/account deletion cascades remove file rows; an `AFTER DELETE` trigger enqueues jobs (`row_deleted` for cascaded ready files, `upload_aborted` for unfinished uploads) which the route/maintenance pass drains. The maintenance pass re-queues stale `processing` claims (> 10 minutes), reconciles `deletion_pending` rows without an active job, aborts abandoned multipart uploads, and only marks a job `done` after storage confirms object deletion. Jobs store only ids/keys/reasons/attempt metadata — never file bytes.
- **Maintenance route:** `/api/maintenance/process` is the only route that does not require a user session; it requires `Authorization: Bearer <MAINTENANCE_SECRET>` (or `x-maintenance-secret`) compared in constant time, refuses to run if the configured secret is missing/short (`503`), and returns `401` for missing/wrong secrets or ordinary session cookies. It never accepts a caller-supplied file id, key or bucket.

---

## 5. Row Level Security (defence in depth)

The app performs privileged writes with the service-role client after its own authorization checks. RLS additionally guarantees that the public anon key and a signed-in user's own JWT (for example, someone calling the Supabase REST API directly with keys extracted from the browser) cannot read or change anything they should not:

- `anon`: no privileges on any table, view or privileged function.
- `authenticated`: `SELECT` on `profiles` (own row only), `rooms` (rooms where they are a member), `room_members` (rows of rooms where they are a member), `room_invitations` (invitations of rooms where they are the **owner**), `room_activity` (rooms where they are a member). `UPDATE` on their own `profiles` row only (with a `WITH CHECK` that keeps `id` theirs). No `INSERT`/`DELETE` grants on rooms, members, invitations, activity or rate limits. No access to `rate_limits` or to `consume_rate_limit`, `claim_room_invitation`, `release_room_invitation_use`.
- **Phase 2 tables (RLS forced):** `authenticated` has only `SELECT` — on `files` and `file_downloads` rows whose room the caller belongs to, and on `upload_sessions` rows whose room the caller belongs to **and** whose `uploader_id` is the caller. There are no `INSERT`/`UPDATE`/`DELETE` grants to `anon` or `authenticated` on the four file tables, and `file_deletion_jobs` has no grants to either role at all. `reserve_upload`, `complete_upload_record`, `get_storage_usage`, `expire_files`, `abort_expired_upload_sessions` and the Phase 1 RPCs are executable only by `service_role`. All file writes (name reservation, upload state, completion, deletion marking, jobs) happen through the server's service-role client after the authorization checks in §4.1.
- `service_role`: full access, used only by server code.
- The `room_invitations` table never exposes token material: there is no column for the token, only the hash and nonce, and the app's API does not return raw rows.
- Verification: `supabase/tests/rls_test.sql` (impersonating PostgREST's roles and JWT claims on real PostgreSQL) — including Phase 2 catalog/privilege checks, cross-member visibility (only own rooms' files/sessions/downloads), denied direct writes, `reserve_upload` naming/quota/idempotency semantics, `expire_files` and `abort_expired_upload_sessions` sweeps, cascade + cleanup-job enqueueing — and the "Row Level Security through the public REST API" test in `tests/e2e/settings-security.spec.ts` (anon key and user JWTs against PostgREST).

---

## 6. Abuse resistance and input handling

- **Rate limiting** is persisted in Postgres (`public.rate_limits` + `consume_rate_limit`, a single atomic upsert per window), so it is shared across serverless instances and cold starts. Buckets: room-code preview 12/min per user and 60/min per IP; invitation preview 20/min per user and 90/min per IP; join 15/min per user and 60/min per IP; room creation 20/hour per user; invitation creation 60/hour per user; password change 10 per 15 minutes per user; **file upload initiation 240/hour per user; upload session polls, part URL refreshes and part reports 2400/hour per user; deletions and upload aborts 240/hour per user; download/preview ticket issuance 1200/hour per user; file listing and history 1200/min per user**. Exceeding a bucket returns `429 RATE_LIMITED` with `Retry-After` and makes no lookup; quota rejections return `413`. Client IP is taken from the first `x-forwarded-for` entry (`x-real-ip` fallback) — trust this only behind Vercel or a proxy that overwrites those headers.
- **Validation**: all bodies are parsed with Zod (`src/lib/server/validation.ts`) with length caps (names ≤ 80, descriptions ≤ 280, labels ≤ 60, emails ≤ 254, URLs ≤ 2048, passwords 8–72). File bodies are JSON metadata only (`fileName`, `sizeBytes`, optional part numbers/ETags, `fileIds` up to 100 for ZIP, `storageQuotaBytes` as a non-negative integer or null); JSON request bodies are capped at 16 KiB. Uploaded file bytes never pass through these JSON routes. Client-side validation mirrors these for UX only; the server repeats every check. Malformed JSON yields `400`.
- **Output encoding**: React/Astro escape everything by default; no `set:html` is used with user-provided content. Display names like `<b>Maya</b>` are stored literally and rendered as text (asserted in the settings tests). File names and history entries are rendered as text.
- **Uploaded content**: file contents are never executed or rendered as active markup. Previewable types come from a fixed extension→MIME allowlist; HTML/SVG/JS and any unknown type are returned as `preview: null` with only metadata and Download. Signed download responses force `attachment` with `application/octet-stream` for unknown/risky types and `text/plain; charset=utf-8` for text; only raster images, PDF, audio, video and plain text can be requested as `inline` previews. Text previews render in `<pre>`; the preview dialog never injects fetched content as HTML. PDFs are displayed in a browser-viewer iframe pointed at a short-lived signed URL serving `application/pdf`.
- **Avatar URLs** must be `https://` (or null). File uploads are separate from avatars and go only to the private R2 bucket via the Phase 2 flow described in §4.1.
- **HTTP**: API handlers export `ALL` to return `405` with an `Allow` header beyond the supported methods. Responses carry `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Authenticated app pages are `noindex, nofollow` and callback redirects are `cache-control: no-store`.
- **Session cookie flags**: `SameSite=Lax`, `HttpOnly` and `Secure` are applied by `@supabase/ssr` according to the request origin (`Secure` on HTTPS). Note that the browser Supabase client refreshing a session from JavaScript writes a non-HttpOnly cookie holding the same JSON session; XSS is mitigated by React escaping and the absence of user-controlled HTML, not by the cookie flag alone. No third-party scripts are loaded.
- **Error envelopes**: `{ error: { code, message, details? } }` — messages are written to be safe to show to people and never include stack traces or secrets.
- **Logging**: server-side logs contain action names, entity ids and error messages only. Application code never logs env values, request bodies, cookies, `Authorization`/`x-maintenance-secret` headers, invitation tokens, or presigned URL query strings. Supabase and AWS SDK error objects are logged via `error.message`; those messages can mention the endpoint host, bucket/object key or upstream status, but not credentials or signatures. Vercel itself records request metadata (not application secrets) in its runtime logs, and `CRON_SECRET` is sent only in the `Authorization` header; staging smoke tests still inspect runtime logs for secrets.

---

## 7. Known limitations and notes

- **Real Cloudflare R2 was not exercised here.** The app was tested with the real AWS SDK, real SigV4 presigned URLs and a local S3-compatible emulator. The emulator does not verify signatures or URL expiry, does not enforce R2's CORS evaluation, and has no lifecycle rules, so R2-side signature rejection, CORS behaviour and the lifecycle backstop need the real-account smoke test in [SETUP.md §6.1](SETUP.md#61-post-deploy-smoke-test).
- **Vercel limits**: `maxDuration` is 300 seconds (Hobby maximum with Fluid compute; Pro allows up to 800). Multipart uploads go browser→R2 directly, but ZIP downloads (streamed, exempt from the non-streamed response size cap) and large maintenance passes run inside a function and may hit the duration limit on very large sets. `streamZipDownload` is capped at 100 files; raise `maxDuration` on Pro or download individually if needed. Vercel Cron is daily on Hobby (`vercel.json` ships `0 3 * * *`) and runs only on production deployments. This has not been measured on a live Vercel deployment; see [STAGING.md](STAGING.md).
- **Email deliverability** relies on the Supabase project's SMTP settings; the built-in mailer is rate-limited and not suitable for production. Configure custom SMTP and a proper sending domain (SPF/DKIM/DMARC) before launch.
- **Google OAuth** cannot be exercised in the bundled test environment (no OAuth provider emulation). It is standard Supabase Auth and needs a smoke test on the real project.
- **Account deletion** deletes the auth user via the Admin API before clearing local cookies; a client that loses connectivity between the call and the redirect is already deleted server-side, and its next request gets 401. R2 object cleanup for the deleted user's files depends on the deletion jobs; if storage is unavailable at that moment, the jobs stay pending until the maintenance pass runs, so configure the scheduler.
- **Invitation tokens are deterministic** per invitation while `INVITE_TOKEN_SECRET` is unchanged — the server needs to show the owner the link again later. Revoking the invitation (or rotating the secret) is the way to invalidate a leaked link.
- **Antivirus / content disarm**: TOGETHER does not scan uploaded files for malware. Preview allowlisting and forced attachment downloads reduce browser-side risk, but a downloaded file is still untrusted content; do not open files from people you don't trust. If this becomes a requirement, add server-side scanning before marking files `ready`.
- **Realtime chat, messaging and presence** are not part of Phase 2 — there are no tables, routes or dependencies for them yet. Phase 3 must bring its own authorization, abuse controls and RLS tests.
- **CSP**: a strict Content-Security-Policy is not set yet (Astro's inline theme script and inline SVG styles would need nonces/hashes, and file previews need `img-src`/`media-src`/`frame-src` allowances for the R2 endpoint). Recommended when moving to production behind Vercel's headers or middleware.

---

## 8. Reporting

If you find a vulnerability, please report it privately to the project maintainers rather than opening a public issue with reproduction details.
