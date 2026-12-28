-- ============================================================================
-- TOGETHER — Security hardening (post-deployment audit H1, H2, M1, M3, L5, L6)
-- Migration #19. NEW migration only; #1-#18 are immutable history.
-- NEVER run this against production from this change set without explicit
-- human approval. Apply order: this migration BEFORE deploying the matching
-- application build (private realtime channels + guest-identity cleanup).
-- The app tolerates the pre-migration state (identity_revoked_at is only
-- read/written by maintenance; missing column would error that step, so in
-- practice: migrate first, then deploy).
--
-- Contents:
--   H1  guest_access_valid_for(uuid): a guest auth user only passes while a
--       guest_sessions row exists, is unrevoked and unexpired. Wired into
--       is_room_member (both arities) and is_room_owner so direct
--       PostgREST/Realtime access by an expired/revoked guest fails at RLS,
--       not just in middleware. Registered users are unaffected.
--       guest_sessions.identity_revoked_at marks guests whose Auth identity
--       has been banned/deleted by maintenance (idempotent cleanup).
--   H2  realtime.messages policies for private channels:
--       room:<uuid> and room:<uuid>:typing require room membership (which
--       now includes guest validity); notifications:<user uuid> requires
--       caller == that user. Wrapped in a DO block because the local
--       emulator database has no realtime schema.
--       NOTE: these policies only take effect once Realtime Authorization
--       is enabled in the Supabase dashboard (Project Settings > Realtime
--       / API). That is a manual dashboard step, deliberately NOT done here.
--   M1  chat_typing / online_status SELECT policies were `using (true)` for
--       every authenticated user; replaced with membership-scoped policies.
--       No INSERT/UPDATE/DELETE policies or grants exist for clients on
--       these tables (server/service-role only) — unchanged.
--   M3  reserve_upload: guests are capped at
--       coalesce(nullif(profiles.guest_upload_quota_bytes,0),
--       p_default_account_quota) in addition to room/account quotas, and
--       reservations take a per-account advisory lock so concurrent
--       cross-room inits cannot overshoot the account/guest cap.
--   L5  increment_file_download_count(uuid): atomic counter increment.
--   L6  maintenance_locks: single-row distributed lock table for the cron
--       maintenance pass (claim by conditional UPDATE, stale after 15 min).
--
-- Rollback: re-run the previous definitions of is_room_member /
-- is_room_owner / reserve_upload from migrations #2/#3/#4/#6, drop the
-- realtime.messages policies and the two new functions/table, and drop
-- guest_sessions.identity_revoked_at. No data is destroyed by this
-- migration (additive column/table, policy replacements only), and the
-- previous application build works against the post-migration schema
-- except that expired guests lose direct-API access (the intended effect).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- H1: guest identity validity gate
-- ----------------------------------------------------------------------------
alter table public.guest_sessions
  add column if not exists identity_revoked_at timestamptz;

comment on column public.guest_sessions.identity_revoked_at is
  'Set by the maintenance pass once the guest Auth identity has been banned/removed (idempotent cleanup marker). Null = not yet cleaned up.';

create or replace function public.guest_access_valid_for(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_user_id is null then false
    -- Not a guest (registered user, or unknown id): unaffected by guest expiry.
    when not exists (
      select 1 from auth.users u
      where u.id = p_user_id
        and coalesce(u.raw_user_meta_data ->> 'guest', '') = 'true'
    ) then true
    else exists (
      select 1 from public.guest_sessions gs
      where gs.guest_id = p_user_id::text
        and gs.revoked = false
        and gs.expires_at > now()
    )
  end;
$$;

revoke all on function public.guest_access_valid_for(uuid) from public, anon;
grant execute on function public.guest_access_valid_for(uuid) to authenticated, service_role;

-- is_room_member(uuid): SECURITY DEFINER (unchanged shape) + guest validity.
create or replace function public.is_room_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.room_members m
    where m.room_id = p_room_id
      and m.user_id = (select auth.uid())
  )
  and public.guest_access_valid_for((select auth.uid()));
$$;

-- is_room_member(uuid, uuid): + guest validity for the named user.
create or replace function public.is_room_member(room_id uuid, user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.room_members
    where room_members.room_id = is_room_member.room_id
      and room_members.user_id = is_room_member.user_id
  )
  and public.guest_access_valid_for(is_room_member.user_id);
$$;

-- NOTE: the 2-arity helper was previously a plain (invoker) function; making
-- it SECURITY DEFINER matches the 1-arity helper and avoids RLS-dependent
-- membership probes. It still answers only a yes/no question.

-- is_room_owner: expired/revoked guest owners lose owner policies too.
create or replace function public.is_room_owner(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.rooms r
    where r.id = p_room_id
      and r.owner_id = (select auth.uid())
  )
  and public.guest_access_valid_for((select auth.uid()));
$$;

