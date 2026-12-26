-- ============================================================================
-- TOGETHER — Phase 6: Advanced File Experience & Productivity
-- File version history
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Add version tracking to the files table
-- ----------------------------------------------------------------------------
-- We add version-related columns to track file versions. The current 'name' and
-- 'mime_type' represent the current version. Previous versions are tracked via
-- a separate approach: when a new version is uploaded, the old file row is
-- preserved (if needed) or a new row is created with version metadata.
-- ----------------------------------------------------------------------------
-- Add version column: represents the current version number for the file.
-- ----------------------------------------------------------------------------
alter table public.files
  add column version integer not null default 1
    constraint files_version_positive check (version >= 1);

-- Add is_current_version flag: marks which file row is the current version.
-- When a new upload overwrites, the previous row gets is_current_version = false.
-- ----------------------------------------------------------------------------
alter table public.files
  add column is_current_version boolean not null default true;

-- Add previous_version_id: links to the prior version of the file.
-- Null if this is the first version or the previous version has been purged.
-- ----------------------------------------------------------------------------
alter table public.files
  add column previous_version_id uuid
    references public.files (id) on delete set null;

-- Add version_uploaded_at: when this specific version was uploaded.
-- ----------------------------------------------------------------------------
alter table public.files
  add column version_uploaded_at timestamptz
    default now();

-- Add version_uploader_id: who uploaded this specific version.
-- ----------------------------------------------------------------------------
alter table public.files
  add column version_uploader_id uuid
    references public.profiles (id) on delete set null;

-- ----------------------------------------------------------------------------
-- Indexes for version queries
-- ----------------------------------------------------------------------------
create index if not exists files_version_idx on public.files (version);
create index if not exists files_current_idx on public.files (room_id, is_current_version desc, created_at desc);
create index if not exists files_prev_version_idx on public.files (previous_version_id);

-- ----------------------------------------------------------------------------
-- Update RLS policies to account for new columns (no behavioral change)
-- ----------------------------------------------------------------------------
-- The existing "files_select_ready_members" policy still applies. The new
-- columns are for version tracking and are read along with the existing columns.

-- ----------------------------------------------------------------------------
-- Add comment explaining the version schema
-- ----------------------------------------------------------------------------
comment on column public.files.version is
  'Current version number. Increments when a newer version is uploaded.';
comment on column public.files.is_current_version is
  'True if this row represents the current/latest version of the file.';
comment on column public.files.previous_version_id is
  'UUID of the previous file version, or null if this is the first version.';
comment on column public.files.version_uploaded_at is
  'When this version was uploaded.';
comment on column public.files.version_uploader_id is
  'Who uploaded this version.';

-- ----------------------------------------------------------------------------
-- Grant service_role permissions on new columns (implicit via existing grants)
-- ----------------------------------------------------------------------------
grant all on table public.files to service_role;