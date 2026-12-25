# Security notes

This document describes how TOGETHER Phase 1 protects accounts and rooms, where the trust boundaries are, and what was verified. It is meant to be read alongside the code; each claim below maps to a specific file.

---

## 1. Secrets and trust boundaries

| Secret | Where it lives | Who can see it |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Server env only, read through `astro:env/server` in `src/lib/server/supabase.ts` (`createAdminClient()`). | Only server modules under `src/lib/server/**` and `src/pages/api/**` / page frontmatter. Never passed as a prop to a `client:*` island. |
| `INVITE_TOKEN_SECRET` | Server env only (`astro:env/server`, min length 32 enforced at startup). | Server modules only (`src/lib/server/rooms.ts` → `src/lib/rooms/tokens.ts`). |
| `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY` | Public by design. | Shipped to the browser. The anon key can read/write nothing on its own — see §5. |
| User session | Supabase SSR auth cookies (`sb-<ref>-auth-token`, http-only when set by `/auth/callback`; the browser Supabase client may refresh it from JS). | The user's browser. Never logged. |

- `.env` is git-ignored; `.env.example` holds placeholders only.
- No secret is interpolated into an error message returned to a client. Unexpected errors are logged server-side and surfaced as a generic `INTERNAL_ERROR`.
- The **local test stack** (`scripts/dev-stack/`) uses fixed, public test secrets and a fake auth emulator. It is for development and tests only and must never receive real credentials or be exposed publicly.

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
- Account deletion requires the literal confirmation `"DELETE"` in the body (Zod `z.literal`) and uses the Admin API (`admin.auth.admin.deleteUser`) to delete the auth user; database cascades remove the profile, the rooms the user owns (with memberships, invitations and activity) and the user's memberships elsewhere. The local session cookies are then cleared.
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

Notes:

- Owner-only checks read the room's `owner_id` from the database after loading the room (not from the request). A non-member who somehow knows a room UUID receives `403 NOT_ROOM_OWNER` for owner-only actions (they already hold the id) and `404` for member-only actions and room reads; the room page renders the same generic "This room isn't yours to open" view for any non-member, with no room data in the HTML. Outsiders never learn room names, descriptions, owners or even whether a UUID exists from `GET /api/rooms/:id` (always 404).
- Request schemas strip unknown keys (Zod default) and `joinTargetSchema` is `.strict()` and accepts exactly one of `code` or `token`, so attempting to smuggle `role`, `ownerId`, `userId` or `isOwner` in a request body has no effect (verified in `tests/e2e/rooms.spec.ts`).
- Invitation creation/revocation resolves the invitation's room and requires `room.owner_id === user.id`.
- Preview responses contain only what the visitor needs to decide: room name, description, member count, owner display name/avatar colour, whether the caller is already a member, and (for links) invitation metadata. Owner email, member emails, the room code, invite URLs and invitation ids/hashes are never included. The E2E suite asserts the owner's email is absent from member-visible HTML and API responses.
- Members and activity show display names and avatar colours only; email addresses are never shown to other members.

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

---

## 5. Row Level Security (defence in depth)

The app performs privileged writes with the service-role client after its own authorization checks. RLS additionally guarantees that the public anon key and a signed-in user's own JWT (for example, someone calling the Supabase REST API directly with keys extracted from the browser) cannot read or change anything they should not:

