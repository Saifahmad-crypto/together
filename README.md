# TOGETHER — Everything, in one place.

**Phase 1: Foundation.** TOGETHER gives your people one calm, private room. Create a room, share a code or an invitation link, and everyone lands in the same place — on any device.

This repository contains the complete Phase 1 product: a premium marketing site, email/password + Google authentication, a personal dashboard, private rooms with secure codes and invitation links (with QR sharing), room membership and roles, profile/theme/account settings, a hardened server API, Postgres migrations with Row Level Security, and an automated end-to-end test suite.

> **Scope of Phase 1.** File uploading, storage buckets (Cloudflare R2), chat, messaging and realtime transfers are **not** part of this phase. There is no UI, API route, database table, storage bucket or dependency for any of them.

---

## What's included

### Product

| Area | What you get |
| --- | --- |
| **Landing page** | Hero with Create / Join CTAs, "How it works", features, security section, footer. Fully responsive, light + dark, restrained motion. |
| **Authentication** | Email/password sign-up and sign-in, Google OAuth, email verification, forgot/reset password, persistent sessions (http-only cookies via SSR), protected routes. |
| **Dashboard** | Personal welcome, create / join shortcuts, **My Rooms**, recent rooms, recent activity, skeleton / empty / error states. |
| **Rooms** | Create with a name + optional description. The server generates an unpredictable, unique code (`XXXX-XXXX`, 8 characters from a 31-character unambiguous alphabet, ≈8.5×10¹¹ combinations). The creator is the owner and rooms are private by default. Every room gets a signed invitation link + QR code. |
| **Joining** | By room code or invitation link (pasted or opened directly). A preview is shown **before** joining: room name, description, member count, owner, invitation details. Invalid, expired, revoked, exhausted, email-mismatched and unverified-account states each have a clear message. Joining writes the membership and an activity entry. |
| **My Rooms** | Owned and joined rooms with role badges, member counts, code copy, open / edit / delete / leave, and typed confirmations for destructive actions. |
| **Invitation links** | Signed, expiring, optionally email-locked and single/multi-use links; QR + copy; per-link status (active / expired / exhausted / revoked); revoke at any time. The link token itself is never stored — only its SHA-256 hash. |
| **Settings** | Display name, avatar colour or `https://` image URL (no uploads), light/dark/system theme (synced to the profile), change password, sign out of all devices, and permanent account deletion behind a typed `DELETE` confirmation. |
| **Design** | Premium minimal SaaS aesthetic, custom design tokens, reusable UI kit (buttons, fields, dialogs, toasts, badges, skeletons, feedback states), responsive from 390 px phones up, light + dark themes with no flash-of-wrong-theme. |

### Engineering

- **Astro 7** (SSR, `output: 'server'`) + **React 19** islands + **Tailwind CSS 4**.
- **Supabase**: Auth (GoTrue) for identity and Postgres for data. Two Supabase clients:
  - a **user-scoped cookie client** for auth calls and the visitor's own profile;
  - a **service-role client** used only on the server, only after `requireUser()` and explicit authorization checks.
- **RLS as defence in depth**: the anon key can read/write nothing directly; signed-in users can read only their own profile / rooms they belong to and update only their own profile. All membership, invitation and activity writes go through the server.
- **Node SSR backend**: every privileged operation is an Astro API route with strict Zod validation, consistent JSON envelopes, and authorization that never trusts the client.
- **Vercel adapter** for deployment (`.vercel/output` is produced by `npm run build`).
- **Tests**:
  - `supabase/tests/rls_test.sql` — real Postgres RLS + integrity suite (run with `npm run test:db`).
  - `tests/e2e/*.spec.ts` — Playwright end-to-end tests against the real UI and real Postgres (see [docs/LOCAL-TESTING.md](docs/LOCAL-TESTING.md)).

---

## Quick start

### Option A — a hosted Supabase project (the production-shaped setup)

Follow **[docs/SETUP.md](docs/SETUP.md)**. In short:

