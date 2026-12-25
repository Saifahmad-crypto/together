-- ============================================================================
-- TOGETHER — Phase 1 Row Level Security
--
-- Threat model for the browser-facing roles (anon, authenticated):
--   * anon gets NO table access at all.
--   * authenticated can read/update only their own profile.
--   * authenticated can read rooms / members / activity only for rooms they
--     belong to.
--   * authenticated can never INSERT into rooms, room_members or invitations.
--     and can never UPDATE rooms.owner_id or a membership role. Joining and
--     inviting are authorized by the server (service role) and then written
--     with the service-role key, which is never exposed to the browser.
--   * rate_limits is invisible to clients.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Authorization helpers (SECURITY DEFINER to avoid recursive RLS evaluation).
-- They only ever answer a yes/no question about auth.uid(), so they leak
-- nothing beyond "you are / are not connected to this room".
-- ----------------------------------------------------------------------------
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
  );
$$;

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
  );
$$;

-- ----------------------------------------------------------------------------
-- Enable RLS on every table
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.room_invitations enable row level security;
alter table public.room_activity enable row level security;
alter table public.rate_limits enable row level security;

-- Belt and braces: even a future accidental grant stays inert without policies.
alter table public.profiles force row level security;
alter table public.rooms force row level security;
alter table public.room_members force row level security;
alter table public.room_invitations force row level security;
alter table public.room_activity force row level security;
alter table public.rate_limits force row level security;

-- ----------------------------------------------------------------------------
-- Table privileges
--   Supabase grants ALL on public tables to anon/authenticated by default, so
--   we start from a clean slate and grant exactly what each role may attempt.
--   Anything not granted here (plus anything blocked by RLS) is denied.
-- ----------------------------------------------------------------------------
revoke all on table public.profiles from public, anon, authenticated;
revoke all on table public.rooms from public, anon, authenticated;
revoke all on table public.room_members from public, anon, authenticated;
revoke all on table public.room_invitations from public, anon, authenticated;
revoke all on table public.room_activity from public, anon, authenticated;
revoke all on table public.rate_limits from public, anon, authenticated;

grant select, update on table public.profiles to authenticated;
grant select, update, delete on table public.rooms to authenticated;
grant select, delete on table public.room_members to authenticated;
grant select on table public.room_invitations to authenticated;
grant select on table public.room_activity to authenticated;

grant all on table public.profiles to service_role;
grant all on table public.rooms to service_role;
grant all on table public.room_members to service_role;
grant all on table public.room_invitations to service_role;
grant all on table public.room_activity to service_role;
grant all on table public.rate_limits to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ----------------------------------------------------------------------------
-- Function privileges
--   Functions in the public schema are callable through PostgREST RPC, so
--   every function that must not be invoked by clients gets EXECUTE revoked.
-- ----------------------------------------------------------------------------
revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.rooms_add_owner_membership() from public, anon, authenticated;
revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.claim_room_invitation(uuid) from public, anon, authenticated;
revoke all on function public.release_room_invitation_use(uuid) from public, anon, authenticated;
revoke all on function public.is_room_member(uuid) from public, anon;
revoke all on function public.is_room_owner(uuid) from public, anon;

grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
grant execute on function public.claim_room_invitation(uuid) to service_role;
grant execute on function public.release_room_invitation_use(uuid) to service_role;
grant execute on function public.is_room_member(uuid) to authenticated, service_role;
grant execute on function public.is_room_owner(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- profiles: a user sees and edits only their own row.
--   Creation happens through the auth.users trigger; deletion through the
--   account-deletion endpoint (service role). No client INSERT/DELETE policy.
-- ----------------------------------------------------------------------------
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- rooms: visible only to members. Owners (who are always members) manage them.
--   INSERT: intentionally no policy → rooms are created by the server only,
--           so the room code is always generated with a CSPRNG, the owner is
--           always the authenticated caller, and creation is rate-limited.
--   UPDATE: owners may edit their room, but never hand ownership to someone
--           else (owner_id must stay pinned to the caller).
-- ----------------------------------------------------------------------------
create policy "rooms_select_members"
  on public.rooms for select
  to authenticated
  using (public.is_room_member(id));

create policy "rooms_update_owner"
  on public.rooms for update
  to authenticated
  using (public.is_room_owner(id))
  with check (public.is_room_owner(id) and owner_id = (select auth.uid()));

create policy "rooms_delete_owner"
  on public.rooms for delete
  to authenticated
  using (public.is_room_owner(id));

-- ----------------------------------------------------------------------------
-- room_members
--   SELECT: your own membership rows, or any row of a room you belong to.
--   DELETE: leave a room yourself (members only), or an owner removes a member.
--           The owner's membership row can never be deleted by a client; it
--           disappears only when the room (or account) is deleted.
--   INSERT: intentionally no policy → joining is server-authorized only.
--   UPDATE: intentionally no policy → roles cannot be changed by clients.
-- ----------------------------------------------------------------------------
create policy "room_members_select_visible"
  on public.room_members for select
  to authenticated
  using (user_id = (select auth.uid()) or public.is_room_member(room_id));

create policy "room_members_delete_self_or_by_owner"
  on public.room_members for delete
  to authenticated
  using (role <> 'owner' and (user_id = (select auth.uid()) or public.is_room_owner(room_id)));

-- ----------------------------------------------------------------------------
-- room_invitations
--   SELECT: only the owner of the room may inspect invitations (members who
--           are not owners never see other people's invite links).
--   INSERT/UPDATE/DELETE: intentionally no policy → server-authorized only.
--           Revocation is an UPDATE (revoked_at) performed by the server.
-- ----------------------------------------------------------------------------
create policy "room_invitations_select_owner"
  on public.room_invitations for select
  to authenticated
  using (public.is_room_owner(room_id));

-- ----------------------------------------------------------------------------
-- room_activity: readable by members of the room; written by the server only.
-- ----------------------------------------------------------------------------
create policy "room_activity_select_members"
  on public.room_activity for select
  to authenticated
  using (public.is_room_member(room_id));

-- ----------------------------------------------------------------------------
-- rate_limits: RLS enabled, zero policies → no client access whatsoever.
-- Only the SECURITY DEFINER function (executable by service_role) touches it.
-- ----------------------------------------------------------------------------