- `anon`: no privileges on any table, view or privileged function.
- `authenticated`: `SELECT` on `profiles` (own row only), `rooms` (rooms where they are a member), `room_members` (rows of rooms where they are a member), `room_invitations` (invitations of rooms where they are the **owner**), `room_activity` (rooms where they are a member). `UPDATE` on their own `profiles` row only (with a `WITH CHECK` that keeps `id` theirs). No `INSERT`/`DELETE` grants on rooms, members, invitations, activity or rate limits. No access to `rate_limits` or to `consume_rate_limit`, `claim_room_invitation`, `release_room_invitation_use`.
- `service_role`: full access, used only by server code.
- The `room_invitations` table never exposes token material: there is no column for the token, only the hash and nonce, and the app's API does not return raw rows.
- Verification: `supabase/tests/rls_test.sql` (impersonating PostgREST's roles and JWT claims on real PostgreSQL) and the "Row Level Security through the public REST API" test in `tests/e2e/settings-security.spec.ts` (anon key and user JWTs against PostgREST).

---

## 6. Abuse resistance and input handling

- **Rate limiting** is persisted in Postgres (`public.rate_limits` + `consume_rate_limit`, a single atomic upsert per window), so it is shared across serverless instances and cold starts. Buckets: room-code preview 12/min per user and 60/min per IP; invitation preview 20/min per user and 90/min per IP; join 15/min per user and 60/min per IP; room creation 20/hour per user; invitation creation 60/hour per user; password change 10 per 15 minutes per user. Exceeding a bucket returns `429 RATE_LIMITED` with `Retry-After` and makes no lookup. Client IP is taken from the first `x-forwarded-for` entry (`x-real-ip` fallback) — trust this only behind Vercel or a proxy that overwrites those headers.
- **Validation**: all bodies are parsed with Zod (`src/lib/server/validation.ts`) with length caps (names ≤ 80, descriptions ≤ 280, labels ≤ 60, emails ≤ 254, URLs ≤ 2048, passwords 8–72). Client-side validation mirrors these for UX only; the server repeats every check. Malformed JSON yields `400`.
- **Output encoding**: React/Astro escape everything by default; no `set:html` is used with user-provided content. Display names like `<b>Maya</b>` are stored literally and rendered as text (asserted in the settings tests).
- **Avatar URLs** must be `https://` (or null). No file uploads exist in Phase 1, so there is no upload parsing or storage surface.
- **HTTP**: API handlers export `ALL` to return `405` with an `Allow` header beyond the supported methods. Responses carry `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Authenticated app pages are `noindex, nofollow` and callback redirects are `cache-control: no-store`.
- **Session cookie flags**: `SameSite=Lax`, `HttpOnly` and `Secure` are applied by `@supabase/ssr` according to the request origin (`Secure` on HTTPS). Note that the browser Supabase client refreshing a session from JavaScript writes a non-HttpOnly cookie holding the same JSON session; XSS is mitigated by React escaping and the absence of user-controlled HTML, not by the cookie flag alone. No third-party scripts are loaded.
- **Error envelopes**: `{ error: { code, message, details? } }` — messages are written to be safe to show to people and never include stack traces or secrets.

---

## 7. Known limitations and notes for Phase 2

- **Email deliverability** relies on the Supabase project's SMTP settings; the built-in mailer is rate-limited and not suitable for production. Configure custom SMTP and a proper sending domain (SPF/DKIM/DMARC) before launch.
- **Google OAuth** cannot be exercised in the bundled test environment (no OAuth provider emulation). It is standard Supabase Auth and needs a smoke test on the real project.
- **Account deletion** deletes the auth user via the Admin API before clearing local cookies; a client that loses connectivity between the call and the redirect is already deleted server-side, and its next request gets 401.
- **Invitation tokens are deterministic** per invitation while `INVITE_TOKEN_SECRET` is unchanged — the server needs to show the owner the link again later. Revoking the invitation (or rotating the secret) is the way to invalidate a leaked link.
- **No content is stored in rooms** in Phase 1 — there are no tables, buckets or endpoints for files, messages or realtime channels. Any Phase 2 feature that stores user content must bring its own authorization, size limits, abuse controls and RLS tests.
- **CSP**: a strict Content-Security-Policy is not set yet (Astro's inline theme script and inline SVG styles would need nonces/hashes). Recommended when moving to production behind Vercel's headers or middleware.

---

## 8. Reporting

If you find a vulnerability, please report it privately to the project maintainers rather than opening a public issue with reproduction details.
