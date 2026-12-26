-- ============================================================================
-- TOGETHER — Phase 2 Row Level Security & privileges
--
-- Threat model for browser-facing roles (anon, authenticated):
--   * anon gets NO access to any Phase 2 table or function.
--   * authenticated can SELECT:
--       - ready, non-expired files in rooms they belong to,
--       - their own upload sessions in rooms they belong to,
--       - download history of rooms they belong to.
--   * authenticated can never INSERT / UPDATE / DELETE any Phase 2 table.
--     Upload authorization, quota reservation, completion, deletion and
--     history are all written by the server (service role) after verifying the
--     caller's session and room membership. RLS is defence in depth.
--   * file_deletion_jobs is server-only (zero client visibility).
-- ============================================================================

alter table public.files enable row level security;
alter table public.upload_sessions enable row level security;
alter table public.file_downloads enable row level security;
alter table public.file_deletion_jobs enable row level security;

alter table public.files force row level security;
alter table public.upload_sessions force row level security;
alter table public.file_downloads force row level security;
alter table public.file_deletion_jobs force row level security;

-- ----------------------------------------------------------------------------
-- Table privileges — start from a clean slate.
-- ----------------------------------------------------------------------------
revoke all on table public.files from public, anon, authenticated;
revoke all on table public.upload_sessions from public, anon, authenticated;
revoke all on table public.file_downloads from public, anon, authenticated;
revoke all on table public.file_deletion_jobs from public, anon, authenticated;

grant select on table public.files to authenticated;
grant select on table public.upload_sessions to authenticated;
grant select on table public.file_downloads to authenticated;

grant all on table public.files to service_role;
grant all on table public.upload_sessions to service_role;
grant all on table public.file_downloads to service_role;
grant all on table public.file_deletion_jobs to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ----------------------------------------------------------------------------
-- Function privileges — server-only RPCs.
-- ----------------------------------------------------------------------------
revoke all on function public.files_enqueue_deletion_job() from public, anon, authenticated;
revoke all on function public.reserve_upload(uuid, uuid, text, text, text, bigint, text, integer, integer, bigint, bigint, bigint, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.complete_upload_record(uuid, uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.get_storage_usage(uuid, uuid, bigint, bigint) from public, anon, authenticated;
revoke all on function public.expire_files() from public, anon, authenticated;
revoke all on function public.abort_expired_upload_sessions(integer) from public, anon, authenticated;

grant execute on function public.files_enqueue_deletion_job() to service_role;
grant execute on function public.reserve_upload(uuid, uuid, text, text, text, bigint, text, integer, integer, bigint, bigint, bigint, timestamptz, timestamptz) to service_role;
grant execute on function public.complete_upload_record(uuid, uuid, bigint, text) to service_role;
grant execute on function public.get_storage_usage(uuid, uuid, bigint, bigint) to service_role;
grant execute on function public.expire_files() to service_role;
grant execute on function public.abort_expired_upload_sessions(integer) to service_role;

-- ----------------------------------------------------------------------------
-- files: members see only ready, non-expired files in their rooms.
--   No client INSERT / UPDATE / DELETE policies exist on purpose.
-- ----------------------------------------------------------------------------
create policy "files_select_ready_members"
  on public.files for select
  to authenticated
  using (
    status = 'ready'
    and (expires_at is null or expires_at > now())
    and public.is_room_member(room_id)
  );

-- ----------------------------------------------------------------------------
-- upload_sessions: an uploader can inspect only their own sessions in rooms
-- they still belong to. Writes happen server-side only.
-- ----------------------------------------------------------------------------
create policy "upload_sessions_select_own"
  on public.upload_sessions for select
  to authenticated
  using (
    uploader_id = (select auth.uid())
    and public.is_room_member(room_id)
  );

-- ----------------------------------------------------------------------------
-- file_downloads: download history is readable by members of the room.
--   Written by the server only.
-- ----------------------------------------------------------------------------
create policy "file_downloads_select_members"
  on public.file_downloads for select
  to authenticated
  using (public.is_room_member(room_id));

-- ----------------------------------------------------------------------------
-- file_deletion_jobs: RLS enabled, zero policies → invisible to clients.
-- ----------------------------------------------------------------------------
