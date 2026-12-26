-- ============================================================================
-- TOGETHER — Phase 6: Advanced File Experience & Productivity
-- Recently Accessed Files (user-specific, per-room)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Create user recent files tracking table.
-- Tracks when a user opened, previewed, or downloaded a file.
-- ----------------------------------------------------------------------------
create table public.recent_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  file_id uuid not null references public.files (id) on delete cascade,
  room_id uuid not null references public.rooms (id) on delete cascade,
  activity_type text not null
    constraint recent_files_activity_type_valid check (
      activity_type in ('opened', 'previewed', 'downloaded')
    ),
  accessed_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Indexes for recent file lookups
-- ----------------------------------------------------------------------------
create index if not exists recent_files_user_idx on public.recent_files (user_id);
create index if not exists recent_files_file_idx on public.recent_files (file_id);
create index if not exists recent_files_room_idx on public.recent_files (room_id);
create index if not exists recent_files_activity_idx on public.recent_files (activity_type);
create index if not exists recent_files_accessed_idx on public.recent_files (accessed_at desc);

-- ----------------------------------------------------------------------------
-- RLS: users can only read/write their own recent file activity
-- ----------------------------------------------------------------------------
alter table public.recent_files enable row level security;
alter table public.recent_files force row level security;

revoke all on table public.recent_files from public, anon, authenticated;

create policy "recent_files_select_own"
  on public.recent_files for select
  to authenticated
  using (user_id = (select auth.uid()));

create policy "recent_files_insert_own"
  on public.recent_files for insert
  to authenticated;

create policy "recent_files_delete_own"
  on public.recent_files for delete
  to authenticated
  using (user_id = (select auth.uid()));

grant all on table public.recent_files to service_role;

-- ----------------------------------------------------------------------------
-- Comment explaining the schema
-- ----------------------------------------------------------------------------
comment on table public.recent_files is
  'User-specific recently accessed files tracking. Records when files are opened, previewed, or downloaded.';
comment on column public.recent_files.user_id is
  'The user who accessed the file';
comment on column public.recent_files.file_id is
  'The file that was accessed';
comment on column public.recent_files.activity_type is
  'Type of activity: opened, previewed, or downloaded';
comment on column public.recent_files.accessed_at is
  'When the activity was recorded';