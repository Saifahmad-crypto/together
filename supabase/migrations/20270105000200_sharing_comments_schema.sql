-- ============================================================================
-- TOGETHER — Phase 7: Advanced Collaboration & Workspace Experience
-- File sharing and comments system
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Create file shares table — tracks files shared with users (even non-members
-- where the invitation system handles access).
-- ----------------------------------------------------------------------------
create table public.file_shares (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.files (id) on delete cascade,
  room_id uuid references public.rooms (id) on delete set null,
  shared_with_user_id uuid references public.profiles (id) on delete set null,
  shared_by_user_id uuid not null references public.profiles (id) on delete set null,
  permission_type text not null
    constraint file_shares_permission_type_valid check (
      permission_type in ('view', 'download', 'edit')
    ),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- ----------------------------------------------------------------------------
-- Indexes for file share lookups
-- ----------------------------------------------------------------------------
create index if not exists file_shares_file_idx on public.file_shares (file_id);
create index if not exists file_shares_user_idx on public.file_shares (shared_with_user_id);
create index if not exists file_shares_room_idx on public.file_shares (room_id);
create index if not exists file_shares_shared_by_idx on public.file_shares (shared_by_user_id);
create index if not exists file_shares_expires_idx on public.file_shares (expires_at) where expires_at is not null;

-- ----------------------------------------------------------------------------
-- RLS: users can see shares relevant to them
-- ----------------------------------------------------------------------------
alter table public.file_shares enable row level security;
alter table public.file_shares force row level security;

revoke all on table public.file_shares from public, anon, authenticated;

-- Users can see shares where they are the recipient or the sharer can see their own shares
create policy "file_shares_select_own_or_recipient"
  on public.file_shares for select
  to authenticated
  using (
    (shared_by_user_id = (select auth.uid()))
    or (shared_with_user_id = (select auth.uid()))
    or (public.is_room_member(room_id) and file_id in (
      select file_id from public.files where room_id = file_shares.room_id
    ))
  );

create policy "file_shares_insert_own"
  on public.file_shares for insert
  to authenticated
  with check (shared_by_user_id = (select auth.uid()));

create policy "file_shares_delete_own"
  on public.file_shares for delete
  to authenticated
  using (shared_by_user_id = (select auth.uid()));

grant all on table public.file_shares to service_role;

-- ----------------------------------------------------------------------------
-- Create comments table — comments on files
-- ----------------------------------------------------------------------------
create table public.file_comments (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.files (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  parent_comment_id uuid references public.file_comments (id) on delete cascade,
  content text not null
    constraint file_comments_content_length check (char_length(trim(content)) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Indexes for comment lookups
-- ----------------------------------------------------------------------------
create index if not exists file_comments_file_idx on public.file_comments (file_id);
create index if not exists file_comments_user_idx on public.file_comments (user_id);
create index if not exists file_comments_parent_idx on public.file_comments (parent_comment_id);

-- ----------------------------------------------------------------------------
-- RLS: users can see comments on files they can access
-- ----------------------------------------------------------------------------
alter table public.file_comments enable row level security;
alter table public.file_comments force row level security;

revoke all on table public.file_comments from public, anon, authenticated;

create policy "file_comments_select_accessible"
  on public.file_comments for select
  to authenticated
  using (
    -- Users can see comments on files in rooms they belong to
    exists (
      select 1 from public.files f
      where f.id = file_id
      and public.is_room_member(f.room_id)
    )
    -- Or the comment author themselves
    or user_id = (select auth.uid())
  );

create policy "file_comments_insert_own"
  on public.file_comments for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy "file_comments_delete_own"
  on public.file_comments for delete
  to authenticated
  using (user_id = (select auth.uid()));

grant all on table public.file_comments to service_role;

-- ----------------------------------------------------------------------------
-- Update files table: add comment_count for quick querying (optional, can
-- also count on the fly). We'll keep it simple and count on the fly.
-- ----------------------------------------------------------------------------
-- No column addition needed — comments are tracked separately.

-- ----------------------------------------------------------------------------
-- Update room_activity: add file comment and file share event types
-- ----------------------------------------------------------------------------
-- The room_activity table already has a type constraint. Let's add the new types.
-- First, drop and recreate the constraint:
-- ----------------------------------------------------------------------------
alter table public.room_activity
  drop constraint room_activity_type_valid;

alter table public.room_activity
  add constraint room_activity_type_valid check (
    type in (
      'room_created', 'member_joined', 'member_left', 'invite_created', 'invite_revoked',
      'file_uploaded', 'file_deleted', 'file_comment_added', 'file_comment_edited',
      'file_comment_deleted', 'file_shared', 'file_share_revoked', 'room_pinned',
      'room_archived', 'room_restored', 'system'
    )
  );

-- ----------------------------------------------------------------------------
-- Grant service_role all permissions
-- ----------------------------------------------------------------------------
grant all on table public.file_shares to service_role;
grant all on table public.file_comments to service_role;