grant execute on function public.is_room_member(uuid, uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- M1: membership-scoped presence policies (replace `using (true)`)
-- ----------------------------------------------------------------------------
drop policy if exists "chat_typing_select_members" on public.chat_typing;
create policy "chat_typing_select_members"
  on public.chat_typing for select
  to authenticated
  using (public.is_room_member(room_id, (select auth.uid())));

drop policy if exists "online_status_select_members" on public.online_status;
create policy "online_status_select_members"
  on public.online_status for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or public.is_room_member(in_room_id, (select auth.uid()))
  );

-- ----------------------------------------------------------------------------
-- H2: Realtime Authorization policies for private channels.
-- Effective only when Realtime Authorization is enabled in the dashboard.
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute $pol$
      drop policy if exists "together_room_topic_select" on realtime.messages
    $pol$;
    execute $pol$
      create policy "together_room_topic_select"
        on realtime.messages for select
        to authenticated
        using (
          topic ~ '^room:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(:typing)?$'
          and public.is_room_member(split_part(topic, ':', 2)::uuid, (select auth.uid()))
        )
    $pol$;
    execute $pol$
      drop policy if exists "together_room_topic_insert" on realtime.messages
    $pol$;
    execute $pol$
      create policy "together_room_topic_insert"
        on realtime.messages for insert
        to authenticated
        with check (
          topic ~ '^room:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(:typing)?$'
          and public.is_room_member(split_part(topic, ':', 2)::uuid, (select auth.uid()))
        )
    $pol$;
    execute $pol$
      drop policy if exists "together_notifications_topic_select" on realtime.messages
    $pol$;
    execute $pol$
      create policy "together_notifications_topic_select"
        on realtime.messages for select
        to authenticated
        using (
          topic ~ '^notifications:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          and split_part(topic, ':', 2) = (select auth.uid())::text
        )
    $pol$;
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- M3: reserve_upload with guest cap + per-account advisory lock.
-- Body identical to migration #4 except the two marked increments.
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
  v_is_guest boolean;      -- M3 increment
  v_guest_quota bigint;    -- M3 increment
begin
  if p_uploader_id is null or not exists (
    select 1 from public.room_members m
    where m.room_id = p_room_id and m.user_id = p_uploader_id
  ) then
    raise exception 'UPLOAD_FORBIDDEN';
  end if;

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

  -- M3 increment: serialize per-account reservations across rooms, and
  -- detect guests (auth metadata or a guest_sessions row). A guest who is
  -- expired/revoked is not a valid member anymore and is rejected here too.
  perform pg_advisory_xact_lock(hashtextextended('together:acct:' || p_uploader_id::text, 0));
  v_is_guest := exists (
      select 1 from auth.users u
      where u.id = p_uploader_id
        and coalesce(u.raw_user_meta_data ->> 'guest', '') = 'true'
    )
    or exists (
      select 1 from public.guest_sessions gs where gs.guest_id = p_uploader_id::text
    );
  if v_is_guest then
    if not public.guest_access_valid_for(p_uploader_id) then
      raise exception 'UPLOAD_FORBIDDEN';
    end if;
    v_guest_quota := coalesce(nullif(v_profile.guest_upload_quota_bytes, 0), p_default_account_quota);
  end if;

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
  -- M3 increment: guest-specific cap (fail closed with the same error code).
  if v_is_guest and v_account_usage + p_size_bytes > v_guest_quota then
    raise exception 'QUOTA_EXCEEDED:account';
  end if;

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

revoke all on function public.reserve_upload(uuid, uuid, text, text, text, bigint, text, integer, integer, bigint, bigint, bigint, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.reserve_upload(uuid, uuid, text, text, text, bigint, text, integer, integer, bigint, bigint, bigint, timestamptz, timestamptz) to service_role;

-- ----------------------------------------------------------------------------
-- L5: atomic download counter
-- ----------------------------------------------------------------------------
create or replace function public.increment_file_download_count(p_file_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.files
  set download_count = coalesce(download_count, 0) + 1,
      updated_at = now()
  where id = p_file_id;
$$;

revoke all on function public.increment_file_download_count(uuid) from public, anon, authenticated;
grant execute on function public.increment_file_download_count(uuid) to service_role;

-- ----------------------------------------------------------------------------
-- L6: maintenance distributed lock (single row, claimed by conditional UPDATE)
-- ----------------------------------------------------------------------------
create table if not exists public.maintenance_locks (
  id integer primary key check (id = 1),
  locked_until timestamptz not null default now(),
  holder text,
  updated_at timestamptz not null default now()
);

insert into public.maintenance_locks (id, locked_until) values (1, now())
on conflict (id) do nothing;

alter table public.maintenance_locks enable row level security;
alter table public.maintenance_locks force row level security;
revoke all on table public.maintenance_locks from public, anon, authenticated;
grant select, insert, update on table public.maintenance_locks to service_role;
-- No policies: invisible to authenticated/anon (defence in depth).

commit;
