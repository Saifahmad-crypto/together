-- ============================================================================
-- LOCAL TEST HARNESS ONLY.
--
-- Storage used by scripts/dev-stack/auth-emulator.mjs. It lives in the `auth`
-- schema so it never mixes with the application's tables in `public`.
-- A hosted Supabase project manages all of this itself.
-- ============================================================================

create table if not exists auth.emulated_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists emulated_sessions_user_idx on auth.emulated_sessions (user_id);

create table if not exists auth.emulated_refresh_tokens (
  token text primary key,
  session_id uuid not null references auth.emulated_sessions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists emulated_refresh_tokens_session_idx on auth.emulated_refresh_tokens (session_id);

create table if not exists auth.emulated_action_tokens (
  token_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null,
  email text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

create index if not exists emulated_action_tokens_user_idx on auth.emulated_action_tokens (user_id);

-- "Sent" emails land here so end-to-end tests can read the action links.
create table if not exists auth.emulated_outbox (
  id bigserial primary key,
  email text not null,
  template text not null,
  action_link text not null,
  token_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists emulated_outbox_email_idx on auth.emulated_outbox (email, created_at);