1. Create a Supabase project and run the two migrations in `supabase/migrations/` (SQL editor or `supabase db push`).
2. Copy `.env.example` → `.env` and fill in the project URL, anon key, service-role key and a random `INVITE_TOKEN_SECRET` (≥ 32 chars).
3. Configure the Auth redirect URLs and email templates (all documented, copy-paste ready).
4. `npm install && npm run dev` → http://localhost:4321.

### Option B — the bundled local test stack (no Docker or Supabase account needed)

```bash
npm install
node scripts/dev-stack/stack.mjs up     # Postgres 16 + PostgREST + local auth emulator
npm run dev                             # http://localhost:4321
```

`.env` in this checkout already points at the local stack. See **[docs/LOCAL-TESTING.md](docs/LOCAL-TESTING.md)** for prerequisites, layout and exactly what the emulator does and does not model.

---

## Environment variables

| Name | Visibility | Required | Purpose |
| --- | --- | --- | --- |
| `PUBLIC_SUPABASE_URL` | public | yes | Supabase project URL (local stack: `http://127.0.0.1:54321`). |
| `PUBLIC_SUPABASE_ANON_KEY` | public | yes | Public anon / publishable key. Safe in the browser; RLS protects all data. |
| `PUBLIC_SITE_URL` | public | no | Canonical origin used to build invitation links (no trailing slash). When empty, the incoming request's origin is used (handy on Vercel previews). |
| `SUPABASE_SERVICE_ROLE_KEY` | **server secret** | yes | Bypasses RLS. Read only by server code via `astro:env/server`; never imported into client components or islands. |
| `INVITE_TOKEN_SECRET` | **server secret** | yes | ≥ 32 characters. HMAC key for invitation tokens. **Rotating it invalidates every existing invitation link.** |

`.env` is git-ignored; `.env.example` contains placeholders only. On Vercel, add the same names under *Project → Settings → Environment Variables*.

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

---

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Astro dev server on http://localhost:4321. |
| `npm run build` | `astro check` (types/templates) then `astro build` → Vercel Build Output API bundle in `.vercel/output` (deployed by Vercel; `@astrojs/vercel` does not emit a standalone `node entry.mjs`, so there is no `npm start`). |
| `npm run check` | `astro check` only. |
| `npm run test:db` | Runs `supabase/tests/rls_test.sql` against Postgres (`LOCAL_DB_URL`/`DATABASE_URL`, default local stack) inside a rolled-back transaction. |
| `npm run test:e2e` | Starts/refreshes the local test stack (`pretest:e2e`), then runs the full Playwright suite (auth, rooms, settings/security, responsive). The Playwright config starts or reuses `npm run dev`. |
| `node scripts/dev-stack/stack.mjs status \| up [--keep] \| down \| reset` | Manage the local test stack (see docs/LOCAL-TESTING.md). |

---

## Project structure

```
src/
  components/
    app/        Dashboard, rooms, join, room detail, settings, create-room dialog, shell…
    auth/       Login / signup / forgot / reset / verify forms, Google button
    landing/    Marketing sections (Astro + small React islands)
    ui/         Design system: Button, Field, Dialog, ConfirmDialog, Toast, Avatar, QR…
  layouts/      BaseLayout (theme bootstrap), AppLayout (authenticated shell)
  lib/
    rooms/      codes + token crypto (server-only)
    server/     http helpers, auth guard, rate limiter, rooms/profiles services, Supabase clients
    api-client, theme, auth-redirect, navigation, format, types, validation (client-side mirrors)
  middleware.ts Session validation, route protection, security headers
  pages/        Astro pages + /api routes + /auth/callback + /auth/signout
  styles/       Tailwind 4 theme tokens, base styles, utilities
supabase/
  migrations/   20261225000100_schema.sql, 20261225000200_rls.sql
  tests/        rls_test.sql
tests/e2e/      Playwright specs + helpers
scripts/
  dev-stack/    Local Postgres + PostgREST + auth emulator + gateway proxy (test-only)
  db-tests/     Runner for the RLS SQL suite
docs/           SETUP.md, LOCAL-TESTING.md, SECURITY.md
```

