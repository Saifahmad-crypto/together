-- ============================================================================
-- TOGETHER — Phase 6: Advanced File Experience & Productivity
-- Favorites / Starred Files (user-specific)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Create user favorites table — each user can star files they have access to.
-- A unique constraint ensures a user can only star a file once.
-- ----------------------------------------------------------------------------
create table public.favorites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  file_id uuid not null references public.files (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Unique constraint: a user can only star a file once
-- ----------------------------------------------------------------------------
create unique index if not exists favorites_user_file_unique
  on public.favorites (user_id, file_id);

-- ----------------------------------------------------------------------------
-- Indexes for favorite lookups
-- ----------------------------------------------------------------------------
create index if not exists favorites_user_idx on public.favorites (user_id);
create index if not exists favorites_file_idx on public.favorites (file_id);

-- ----------------------------------------------------------------------------
-- RLS: users can only read/write their own favorites
-- ----------------------------------------------------------------------------
alter table public.favorites enable row level security;
alter table public.favorites force row level security;

revoke all on table public.favorites from public, anon, authenticated;

create policy "favorites_select_own"
  on public.favorites for select
  to authenticated
  using (user_id = (select auth.uid()));

create policy "favorites_insert_own"
  on public.favorites for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy "favorites_delete_own"
  on public.favorites for delete
  to authenticated
  using (user_id = (select auth.uid()));

grant all on table public.favorites to service_role;

-- ----------------------------------------------------------------------------
-- Comment explaining the schema
-- ----------------------------------------------------------------------------
comment on table public.favorites is
  'User-specific favorites/starred files. A user can star files they can access.';
comment on column public.favorites.user_id is
  'The user who starred the file';
comment on column public.favorites.file_id is
  'The file that was starred';