-- ============================================================================
-- TOGETHER — Phase 1 schema
-- profiles · rooms · room_members · room_invitations · room_activity · rate_limits
--
-- Conventions:
--   * All identifiers are uuid (gen_random_uuid(), built into PostgreSQL 13+).
--   * All timestamps are timestamptz.
--   * Enum-like columns are text + CHECK constraints (easy to extend).
--   * Invitation tokens are NEVER stored in plaintext — only their SHA-256 hash.
--   * Room codes and invitation tokens are generated on the server (Node crypto),
--     never by the database or the browser.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Shared helper: keep updated_at honest
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- profiles — 1:1 with auth.users
-- ----------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default ''
    constraint profiles_display_name_length check (char_length(display_name) <= 60),
  avatar_url text
    constraint profiles_avatar_url_format check (
      avatar_url is null
      or (char_length(avatar_url) <= 2048 and avatar_url ~* '^https://')
    ),
  avatar_color text not null default 'ember'
    constraint profiles_avatar_color_valid check (
      avatar_color in ('ember', 'amber', 'moss', 'teal', 'sky', 'indigo', 'plum', 'rose')
    ),
  theme text not null default 'system'
    constraint profiles_theme_valid check (theme in ('light', 'dark', 'system')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Create a profile automatically for every new auth user (email/password or OAuth).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_avatar text;
begin
  v_name := coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(new.raw_user_meta_data ->> 'name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Member'
  );

  v_avatar := nullif(btrim(new.raw_user_meta_data ->> 'avatar_url'), '');
  if v_avatar is not null and (char_length(v_avatar) > 2048 or v_avatar !~* '^https://') then
    v_avatar := null;
  end if;

  insert into public.profiles (id, display_name, avatar_url)
  values (new.id, left(v_name, 60), v_avatar)
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- rooms
--   A room is private by default and never listed publicly. It is reachable
--   only by its members, by someone holding its room code, or by someone
--   holding a valid invitation token.
-- ----------------------------------------------------------------------------
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null
    constraint rooms_code_unique unique
    constraint rooms_code_format check (code ~ '^[A-Z0-9]{8}$'),
  name text not null
    constraint rooms_name_length check (char_length(btrim(name)) between 1 and 80),
  description text
    constraint rooms_description_length check (description is null or char_length(description) <= 280),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  is_private boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index rooms_owner_id_idx on public.rooms (owner_id);
create index rooms_created_at_idx on public.rooms (created_at desc);

create trigger rooms_set_updated_at
  before update on public.rooms
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- room_invitations
--   token_hash = sha256_hex(token) where
--   token = base64url(HMAC-SHA256(INVITE_TOKEN_SECRET, "<invitation id>.<nonce>")).
--   The server can re-derive the token for the room owner (so links stay
--   shareable from the UI) while a database dump alone never yields a usable
--   invitation link. email = NULL → anyone with the link; otherwise the
--   redeeming account must have that verified email address.
-- ----------------------------------------------------------------------------
create table public.room_invitations (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  created_by uuid not null references public.profiles (id) on delete cascade,
  nonce text not null
    constraint room_invitations_nonce_format check (nonce ~ '^[a-f0-9]{32}$'),
  token_hash text not null
    constraint room_invitations_token_hash_unique unique
    constraint room_invitations_token_hash_format check (token_hash ~ '^[a-f0-9]{64}$'),
  label text
    constraint room_invitations_label_length check (label is null or char_length(label) between 1 and 60),
  email text
    constraint room_invitations_email_format check (
      email is null
      or (email = lower(email) and char_length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
    ),
  expires_at timestamptz,
  max_uses integer
    constraint room_invitations_max_uses_range check (max_uses is null or max_uses between 1 and 1000),
  use_count integer not null default 0
    constraint room_invitations_use_count_non_negative check (use_count >= 0),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  constraint room_invitations_use_count_within_max check (max_uses is null or use_count <= max_uses)
);

create index room_invitations_room_id_idx on public.room_invitations (room_id, created_at desc);
create index room_invitations_email_idx on public.room_invitations (email) where email is not null;
create index room_invitations_created_by_idx on public.room_invitations (created_by);

-- ----------------------------------------------------------------------------
-- room_members
--   Membership is written only by server-side code (service role) after the
--   join has been authorized, or by the trigger below for the room owner.
-- ----------------------------------------------------------------------------
create table public.room_members (
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member'
    constraint room_members_role_valid check (role in ('owner', 'member')),
  invitation_id uuid references public.room_invitations (id) on delete set null,
  joined_at timestamptz not null default now(),
  last_accessed_at timestamptz,
  primary key (room_id, user_id)
);

create index room_members_user_id_idx on public.room_members (user_id);
create index room_members_invitation_id_idx on public.room_members (invitation_id);
-- A room has exactly one owner membership row.
create unique index room_members_single_owner_idx on public.room_members (room_id) where role = 'owner';

-- The creator of a room always becomes its owner member — atomically, and
-- regardless of whether the room was created through the API or directly.
create or replace function public.rooms_add_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.room_members (room_id, user_id, role, joined_at)
  values (new.id, new.owner_id, 'owner', new.created_at)
  on conflict (room_id, user_id) do update set role = 'owner';
  return new;
end;
$$;

create trigger rooms_add_owner_membership
  after insert on public.rooms
  for each row execute function public.rooms_add_owner_membership();

-- ----------------------------------------------------------------------------
-- room_activity — feeds "Recent Activity" on the dashboard and room timeline
-- ----------------------------------------------------------------------------
create table public.room_activity (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.rooms (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  actor_name text not null default '',
  type text not null
    constraint room_activity_type_valid check (
      type in ('room_created', 'member_joined', 'member_left', 'invite_created', 'invite_revoked')
    ),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index room_activity_room_created_idx on public.room_activity (room_id, created_at desc);
create index room_activity_actor_idx on public.room_activity (actor_id);
create index room_activity_created_idx on public.room_activity (created_at desc);

-- ----------------------------------------------------------------------------
-- rate_limits — fixed-window counters for sensitive endpoints (server-only).
-- Used through public.consume_rate_limit(); works across serverless instances.
-- ----------------------------------------------------------------------------
create table public.rate_limits (
  bucket_key text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  primary key (bucket_key, window_start)
);

create index rate_limits_window_start_idx on public.rate_limits (window_start);

create or replace function public.consume_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns table (allowed boolean, remaining integer, retry_after_seconds integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_window_start timestamptz;
  v_reset timestamptz;
  v_count integer;
begin
  if p_key is null or char_length(p_key) = 0 or char_length(p_key) > 200 then
    raise exception 'invalid rate limit key';
  end if;
  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'invalid rate limit configuration';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from v_now) / p_window_seconds) * p_window_seconds);
  v_reset := v_window_start + make_interval(secs => p_window_seconds);

  insert into public.rate_limits as rl (bucket_key, window_start, count)
  values (p_key, v_window_start, 1)
  on conflict (bucket_key, window_start) do update set count = rl.count + 1
  returning rl.count into v_count;

  -- Opportunistic cleanup so the table never grows without bound.
  if random() < 0.02 then
    delete from public.rate_limits where window_start < v_now - interval '1 day';
  end if;

  allowed := v_count <= p_limit;
  remaining := greatest(p_limit - v_count, 0);
  retry_after_seconds := greatest(1, ceil(extract(epoch from (v_reset - v_now)))::integer);
  return next;
end;
$$;

-- ----------------------------------------------------------------------------
-- Invitation redemption — atomic use counting (server-only, service role)
-- ----------------------------------------------------------------------------

-- Atomically consume one use of an invitation. Returns true when a use was
-- claimed. All validity rules (not revoked, not expired, uses remaining) are
-- re-checked inside the same UPDATE so concurrent joins cannot over-redeem.
create or replace function public.claim_room_invitation(p_invitation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  update public.room_invitations
     set use_count = use_count + 1,
         last_used_at = now()
   where id = p_invitation_id
     and revoked_at is null
     and (expires_at is null or expires_at > now())
     and (max_uses is null or use_count < max_uses);

  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$$;

-- Compensating action: give a claimed use back when the membership could not
-- be written (for example because the user was already a member).
create or replace function public.release_room_invitation_use(p_invitation_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.room_invitations
     set use_count = greatest(use_count - 1, 0)
   where id = p_invitation_id;
$$;
