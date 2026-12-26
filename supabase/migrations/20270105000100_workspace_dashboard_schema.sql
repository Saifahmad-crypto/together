-- ============================================================================
-- TOGETHER — Phase 7: Advanced Collaboration & Workspace Experience
-- Personal Workspace Dashboard data structures
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Ensure rooms table has necessary columns for dashboard (verify existing)
-- ----------------------------------------------------------------------------
-- The rooms table already exists from Phase 1 with: id, code, name, description,
-- owner_id, is_private, created_at, updated_at

-- ----------------------------------------------------------------------------
-- Verify profiles table has storage quota (already added in Phase 2)
-- ----------------------------------------------------------------------------
-- profiles.storage_quota_bytes added in 20261225000100_schema.sql

-- ----------------------------------------------------------------------------
-- Verify rooms.storage_quota_bytes exists (already added in Phase 2)
-- ----------------------------------------------------------------------------
-- rooms.storage_quota_bytes added in 20261225000100_schema.sql

-- ----------------------------------------------------------------------------
-- File download tracking already exists from Phase 2 (file_downloads table)
-- ----------------------------------------------------------------------------
-- file_downloads tracks: id, file_id, room_id, user_id, user_name, file_name, kind, bytes, downloaded_at

-- ----------------------------------------------------------------------------
-- Favorites already exist from Phase 6 (favorites table)
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- Recent files already exist from Phase 6 (recent_files table)
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- Ensure room_activity exists from Phase 1-2 for activity tracking
-- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- No new tables needed for workspace dashboard — reuse existing schema
-- The dashboard will query existing tables with proper RLS.
-- ----------------------------------------------------------------------------
comment on table public.rooms is
  'Rooms dashboard can query: member count, ownership, privacy status';
comment on table public.profiles is
  'Dashboard can query: storage quota, user info';
comment on table public.files is
  'Dashboard can query: file count, storage usage, categories, versions';
comment on table public.room_activity is
  'Dashboard can query: activity events';
comment on table public.file_downloads is
  'Dashboard can query: download history';
comment on table public.favorites is
  'Dashboard can query: user favorites';
comment on table public.recent_files is
  'Dashboard can query: recent activity';

-- ----------------------------------------------------------------------------
-- Grant service_role access (already existing)
-- ----------------------------------------------------------------------------
grant all on table public.rooms to service_role;
grant all on table public.profiles to service_role;
grant all on table public.files to service_role;
grant all on table public.room_activity to service_role;
grant all on table public.file_downloads to service_role;
grant all on table public.favorites to service_role;
grant all on table public.recent_files to service_role;