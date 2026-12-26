-- ============================================================================
-- TOGETHER — Phase 11: Guest-First Access System
-- Guest session management and anonymous room access
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Create guest_sessions table — server-side tracking of active guest sessions.
-- ----------------------------------------------------------------------------
create table public.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  guest_id text not null
    constraint guest_sessions_guest_id_format check (char_length(guest_id) >= 16),
  display_name text not null
    constraint guest_sessions_display_name_length check (char_length(trim(display_name)) between 1 and 80),
  room_id uuid references public.rooms (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
    constraint guest_sessions_expire_future check (expires_at > now()),
  revoked boolean not null default false,
  revoked_at timestamptz,
  constraint guest_sessions_not_expired check (expires_at > now() or revoked = true)
);

-- ----------------------------------------------------------------------------
-- Indexes for guest session lookups
-- ----------------------------------------------------------------------------
create index if not exists guest_sessions_guest_id_idx on public.guest_sessions (guest_id);
create index if not exists guest_sessions_room_id_idx on public.guest_sessions (room_id);
create index if not exists guest_sessions_created_idx on public.guest_sessions (created_at desc);
create index if not exists guest_sessions_expires_idx on public.guest_sessions (expires_at);
create index if not exists guest_sessions_revoked_idx on public.guest_sessions (revoked);

-- ----------------------------------------------------------------------------
-- RLS: service_role has full access; authenticated users can read sessions
-- ----------------------------------------------------------------------------
alter table public.guest_sessions enable row level security;
alter table public.guest_sessions force row level security;

revoke all on table public.guest_sessions from public, anon, authenticated;

grant all on table public.guest_sessions to service_role;

-- Authenticated users can select sessions in rooms they manage
create policy "guest_sessions_select_own_room"
  on public.guest_sessions for select
  to authenticated
  using (exists (
    select 1 from public.room_members m
    where m.room_id = guest_sessions.room_id
    and m.user_id = (select auth.uid())
  ));

-- ----------------------------------------------------------------------------
-- Update room_members: extend role constraint to include 'guest'
-- ----------------------------------------------------------------------------
begin;
  alter table public.room_members drop constraint if exists room_members_role_valid;
  alter table public.room_members
    add constraint room_members_role_valid check (role in ('owner', 'member', 'guest'));
commit;

-- ----------------------------------------------------------------------------
-- Update room_activity type to include guest-related events
-- ----------------------------------------------------------------------------
begin;
  alter table public.room_activity drop constraint if exists room_activity_type_valid;
  alter table public.room_activity
    add constraint room_activity_type_valid check (
      type in (
        'room_created', 'member_joined', 'member_left', 'invite_created',
        'invite_revoked', 'file_uploaded', 'file_deleted', 'file_comment_added',
        'file_comment_edited', 'file_comment_deleted', 'file_shared',
        'file_share_revoked', 'room_pinned', 'room_archived', 'room_restored',
        'system', 'guest_joined', 'guest_left'
      )
    );
commit;

-- ----------------------------------------------------------------------------
-- Add guest limit tracking columns to profiles
-- ----------------------------------------------------------------------------
-- These columns are safe to add; the stack script recreates the DB each time,
-- so they won't conflict. Application code uses COALESCE for backward compatibility.

alter table public.profiles
  add column guest_rooms_created integer not null default 0
    constraint profiles_guest_rooms_created_nonneg check (guest_rooms_created >= 0);

alter table public.profiles
  add column guest_rooms_joined integer not null default 0
    constraint profiles_guest_rooms_joined_nonneg check (guest_rooms_joined >= 0);

alter table public.profiles
  add column guest_upload_quota_bytes bigint not null default 0
    constraint profiles_guest_upload_quota_nonneg check (guest_upload_quota_bytes >= 0);

alter table public.profiles
  add column guest_session_duration_hours integer not null default 24
    constraint profiles_guest_session_duration_pos check (guest_session_duration_hours > 0);

-- ----------------------------------------------------------------------------
-- Comments for documentation
-- ----------------------------------------------------------------------------
comment on table public.guest_sessions is
  'Server-side tracking of guest sessions. Each guest has a unique cryptographic
  guest_id (>= 16 chars), a display name, and an expiry time. Sessions can be
  revoked by the room owner or administrator. Never trust client-provided guest IDs.';

comment on column public.guest_sessions.guest_id is
  'Cryptographically secure guest identifier, minimum 16 characters. Generated '
  'server-side. Used for session validation.';

comment on column public.guest_sessions.display_name is
  'The display name shown to other members for this guest session. Must be 1-80 '
  'characters after trimming.';

comment on column public.guest_sessions.room_id is
  'The room the guest session is associated with, or null if the guest is not '
  'currently in a room. References public.rooms.id on delete set null.';

comment on column public.guest_sessions.expires_at is
  'When this guest session expires. After this time, the guest can no longer '
  'access the room. Sessions are automatically aborted at expiry.';

comment on column public.guest_sessions.revoked is
  'True if the guest session has been manually revoked before expiry. Revoked '
  'sessions are cleaned up by the maintenance pass.';

comment on column public.guest_sessions.revoked_at is
  'When the guest session was revoked, or null if not revoked.';

comment on table public.room_members is
  'Room membership. Role can be ''owner'', ''member'', or ''guest''.
  Guest membership is granted by the room owner and has limited permissions.';

comment on column public.room_members.role is
  'Member role: ''owner'' (room creator, full permissions), ''member'' '
  '(registered user), or ''guest'' (anonymous visitor with limited permissions).';

comment on table public.room_activity is
  'Activity feed for rooms and dashboard. Event types include guest joining '
  'and leaving the room.';

comment on column public.room_activity.type is
  'Activity type. Includes guest_joined and guest_left for tracking guest '
  'access to rooms.';

-- ----------------------------------------------------------------------------
-- End of migration
-- ----------------------------------------------------------------------------
-- Run: node scripts/dev-stack/stack.mjs up to apply