---

## API surface

All endpoints live under `/api`, require an authenticated session (401 JSON otherwise), validate input strictly and never trust client-supplied ownership, roles or ids. Errors use `{ "error": { "code", "message", "details"? } }`; successes use `{ "data": … }`.

| Method & path | Purpose |
| --- | --- |
| `POST /api/rooms` | Create a room (owner = caller) + its first "Room link" invitation. Rate-limited per user. |
| `GET /api/rooms` | Caller's owned and joined rooms. |
| `POST /api/rooms/preview` | Preview a room by `{ code }` or `{ token }` without joining. Rate-limited per user and per IP. |
| `POST /api/rooms/join` | Join by `{ code }` or `{ token }`; idempotent for existing members. Rate-limited. |
| `GET /api/rooms/:id` | Room detail for members (members, invitations for the owner, activity). 404 for non-members. |
| `PATCH /api/rooms/:id` | Owner only: rename / change description. |
| `DELETE /api/rooms/:id` | Owner only: delete the room and everything in it. |
| `POST /api/rooms/:id/leave` | Members only: leave. The owner must delete or transfer instead (409 `OWNER_CANNOT_LEAVE`). |
| `POST /api/rooms/:id/invitations` | Owner only: create an invitation (label, optional email lock, expiry, max uses). |
| `DELETE /api/invitations/:id` | Owner only: revoke an invitation. |
| `GET /api/dashboard` | Aggregated dashboard data for the caller. |
| `GET /api/profile`, `PATCH /api/profile` | Read / update the caller's own profile. |
| `POST /api/account/password` | Change password (requires the current password for email accounts). Rate-limited. |
| `POST /api/account/signout-all` | Revoke every session of the account. |
| `POST /api/account/delete` | Permanently delete the account (`{ "confirmation": "DELETE" }`). |
| `GET /api/health` | Liveness probe. |
| `GET /auth/callback` | Email-link + OAuth landing point (`?code=` or `?token_hash=&type=`). Sanitises `next`. |
| `POST /auth/signout` | Form post used by the sidebar: sign out of this browser, redirect locally. |

Invitations: tokens are `HMAC-SHA256(INVITE_TOKEN_SECRET, "<invitation id>.<nonce>")` encoded as base64url (43 chars). The database stores `nonce` and `sha256(token)` only; tokens are re-derived server-side when the owner views them. Rotation of `INVITE_TOKEN_SECRET` invalidates all links. Single/multi-use limits are enforced atomically in Postgres (`claim_room_invitation`, with `release_room_invitation_use` if the membership insert fails).

Rate limits are persisted in Postgres (`public.rate_limits`, incremented by `consume_rate_limit`) so they hold across serverless instances: room-code preview 12/min/user and 60/min/IP; invitation-link preview 20/min/user and 90/min/IP; join 15/min/user and 60/min/IP; room creation 20/hour/user; invitation creation 60/hour/user; password change 10/15 min/user. 429 responses include `Retry-After`.

---

## Database

Two migrations, applied in order:

1. **`20261225000100_schema.sql`** — tables `profiles`, `rooms`, `room_members`, `room_invitations`, `room_activity`, `rate_limits`, foreign keys with deliberate `on delete` behaviour, check constraints, unique indexes (normalised room code, one membership per room/user, invitation nonce + token hash), supporting indexes, `updated_at` triggers, a trigger creating a profile when an auth user is inserted, and the SECURITY DEFINER functions `consume_rate_limit`, `claim_room_invitation`, `release_room_invitation_use`.
2. **`20261225000200_rls.sql`** — enables RLS on every table, revokes broad privileges, grants only the minimum (`select` on the caller's profile, own rooms/memberships/activity; `update` on the caller's own profile), adds the matching policies, and locks down every function's `execute` privilege (the privileged RPCs are callable only by `service_role`).

