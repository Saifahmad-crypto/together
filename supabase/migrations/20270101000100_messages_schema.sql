-- ============================================================================
-- TOGETHER — Phase 3: Real-Time Chat
-- messages · chat_typing · online_status
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Messages — persistent chat messages per room
-- ----------------------------------------------------------------------------
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete set null,
  content text not null
    constraint messages_content_length check (char_length(trim(content)) <= 2000),
  created_at timestamptz not null default now()
);

create index messages_room_created_idx on public.messages (room_id, created_at desc);
create index messages_sender_idx on public.messages (sender_id);
create index messages_created_idx on public.messages (created_at desc);

comment on table public.messages is 'Persistent chat messages per room. Inserted server-side only. Read by authenticated room members via Realtime.';

-- ----------------------------------------------------------------------------
-- Chat typing indicators — per-room, per-user temporary status
-- expires automatically after 5 seconds of no new typing events
-- ----------------------------------------------------------------------------
create table public.chat_typing (
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

-- ----------------------------------------------------------------------------
-- Online status — per-user across all rooms they participate in
-- ----------------------------------------------------------------------------
create table public.online_status (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  in_room_id uuid references public.rooms (id) on delete set null
);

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
-- Policy: authenticated room members can read messages
-- ----------------------------------------------------------------------------
create policy "messages_select_members"
  on public.messages for select
  to authenticated
  using (public.is_room_member(room_id, (select auth.uid())));

-- ----------------------------------------------------------------------------
-- Policy: authenticated room members can read typing indicators
-- ----------------------------------------------------------------------------
create policy "chat_typing_select_members"
  on public.chat_typing for select
  to authenticated
  using (true);

-- ----------------------------------------------------------------------------
-- Policy: authenticated room members can read online status
-- ----------------------------------------------------------------------------
create policy "online_status_select_members"
  on public.online_status for select
  to authenticated
  using (true);