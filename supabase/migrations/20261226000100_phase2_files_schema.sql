-- ============================================================================
-- TOGETHER — Phase 2 schema: Cloud File Sharing Engine
-- files · upload_sessions · file_downloads · file_deletion_jobs
--
-- Design notes:
--   * No binary data ever lives in PostgreSQL. Bucket objects are addressed by
--     a server-generated `storage_key` of the form rooms/<room uuid>/<file uuid>.
--   * A file row is created as `uploading` when an upload is authorized. That
--     row reserves quota immediately and is the single source of truth for
--     size / MIME / room / uploader — the browser is never trusted with them.
--   * Rows are soft-deleted (`deletion_pending` → `deleted`) so download and
--     upload history survives. Actual bucket objects are removed by retryable
--     rows in `file_deletion_jobs`.
--   * Room / account quota defaults are configuration (server env), while
--     `rooms.storage_quota_bytes` and `profiles.storage_quota_bytes` override
--     them per room / per account.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Quota overrides
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column storage_quota_bytes bigint
    constraint profiles_storage_quota_positive check (storage_quota_bytes is null or storage_quota_bytes > 0);

alter table public.rooms
  add column storage_quota_bytes bigint
    constraint rooms_storage_quota_positive check (storage_quota_bytes is null or storage_quota_bytes > 0);

-- ----------------------------------------------------------------------------
-- Room activity now also records file events
-- ----------------------------------------------------------------------------
alter table public.room_activity
  drop constraint room_activity_type_valid;
alter table public.room_activity
  add constraint room_activity_type_valid check (
    type in (
      'room_created', 'member_joined', 'member_left', 'invite_created', 'invite_revoked',
      'file_uploaded', 'file_deleted'
    )
  );

