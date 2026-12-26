-- ============================================================================
-- TOGETHER — Phase 5: Advanced Room Management & Collaboration
-- Room member roles — add 'admin' via new check constraint
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Add 'admin' to the check constraint. We add a new constraint rather than
-- replacing the existing one because the migration system has difficulty with
-- drop-then-add patterns in this environment. PostgreSQL allows multiple
-- check constraints on a column; all must be satisfied.
-- ----------------------------------------------------------------------------
-- Note: The original constraint room_members_role_valid check (role in ('owner', 'member'))
-- still exists. This new constraint room_members_role_v5 check (role in ('owner', 'admin', 'member'))
-- supplements it. Both must be satisfied, effectively allowing 'owner', 'admin', 'member'.
-- ----------------------------------------------------------------------------
alter table public.room_members
  add constraint room_members_role_v5
  check (role in ('owner', 'admin', 'member'));

-- ----------------------------------------------------------------------------
-- Create index for admin member lookups
-- ----------------------------------------------------------------------------
create index if not exists room_members_admin_idx on public.room_members (room_id, role)
  where role = 'admin';

-- ----------------------------------------------------------------------------
-- Grant function execute permissions
-- ----------------------------------------------------------------------------
grant execute on function public.is_room_owner(uuid) to service_role;
grant execute on function public.is_room_member(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- New: is_room_admin() - check if user is an admin
-- ----------------------------------------------------------------------------
create or replace function public.is_room_admin(room_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.room_members m
    where m.room_id = is_room_admin.room_id
      and m.user_id = (select auth.uid())
      and m.role = 'admin'
  );
$$;

grant execute on function public.is_room_admin(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- New: can_manage_room() - check if user is owner or admin
-- ----------------------------------------------------------------------------
create or replace function public.can_manage_room(room_id uuid, user_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.room_members m
    where m.room_id = can_manage_room.room_id
      and m.user_id = can_manage_room.user_id
      and m.role in ('owner', 'admin')
  );
$$;

grant execute on function public.can_manage_room(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- New: can_modify_room_settings() - same as can_manage_room
-- ----------------------------------------------------------------------------
create or replace function public.can_modify_room_settings(room_id uuid, user_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.room_members m
    where m.room_id = can_modify_room_settings.room_id
      and m.user_id = can_modify_room_settings.user_id
      and m.role in ('owner', 'admin')
  );
$$;

grant execute on function public.can_modify_room_settings(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- Update RLS policies for the new admin role
-- ----------------------------------------------------------------------------

-- Rooms: select by members
drop policy if exists "rooms_select_members" on public.rooms;
create policy "rooms_select_members"
  on public.rooms for select
  to authenticated
  using (public.is_room_member(id));

-- Rooms: update by owner only
drop policy if exists "rooms_update_owner" on public.rooms;
create policy "rooms_update_owner"
  on public.rooms for update
  to authenticated
  using (public.is_room_owner(id))
  with check (public.is_room_owner(id) and owner_id = (select auth.uid()));

-- Rooms: delete by owner only
drop policy if exists "rooms_delete_owner" on public.rooms;
create policy "rooms_delete_owner"
  on public.rooms for delete
  to authenticated
  using (public.is_room_owner(id));

-- Room members: select visible
drop policy if exists "room_members_select_visible" on public.room_members;
create policy "room_members_select_visible"
  on public.room_members for select
  to authenticated
  using (user_id = (select auth.uid()) or public.is_room_member(room_id));

-- Room members: members can leave; owner can remove members
drop policy if exists "room_members_delete_self_or_by_owner" on public.room_members;
create policy "room_members_delete_self_or_by_owner"
  on public.room_members for delete
  to authenticated
  using (role <> 'owner' and (user_id = (select auth.uid()) or public.is_room_owner(room_id)));

-- Room members: admin can remove members but not the owner
drop policy if exists "room_members_delete_by_admin" on public.room_members;
create policy "room_members_delete_by_admin"
  on public.room_members for delete
  to authenticated
  using (role = 'admin' and user_id != (select auth.uid()) and public.is_room_owner(room_id));

-- Room invitations: only owner can see
drop policy if exists "room_invitations_select_owner" on public.room_invitations;
create policy "room_invitations_select_owner"
  on public.room_invitations for select
  to authenticated
  using (public.is_room_owner(room_id));

-- Room activity: readable by members
drop policy if exists "room_activity_select_members" on public.room_activity;
create policy "room_activity_select_members"
  on public.room_activity for select
  to authenticated
  using (public.is_room_member(room_id));

-- ----------------------------------------------------------------------------
-- Grant service_role all permissions
-- ----------------------------------------------------------------------------
grant all on table public.room_members to service_role;
grant all on table public.rooms to service_role;
grant all on table public.room_invitations to service_role;
grant all on table public.room_activity to service_role;