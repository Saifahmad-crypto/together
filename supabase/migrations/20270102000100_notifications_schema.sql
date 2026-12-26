-- ============================================================================
-- TOGETHER — Phase 4: Notifications & Room Activity
-- notifications · activity_events
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Notifications — persistent, per-user notifications
-- ----------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  type text not null
    constraint notifications_type_valid check (
      type in (
        'room_invite',
        'member_joined',
        'message',
        'file_uploaded',
        'file_deleted',
        'room_activity',
        'system'
      )
    ),
  title text not null
    constraint notifications_title_length check (char_length(trim(title)) > 0),
  description text not null
    constraint notifications_description_length check (char_length(trim(description)) > 0),
  room_id uuid references public.rooms (id) on delete set null,
  user_id uuid references public.profiles (id) on delete set null,
  related_id uuid
    constraint notifications_related_id_check check (
      (type = 'message' and related_id is not null) or
      (type = 'file_uploaded' and related_id is not null) or
      (type = 'file_deleted' and related_id is not null) or
      (type in ('room_invite', 'member_joined', 'room_activity', 'system') and related_id is null)
    ),
  created_at timestamptz not null default now(),
  read boolean not null default false
);

create index notifications_recipient_created_idx on public.notifications (recipient_id, created_at desc);
create index notifications_recipient_read_idx on public.notifications (recipient_id, read, created_at desc);
create index notifications_room_created_idx on public.notifications (room_id, created_at desc);

comment on table public.notifications is
  'User notifications for room events, mentions, and activity. Inserted server-side only. Read by the recipient user.';

-- ----------------------------------------------------------------------------
-- Helper function: check if user is a room member (reused from Phase 2)
-- ----------------------------------------------------------------------------
create or replace function public.is_room_member(room_id uuid, user_id uuid)
returns boolean
language sql
set search_path = public
as $$
  select exists (
    select 1 from public.room_members
    where room_id = is_room_member.room_id
      and user_id = is_room_member.user_id
  );
$$;

-- ----------------------------------------------------------------------------
-- Policy: authenticated users can read only their own notifications
-- ----------------------------------------------------------------------------
create policy "notifications_select_own"
  on public.notifications for select
  to authenticated
  using (recipient_id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- Policy: authenticated users can update only their own read status
-- ----------------------------------------------------------------------------
create policy "notifications_update_own_read"
  on public.notifications for update
  to authenticated
  using (recipient_id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- Policy: service_role can do everything
-- ----------------------------------------------------------------------------
grant all on table public.notifications to service_role;

-- ----------------------------------------------------------------------------
-- Function: insert a notification for a recipient (service-role only)
-- ----------------------------------------------------------------------------
create or replace function public.notify_insert(
  p_recipient_id uuid,
  p_type text,
  p_title text,
  p_description text,
  p_room_id uuid,
  p_user_id uuid,
  p_related_id uuid
)
returns uuid
language sql
security definer
set search_path = public
as $$
  insert into public.notifications (recipient_id, type, title, description, room_id, user_id, related_id)
  values (p_recipient_id, p_type, p_title, p_description, p_room_id, p_user_id, p_related_id)
  returning id;
$$;

-- ----------------------------------------------------------------------------
-- Function: mark one notification as read
-- ----------------------------------------------------------------------------
create or replace function public.notify_mark_read(p_notification_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.notifications
     set read = true
   where id = p_notification_id
     and recipient_id = (select auth.uid());
$$;

-- ----------------------------------------------------------------------------
-- Function: get unread count for a recipient
-- ----------------------------------------------------------------------------
create or replace function public.notify_unread_count(p_recipient_id uuid)
returns integer
language sql
security definer
set search_path = public
as $$
  select count(*) from public.notifications
   where recipient_id = p_recipient_id and read = false;
$$;

-- ----------------------------------------------------------------------------
-- Function: get recent notifications for a recipient (with pagination)
-- ----------------------------------------------------------------------------
create or replace function public.notify_recent(
  p_recipient_id uuid,
  p_limit integer default 50,
  p_before_id uuid default null
)
returns table (
  id uuid,
  type text,
  title text,
  description text,
  room_id uuid,
  user_id uuid,
  related_id uuid,
  created_at timestamptz,
  read boolean
)
language sql
security definer
set search_path = public
as $$
  select id, type, title, description, room_id, user_id, related_id, created_at, read
  from public.notifications
  where recipient_id = p_recipient_id
  order by created_at desc
  limit p_limit;
$$;

-- ----------------------------------------------------------------------------
-- Function: log an activity event to room_activity (Phase 2 existing table)
-- ----------------------------------------------------------------------------
create or replace function public.activity_log(
  p_room_id uuid,
  p_actor_id uuid,
  p_type text,
  p_detail jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.room_activity (room_id, actor_id, type, detail)
  values (p_room_id, p_actor_id, p_type, p_detail);
$$;

-- Grant execute on new functions to service_role
grant execute on function public.notify_insert(uuid, text, text, text, uuid, uuid, uuid) to service_role;
grant execute on function public.notify_mark_read(uuid) to service_role;
grant execute on function public.notify_unread_count(uuid) to service_role;
grant execute on function notify_recent(uuid, integer, uuid) to service_role;
grant execute on function public.activity_log(uuid, uuid, text, jsonb) to service_role;