-- ----------------------------------------------------------------------------
-- files
-- ----------------------------------------------------------------------------
create table public.files (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  uploader_id uuid references public.profiles (id) on delete set null,
  uploader_name text not null default ''
    constraint files_uploader_name_length check (char_length(uploader_name) <= 60),
  storage_key text not null
    constraint files_storage_key_unique unique
    constraint files_storage_key_format check (storage_key ~ '^rooms/[0-9a-f-]{36}/[0-9a-f-]{36}$'),
  original_name text not null
    constraint files_original_name_length check (char_length(original_name) between 1 and 255),
  name text not null
    constraint files_name_length check (char_length(name) between 1 and 255),
  mime_type text not null
    constraint files_mime_type_length check (char_length(mime_type) between 1 and 127),
  category text not null
    constraint files_category_valid check (
      category in ('image', 'pdf', 'audio', 'video', 'text', 'document', 'archive', 'other')
    ),
  size_bytes bigint not null
    constraint files_size_non_negative check (size_bytes >= 0),
  status text not null default 'uploading'
    constraint files_status_valid check (status in ('uploading', 'ready', 'deletion_pending', 'deleted')),
  upload_mode text not null default 'single'
    constraint files_upload_mode_valid check (upload_mode in ('single', 'multipart')),
  multipart_upload_id text,
  etag text,
  download_count integer not null default 0
    constraint files_download_count_non_negative check (download_count >= 0),
  expires_at timestamptz,
  completed_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id) on delete set null,
  deletion_reason text
    constraint files_deletion_reason_valid check (
      deletion_reason is null or deletion_reason in (
        'user_deleted', 'owner_deleted', 'room_deleted', 'account_deleted', 'expired',
        'upload_aborted', 'upload_expired', 'row_deleted'
      )
    ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index files_room_active_idx on public.files (room_id, status, created_at desc);
create index files_room_category_idx on public.files (room_id, category) where status = 'ready';
create index files_uploader_status_idx on public.files (uploader_id, status);
create index files_expiry_idx on public.files (expires_at) where status = 'ready' and expires_at is not null;
create index files_status_idx on public.files (status);
-- Active filenames are unique per room (case-insensitive); deleted rows don't
-- block re-uploading a file with the same name.
create unique index files_room_active_name_unique
  on public.files (room_id, lower(name))
  where status in ('uploading', 'ready', 'deletion_pending');

create trigger files_set_updated_at
  before update on public.files
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- upload_sessions
--   One resumable session per file row. Multipart progress (verified part
--   numbers + ETags) lives in `parts`, so a client that lost its connection or
--   reloaded the page can continue without re-uploading completed parts.
-- ----------------------------------------------------------------------------
create table public.upload_sessions (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null
    constraint upload_sessions_file_unique unique
    references public.files (id) on delete cascade,
  room_id uuid not null references public.rooms (id) on delete cascade,
  uploader_id uuid references public.profiles (id) on delete set null,
  status text not null default 'active'
    constraint upload_sessions_status_valid check (status in ('active', 'completed', 'aborted', 'expired')),
  upload_mode text not null
    constraint upload_sessions_mode_valid check (upload_mode in ('single', 'multipart')),
  declared_size_bytes bigint not null
    constraint upload_sessions_declared_size_non_negative check (declared_size_bytes >= 0),
  part_size_bytes integer
    constraint upload_sessions_part_size_positive check (part_size_bytes is null or part_size_bytes > 0),
  part_count integer
    constraint upload_sessions_part_count_positive check (part_count is null or part_count > 0),
  r2_upload_id text,
  parts jsonb not null default '[]'::jsonb
    constraint upload_sessions_parts_array check (jsonb_typeof(parts) = 'array'),
  expires_at timestamptz not null,
  last_activity_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index upload_sessions_room_idx on public.upload_sessions (room_id, uploader_id, status);
create index upload_sessions_expiry_idx on public.upload_sessions (status, expires_at);

create trigger upload_sessions_set_updated_at
  before update on public.upload_sessions
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- file_downloads — immutable download history (single files and ZIP batches)
-- ----------------------------------------------------------------------------
create table public.file_downloads (
  id bigint generated always as identity primary key,
  file_id uuid references public.files (id) on delete set null,
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid references public.profiles (id) on delete set null,
  user_name text not null default '',
  file_name text not null,
  kind text not null default 'single'
    constraint file_downloads_kind_valid check (kind in ('single', 'zip')),
  bytes bigint not null
    constraint file_downloads_bytes_non_negative check (bytes >= 0),
  downloaded_at timestamptz not null default now()
);

create index file_downloads_room_idx on public.file_downloads (room_id, downloaded_at desc);
create index file_downloads_file_idx on public.file_downloads (file_id, downloaded_at desc);
create index file_downloads_user_idx on public.file_downloads (user_id, downloaded_at desc);

-- ----------------------------------------------------------------------------
-- file_deletion_jobs — retryable outbox for bucket cleanup
--   The database rows are the durable record; a worker (inline after delete,
--   or the authenticated maintenance endpoint / cron) aborts in-flight
--   multipart uploads and deletes the object, retrying with backoff.
-- ----------------------------------------------------------------------------
create table public.file_deletion_jobs (
  id bigint generated always as identity primary key,
  file_id uuid references public.files (id) on delete set null,
  room_id uuid references public.rooms (id) on delete set null,
  storage_key text not null,
  r2_upload_id text,
  reason text not null default 'user_deleted'
    constraint file_deletion_jobs_reason_valid check (
      reason in (
        'user_deleted', 'owner_deleted', 'room_deleted', 'account_deleted', 'expired',
        'upload_aborted', 'upload_expired', 'row_deleted'
      )
    ),
  status text not null default 'pending'
    constraint file_deletion_jobs_status_valid check (status in ('pending', 'processing', 'done', 'failed')),
  attempts integer not null default 0
    constraint file_deletion_jobs_attempts_non_negative check (attempts >= 0),
  max_attempts integer not null default 5
    constraint file_deletion_jobs_max_attempts_positive check (max_attempts > 0),
  last_error text,
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index file_deletion_jobs_due_idx on public.file_deletion_jobs (status, run_after);
create index file_deletion_jobs_file_idx on public.file_deletion_jobs (file_id);
create index file_deletion_jobs_key_idx on public.file_deletion_jobs (storage_key);

create trigger file_deletion_jobs_set_updated_at
  before update on public.file_deletion_jobs
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Durability trigger: whenever a file row disappears without having gone
-- through the normal soft-delete → job flow (room deletion, account deletion,
-- upload abort, manual SQL cleanup), enqueue a cleanup job automatically.
-- ----------------------------------------------------------------------------
create or replace function public.files_enqueue_deletion_job()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.storage_key is not null and old.status <> 'deleted' then
    if not exists (
      select 1 from public.file_deletion_jobs j
      where j.storage_key = old.storage_key
        and j.status in ('pending', 'processing')
    ) then
      insert into public.file_deletion_jobs (storage_key, r2_upload_id, reason, status)
      values (
        old.storage_key,
        old.multipart_upload_id,
        case when old.status = 'uploading' then 'upload_aborted' else 'row_deleted' end,
        'pending'
      );
    end if;
  end if;
  return old;
end;
$$;

create trigger files_enqueue_deletion_job
  after delete on public.files
  for each row execute function public.files_enqueue_deletion_job();

-- ----------------------------------------------------------------------------
-- reserve_upload — atomically authorize an upload and reserve quota.
--   Serializes on the room row so concurrent inits cannot overshoot room
--   quota or grab the same duplicate filename. Service role only.
--   Raises 'QUOTA_EXCEEDED:room' / 'QUOTA_EXCEEDED:account' /
--   'FILE_TOO_LARGE' / 'ROOM_NOT_FOUND' / 'UPLOAD_FORBIDDEN'.
-- ----------------------------------------------------------------------------
create or replace function public.reserve_upload(
  p_room_id uuid,
  p_uploader_id uuid,
  p_file_name text,
  p_mime_type text,
  p_category text,
  p_size_bytes bigint,
  p_upload_mode text,
  p_part_size_bytes integer,
  p_part_count integer,
  p_max_file_size bigint,
  p_default_room_quota bigint,
  p_default_account_quota bigint,
  p_session_expires_at timestamptz,
  p_file_expires_at timestamptz
)
returns table (
  file_id uuid,
  upload_id uuid,
  storage_key text,
  final_name text,
  original_name text,
  expires_at timestamptz,
  session_expires_at timestamptz,
  room_usage_bytes bigint,
  account_usage_bytes bigint,
  room_quota_bytes bigint,
  account_quota_bytes bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.rooms%rowtype;
  v_profile public.profiles%rowtype;
  v_room_quota bigint;
  v_account_quota bigint;
  v_room_usage bigint;
  v_account_usage bigint;
  v_file_id uuid := gen_random_uuid();
  v_upload_id uuid := gen_random_uuid();
  v_key text;
  v_name text := btrim(p_file_name);
  v_base text;
  v_ext text;
  v_candidate text;
  v_n integer := 0;
  v_uploader_name text;
begin
  if p_uploader_id is null or not exists (
    select 1 from public.room_members m
    where m.room_id = p_room_id and m.user_id = p_uploader_id
  ) then
    raise exception 'UPLOAD_FORBIDDEN';
  end if;

  -- (PostgreSQL text cannot contain NUL bytes, so only length/blankness matter here.)
  if v_name is null or char_length(v_name) < 1 or char_length(v_name) > 255
     or v_name ~ E'[\x01-\x1f\x7f]' then
    raise exception 'INVALID_FILE_NAME';
  end if;

  if p_size_bytes is null or p_size_bytes < 0 then
    raise exception 'INVALID_FILE_SIZE';
  end if;
  if p_max_file_size is null or p_max_file_size < 1 or p_size_bytes > p_max_file_size then
    raise exception 'FILE_TOO_LARGE';
  end if;
  if p_upload_mode not in ('single', 'multipart') then
    raise exception 'INVALID_UPLOAD_MODE';
  end if;
  if p_upload_mode = 'multipart' and (
    p_part_size_bytes is null or p_part_size_bytes < 1 or p_part_count is null or p_part_count < 1 or p_part_count > 10000
  ) then
    raise exception 'INVALID_MULTIPART_CONFIG';
  end if;
  if p_session_expires_at is null or p_session_expires_at <= now() then
    raise exception 'INVALID_SESSION_EXPIRY';
  end if;

  -- Serialize reservations for this room.
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found then
    raise exception 'ROOM_NOT_FOUND';
  end if;

  select * into v_profile from public.profiles where id = p_uploader_id;
  if not found then
    raise exception 'UPLOAD_FORBIDDEN';
  end if;

  v_room_quota := coalesce(v_room.storage_quota_bytes, p_default_room_quota);
  v_account_quota := coalesce(v_profile.storage_quota_bytes, p_default_account_quota);

  select coalesce(sum(f.size_bytes), 0) into v_room_usage
  from public.files f
  where f.room_id = p_room_id
    and f.status in ('uploading', 'ready', 'deletion_pending');

  select coalesce(sum(f.size_bytes), 0) into v_account_usage
  from public.files f
  where f.uploader_id = p_uploader_id
    and f.status in ('uploading', 'ready', 'deletion_pending');

  if v_room_usage + p_size_bytes > v_room_quota then
    raise exception 'QUOTA_EXCEEDED:room';
  end if;
  if v_account_usage + p_size_bytes > v_account_quota then
    raise exception 'QUOTA_EXCEEDED:account';
  end if;

  -- Duplicate names: "report.pdf" → "report (1).pdf" → "report (2).pdf" …
  v_ext := substring(v_name from '(\.[A-Za-z0-9]{1,16})$');
  v_base := case when v_ext is null then v_name else left(v_name, char_length(v_name) - char_length(v_ext)) end;
  if v_base = '' then
    v_base := v_name;
    v_ext := null;
  end if;
  v_candidate := v_name;
  while exists (
    select 1 from public.files f
    where f.room_id = p_room_id
      and f.status in ('uploading', 'ready', 'deletion_pending')
      and lower(f.name) = lower(v_candidate)
  ) loop
    v_n := v_n + 1;
    v_candidate := left(v_base, greatest(1, 255 - char_length(' (' || v_n || ')' || coalesce(v_ext, ''))))
      || ' (' || v_n || ')' || coalesce(v_ext, '');
  end loop;

  v_key := 'rooms/' || p_room_id::text || '/' || v_file_id::text;
  v_uploader_name := left(coalesce(nullif(btrim(v_profile.display_name), ''), 'Member'), 60);

  insert into public.files (
    id, room_id, uploader_id, uploader_name, storage_key, original_name, name,
    mime_type, category, size_bytes, status, upload_mode, expires_at
  ) values (
    v_file_id, p_room_id, p_uploader_id, v_uploader_name, v_key, v_name, v_candidate,
    p_mime_type, p_category, p_size_bytes, 'uploading', p_upload_mode, p_file_expires_at
  );

  insert into public.upload_sessions (
    id, file_id, room_id, uploader_id, status, upload_mode, declared_size_bytes,
    part_size_bytes, part_count, expires_at
  ) values (
    v_upload_id, v_file_id, p_room_id, p_uploader_id, 'active', p_upload_mode, p_size_bytes,
    p_part_size_bytes, p_part_count, p_session_expires_at
  );

  file_id := v_file_id;
  upload_id := v_upload_id;
  storage_key := v_key;
  final_name := v_candidate;
  original_name := v_name;
  expires_at := p_file_expires_at;
  session_expires_at := p_session_expires_at;
  room_usage_bytes := v_room_usage + p_size_bytes;
  account_usage_bytes := v_account_usage + p_size_bytes;
  room_quota_bytes := v_room_quota;
  account_quota_bytes := v_account_quota;
  return next;
end;
$$;

-- ----------------------------------------------------------------------------
-- complete_upload_record — flip an upload to `ready` after the server has
-- verified the object in the bucket. Re-checks ownership, expiry and that the
-- actual size doesn't exceed what quota was reserved for.
-- ----------------------------------------------------------------------------
create or replace function public.complete_upload_record(
  p_session_id uuid,
  p_uploader_id uuid,
  p_actual_size bigint,
  p_etag text
)
returns table (
  file_id uuid,
  room_id uuid,
  name text,
  original_name text,
  mime_type text,
  category text,
  size_bytes bigint,
  uploaded_at timestamptz,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.upload_sessions%rowtype;
  v_file public.files%rowtype;
begin
  select * into v_session from public.upload_sessions where id = p_session_id for update;
  if not found or v_session.uploader_id is distinct from p_uploader_id then
    raise exception 'UPLOAD_SESSION_NOT_FOUND';
  end if;
  if v_session.status = 'completed' then
    raise exception 'UPLOAD_ALREADY_COMPLETED';
  end if;
  if v_session.status <> 'active' then
    raise exception 'UPLOAD_SESSION_CLOSED';
  end if;
  if v_session.expires_at <= now() then
    raise exception 'UPLOAD_SESSION_EXPIRED';
  end if;

  select * into v_file from public.files where id = v_session.file_id for update;
  if not found or v_file.status <> 'uploading' then
    raise exception 'UPLOAD_SESSION_CLOSED';
  end if;

  if p_actual_size is null or p_actual_size < 0 then
    raise exception 'INVALID_FILE_SIZE';
  end if;
  if p_actual_size > v_session.declared_size_bytes then
    raise exception 'SIZE_MISMATCH';
  end if;

  update public.files f
     set status = 'ready',
         size_bytes = p_actual_size,
         etag = p_etag,
         multipart_upload_id = null,
         completed_at = now()
   where f.id = v_file.id
   returning * into v_file;

  update public.upload_sessions s
     set status = 'completed',
         completed_at = now(),
         last_activity_at = now()
   where s.id = v_session.id;

  file_id := v_file.id;
  room_id := v_file.room_id;
  name := v_file.name;
  original_name := v_file.original_name;
  mime_type := v_file.mime_type;
  category := v_file.category;
  size_bytes := v_file.size_bytes;
  uploaded_at := v_file.completed_at;
  expires_at := v_file.expires_at;
  return next;
end;
$$;

-- ----------------------------------------------------------------------------
-- get_storage_usage — effective quotas + live usage for a room and the
-- requesting uploader's account-wide usage.
-- ----------------------------------------------------------------------------
create or replace function public.get_storage_usage(
  p_room_id uuid,
  p_user_id uuid,
  p_default_room_quota bigint,
  p_default_account_quota bigint
)
returns table (
  room_bytes bigint,
  account_bytes bigint,
  room_quota_bytes bigint,
  account_quota_bytes bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_room_quota bigint;
  v_profile_quota bigint;
begin
  select coalesce(r.storage_quota_bytes, p_default_room_quota) into v_room_quota
  from public.rooms r where r.id = p_room_id;
  select coalesce(p.storage_quota_bytes, p_default_account_quota) into v_profile_quota
  from public.profiles p where p.id = p_user_id;

  room_bytes := (
    select coalesce(sum(f.size_bytes), 0)::bigint from public.files f
    where f.room_id = p_room_id and f.status in ('uploading', 'ready', 'deletion_pending')
  );
  account_bytes := (
    select coalesce(sum(f.size_bytes), 0)::bigint from public.files f
    where f.uploader_id = p_user_id and f.status in ('uploading', 'ready', 'deletion_pending')
  );
  room_quota_bytes := coalesce(v_room_quota, 0);
  account_quota_bytes := coalesce(v_profile_quota, 0);
  return next;
end;
$$;

-- ----------------------------------------------------------------------------
-- expire_files — move expired ready files to deletion_pending and enqueue a
-- bucket cleanup job. Idempotent; called by the maintenance worker.
-- ----------------------------------------------------------------------------
create or replace function public.expire_files()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
begin
  with expired as (
    update public.files f
       set status = 'deletion_pending',
           deleted_at = now(),
           deletion_reason = 'expired'
     where f.status = 'ready'
       and f.expires_at is not null
       and f.expires_at <= now()
     returning f.id, f.room_id, f.storage_key
  ), jobs as (
    insert into public.file_deletion_jobs (file_id, room_id, storage_key, reason, status)
    select e.id, e.room_id, e.storage_key, 'expired', 'pending' from expired e
    returning 1
  )
  select count(*) into v_count from jobs;
  return v_count;
end;
$$;

-- ----------------------------------------------------------------------------
-- abort_expired_upload_sessions — remove abandoned upload sessions and their
-- uploading file rows. The files AFTER DELETE trigger enqueues an abort/delete
-- job carrying the multipart upload id, so no partial object is orphaned.
-- ----------------------------------------------------------------------------
create or replace function public.abort_expired_upload_sessions(p_max_age_hours integer default 24)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
  v_ids uuid[];
begin
  with stale as (
    select s.file_id
    from public.upload_sessions s
    where (s.status = 'active' and s.expires_at <= now())
       or (s.status in ('aborted', 'expired') and s.updated_at <= now() - make_interval(hours => greatest(coalesce(p_max_age_hours, 24), 1)))
    for update of s
  ), deleted_sessions as (
    delete from public.upload_sessions s
    where s.file_id in (select file_id from stale)
    returning s.file_id
  )
  select coalesce(array_agg(file_id), '{}'::uuid[]) into v_ids from deleted_sessions;

  with deleted_files as (
    delete from public.files f
    where f.id = any(v_ids)
       or (
         f.status = 'uploading'
         and not exists (select 1 from public.upload_sessions s where s.file_id = f.id)
         and f.created_at <= now() - make_interval(hours => greatest(coalesce(p_max_age_hours, 24), 1))
       )
    returning 1
  )
  select count(*) into v_count from deleted_files;
  return v_count;
end;
$$;
