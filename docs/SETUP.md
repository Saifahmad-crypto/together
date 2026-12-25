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

### Option A — Supabase CLI (recommended)

```bash
supabase login
supabase link --project-ref <project-ref>
supabase db push          # applies everything in supabase/migrations in filename order
```

### Option B — SQL editor

Open **SQL Editor** in the dashboard, paste the full contents of `20261225000100_schema.sql`, run it, then do the same with `20261225000200_rls.sql`.

> Both files are plain forward migrations (they use `create table` / `create index` / `create trigger`, not `if not exists`) and there are no down migrations. Run each one **once, in order, on a fresh project**; running the same file twice will fail with "already exists". To re-apply locally on the bundled test stack, use `node scripts/dev-stack/stack.mjs reset`, which drops and recreates the schemas first. With the Supabase CLI, `supabase db push` records applied migrations and won't re-run them; to change the schema later, add a new dated migration file.

### Verify

The repository ships a self-checking RLS & integrity suite. Against the linked remote database:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_test.sql
```

It runs inside a transaction that is rolled back, so it leaves no data behind, and prints `ALL RLS & INTEGRITY TESTS PASSED` when every assertion holds. (Against the local test stack, `npm run test:db` does the same.)

> Phase 1 intentionally creates no tables, buckets or policies for files, chat or messages. Future phases must ship their own migrations, authorization and RLS tests.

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

## 4. Run locally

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

## 5. Deploy to Vercel

TOGETHER uses `@astrojs/vercel` with `output: 'server'`, so every page and API route runs on demand on Vercel's Node.js runtime (Fluid compute / serverless functions).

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
3. Back in Supabase: add `https://<your-domain>/auth/callback` to **Authentication → URL Configuration → Redirect URLs** and update the **Site URL** to `https://<your-domain>` (this also updates the `{{ .SiteURL }}` used in email templates). Add the production origin to the Google OAuth client's **Authorised JavaScript origins**.
4. Deploy. `maxDuration` is set to 15 seconds in `astro.config.mjs`; every route finishes well within that.
5. Set `PUBLIC_SITE_URL` correctly before sharing invitations — links are derived from it at read time by the owner's browser session (the server returns fully-formed URLs built from `PUBLIC_SITE_URL` or the request origin).

### Post-deploy smoke test

On the deployed URL:

1. Sign up with email → confirm → land on the dashboard.
2. Sign out, sign in with "Continue with Google".
3. Create a room → copy the invitation link → open it in a private window with a second account → preview → join.
4. Settings → change display name and theme → reload → still applied.
5. Forgot password → reset link → new password works, old one doesn't.
6. Sign out of all devices → another browser's session is rejected on its next request.

---

## 6. Troubleshooting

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