Deleting a room cascades to its memberships, invitations and activity. Deleting an auth user cascades to their profile, the rooms they own (and everything in those) and their memberships. Deleting an account through the app removes the auth user via the Admin API.

The RLS suite (`supabase/tests/rls_test.sql`) impersonates `anon`, `authenticated` and `service_role` exactly like PostgREST (`SET LOCAL ROLE` + `request.jwt.claims`) and checks catalog invariants, anon denial, cross-user isolation, owner-only writes, invitation claiming semantics, rate-limit atomicity and cascade behaviour.

---

## Security summary

Full notes in [docs/SECURITY.md](docs/SECURITY.md). Highlights:

- The service-role key is only read through `astro:env/server` in server modules; it is never passed to an island or `client:*` component.
- Every room/invitation/account operation runs `requireUser()` first and then authorizes on the server from session identity + database state. Request bodies are parsed with strict schemas; ids, roles and ownership in a body are ignored or rejected.
- Non-members get `404 ROOM_NOT_FOUND` from room endpoints and a generic "not yours to open" page; members get `403 NOT_ROOM_OWNER` for owner-only actions.
- Room codes use `crypto.randomBytes` with rejection sampling over an unambiguous alphabet; invitation tokens are 256-bit HMAC outputs; only their SHA-256 hash is stored.
- Rate limiting uses the database, keyed per user and per client IP (taken from `x-forwarded-for` on Vercel, `x-real-ip`/socket otherwise).
- Sessions are http-only cookies set by the SSR client; middleware validates them with `auth.getUser()` on every request (not just decoding the JWT). Guest-only pages redirect signed-in users; `next` parameters are sanitised to same-origin paths.
- Security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`) are applied in middleware; pages that require auth are `noindex`.
- Validation messages are safe to display; internal errors are logged server-side without secrets.

---

## Verification status

Verified in this development environment:

- `npm run build` (`astro check` + `astro build`) passes with 0 errors and 0 warnings; the Vercel Build Output bundle is produced in `.vercel/output`.
- `npm run test:db` passes against real PostgreSQL 16 with the migrations applied (`ALL RLS & INTEGRITY TESTS PASSED`).
- `npm run test:e2e` passes — **32 of 32 Playwright tests** in four specs (`auth` 9, `rooms` 9, `settings-security` 9, `responsive` 5) against the running app with real PostgreSQL + PostgREST and the bundled local auth emulator. Coverage: signup/login/verification/password reset, route protection and JSON 401s, room creation from the UI, joining by code and by invitation link, preview states, expired/revoked/exhausted/invalid invitations, email-locked invitations, leaving/deleting with typed confirmations, authorization for outsiders and members (404/403 matrix, smuggling attempts), rate limiting, settings (profile, theme, password, sign-out-everywhere, account deletion), RLS through the public REST API, responsive phone/tablet/desktop layouts with horizontal-overflow checks and screenshots, phone navigation and dark theme.
- The scripts/dev-stack harness (PostgreSQL + PostgREST + the auth emulator) is **test-only** and is not used in production; see the caveats below.

**Not exercised here** (no hosted Supabase project, Docker, Google OAuth client or production mail transport was available):

- Hosted Supabase Auth (GoTrue) behaviour end-to-end, real email delivery, and the Google OAuth consent flow.
- A live Vercel deployment.

The application code paths for those are the standard Supabase/SSR flows and are documented in [docs/SETUP.md](docs/SETUP.md); they should be smoke-tested against a real project before release.

---

## Documentation

- [docs/SETUP.md](docs/SETUP.md) — Supabase project, migrations, OAuth, email templates, Vercel deployment.
- [docs/LOCAL-TESTING.md](docs/LOCAL-TESTING.md) — the bundled Postgres/PostgREST/auth-emulator stack and how to run every test locally.
- [docs/SECURITY.md](docs/SECURITY.md) — threat model notes, authorization matrix, secrets handling, rate limits.
