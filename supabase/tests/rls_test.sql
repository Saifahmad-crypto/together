-- ============================================================================
-- TOGETHER — Row Level Security & integrity test suite
--
-- Runs inside a single transaction that is rolled back at the end, so it can
-- be executed against any database that has the migrations applied:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_test.sql
--   (or: npm run test:db, which uses the local test harness)
--
-- The script impersonates the anon / authenticated / service_role roles the
-- same way PostgREST does (SET LOCAL ROLE + request.jwt.claims), so what is
-- verified here is the real policy behaviour, not a simulation.
-- ============================================================================

\set ON_ERROR_STOP 1
begin;

create function pg_temp.expect(p_condition boolean, p_message text) returns void
language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'ASSERTION FAILED: %', p_message;
  end if;
end
$$;

create function pg_temp.act_as(p_user uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end
$$;

-- Test actors ---------------------------------------------------------------

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
  ('11111111-1111-4111-8111-111111111111', 'alice@test.dev', '{"display_name":"Alice"}', now()),
  ('22222222-2222-4222-8222-222222222222',   'bob@test.dev',   '{"display_name":"Bob"}',   now()),
  ('33333333-3333-4333-8333-333333333333', 'carol@test.dev', '{"display_name":"Carol"}', now());

insert into public.rooms (id, code, name, description, owner_id)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'AAAA2345', 'Alice''s Room', 'Test room', '11111111-1111-4111-8111-111111111111');

insert into public.room_invitations (id, room_id, created_by, nonce, token_hash, label, email, max_uses)
values ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', repeat('a', 32), repeat('b', 64), 'Open link', null, 1);

insert into public.room_members (room_id, user_id, role) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222', 'member');

insert into public.room_activity (room_id, actor_id, actor_name, type, detail)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Alice', 'room_created', '{}'::jsonb);

-- ============================================================================
-- A. Catalog: RLS enabled, least-privilege grants, locked-down functions
-- ============================================================================
do $$
declare
  t text;
  r record;
begin
  foreach t in array array['profiles', 'rooms', 'room_members', 'room_invitations', 'room_activity', 'rate_limits'] loop
    select c.relrowsecurity, c.relforcerowsecurity into r
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = t;
    perform pg_temp.expect(r.relrowsecurity, format('RLS must be enabled on public.%s', t));
    perform pg_temp.expect(r.relforcerowsecurity, format('RLS must be forced on public.%s', t));
  end loop;

  -- anon can touch nothing in public
  foreach t in array array['profiles', 'rooms', 'room_members', 'room_invitations', 'room_activity', 'rate_limits'] loop
    perform pg_temp.expect(not has_table_privilege('anon', 'public.' || t, 'select'), format('anon must not have SELECT on public.%s', t));
    perform pg_temp.expect(not has_table_privilege('anon', 'public.' || t, 'insert'), format('anon must not have INSERT on public.%s', t));
  end loop;

  -- authenticated: no way to write memberships, invitations, activity, rate limits or rooms directly
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.rooms', 'insert'), 'authenticated must not INSERT rooms directly');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.room_members', 'insert'), 'authenticated must not INSERT room_members');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.room_members', 'update'), 'authenticated must not UPDATE room_members');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.room_invitations', 'insert'), 'authenticated must not INSERT room_invitations');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.room_invitations', 'update'), 'authenticated must not UPDATE room_invitations');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.room_invitations', 'delete'), 'authenticated must not DELETE room_invitations');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.room_activity', 'insert'), 'authenticated must not INSERT room_activity');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.rate_limits', 'select'), 'authenticated must not read rate_limits');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.profiles', 'insert'), 'authenticated must not INSERT profiles');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.profiles', 'delete'), 'authenticated must not DELETE profiles');

  -- server-only functions cannot be called through the API by clients
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.consume_rate_limit(text, integer, integer)', 'execute'), 'consume_rate_limit must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.claim_room_invitation(uuid)', 'execute'), 'claim_room_invitation must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.release_room_invitation_use(uuid)', 'execute'), 'release_room_invitation_use must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.handle_new_user()', 'execute'), 'handle_new_user must not be callable');
  perform pg_temp.expect(not has_function_privilege('anon', 'public.is_room_member(uuid)', 'execute'), 'anon must not call is_room_member');
  perform pg_temp.expect(has_function_privilege('service_role', 'public.consume_rate_limit(text, integer, integer)', 'execute'), 'service_role needs consume_rate_limit');
  perform pg_temp.expect(has_function_privilege('service_role', 'public.claim_room_invitation(uuid)', 'execute'), 'service_role needs claim_room_invitation');
end
$$;

-- ============================================================================
-- B. Triggers: profiles, owner membership, updated_at
-- ============================================================================
do $$
declare
  v_count integer;
  v_role text;
begin
  perform pg_temp.expect((select count(*) from public.profiles where id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333')) = 3, 'signup trigger must create one profile per auth user');
  perform pg_temp.expect((select display_name from public.profiles where id = '11111111-1111-4111-8111-111111111111') = 'Alice', 'display_name comes from user metadata');

  select role into v_role from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '11111111-1111-4111-8111-111111111111';
  perform pg_temp.expect(v_role = 'owner', 'room creator must automatically become an owner member');

  perform pg_temp.expect((select count(*) from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and role = 'owner') = 1, 'a room has exactly one owner membership');
end
$$;

-- ============================================================================
-- C. Alice — the owner
-- ============================================================================
do $$
declare
  v_count integer;
  v_name text;
  v_blocked boolean;
begin
  perform pg_temp.act_as('11111111-1111-4111-8111-111111111111');
  set local role authenticated;

  -- profiles: own row only
  perform pg_temp.expect((select count(*) from public.profiles) = 1, 'Alice sees exactly one profile (her own)');
  perform pg_temp.expect((select id from public.profiles) = '11111111-1111-4111-8111-111111111111', 'Alice sees her own profile');
  update public.profiles set display_name = 'Alice A.' where id = '11111111-1111-4111-8111-111111111111';
  perform pg_temp.expect((select display_name from public.profiles where id = '11111111-1111-4111-8111-111111111111') = 'Alice A.', 'Alice can update her own profile');
  update public.profiles set display_name = 'Hacked' where id = '22222222-2222-4222-8222-222222222222';
  get diagnostics v_count = row_count;
  perform pg_temp.expect(v_count = 0, 'Alice cannot update Bob''s profile');

  -- rooms & members & invitations & activity
  perform pg_temp.expect((select count(*) from public.rooms) = 1, 'Alice sees her room');
  perform pg_temp.expect((select count(*) from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 2, 'Alice sees both members');
  perform pg_temp.expect((select count(*) from public.room_invitations where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 1, 'Owner sees invitations');
  perform pg_temp.expect((select count(*) from public.room_activity where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 1, 'Owner sees room activity');

  update public.rooms set name = 'Renamed Room' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  perform pg_temp.expect((select name from public.rooms where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 'Renamed Room', 'Owner can rename the room');

  -- ownership cannot be handed to someone else through RLS
  v_blocked := false;
  begin
    update public.rooms set owner_id = '22222222-2222-4222-8222-222222222222' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Owner must not be able to reassign owner_id');
  perform pg_temp.expect((select owner_id from public.rooms where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = '11111111-1111-4111-8111-111111111111', 'owner_id is unchanged');

  -- direct client writes are impossible
  v_blocked := false;
  begin
    insert into public.room_members (room_id, user_id) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333');
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Client must not be able to insert memberships');

  v_blocked := false;
  begin
    insert into public.room_invitations (room_id, created_by, nonce, token_hash) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', repeat('c', 32), repeat('d', 64));
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Client must not be able to insert invitations');

  v_blocked := false;
  begin
    insert into public.rooms (code, name, owner_id) values ('ZZZZ2345', 'Forged', '22222222-2222-4222-8222-222222222222');
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Client must not be able to create rooms directly');

  reset role;
end
$$;

-- ============================================================================
-- D. Bob — a regular member
-- ============================================================================
do $$
declare
  v_count integer;
  v_blocked boolean;
begin
  perform pg_temp.act_as('22222222-2222-4222-8222-222222222222');
  set local role authenticated;

  perform pg_temp.expect((select count(*) from public.profiles) = 1, 'Bob sees exactly one profile (his own)');
  perform pg_temp.expect((select count(*) from public.rooms) = 1, 'Bob sees the room he belongs to');
  perform pg_temp.expect((select count(*) from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 2, 'Bob sees the member list of his room');
  perform pg_temp.expect((select count(*) from public.room_invitations) = 0, 'Regular members must NOT see invitations');
  perform pg_temp.expect((select count(*) from public.room_activity where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 1, 'Bob sees activity of his room');

  -- Bob cannot manage the room
  update public.rooms set name = 'Bob was here' where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics v_count = row_count;
  perform pg_temp.expect(v_count = 0, 'Member cannot rename a room');
  delete from public.rooms where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  get diagnostics v_count = row_count;
  perform pg_temp.expect(v_count = 0, 'Member cannot delete a room');
  delete from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '11111111-1111-4111-8111-111111111111';
  get diagnostics v_count = row_count;
  perform pg_temp.expect(v_count = 0, 'Member cannot remove the owner');

  v_blocked := false;
  begin
    update public.room_members set role = 'owner' where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '22222222-2222-4222-8222-222222222222';
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Member cannot promote themselves to owner');

  v_blocked := false;
  begin
    perform public.consume_rate_limit('rls-test', 5, 60);
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Authenticated role must not call consume_rate_limit');

  v_blocked := false;
  begin
    perform public.claim_room_invitation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Authenticated role must not redeem invitations directly');

  v_blocked := false;
  begin
    perform 1 from public.rate_limits;
  exception when insufficient_privilege then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'Authenticated role must not read rate_limits');

  -- Bob can leave on his own
  delete from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '22222222-2222-4222-8222-222222222222';
  get diagnostics v_count = row_count;
  perform pg_temp.expect(v_count = 1, 'Member can remove their own membership (leave)');

  reset role;
end
$$;

-- restore Bob's membership as the server would
insert into public.room_members (room_id, user_id, role) values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222', 'member');

-- ============================================================================
-- E. Carol — authenticated but not a member of anything
-- ============================================================================
do $$
declare
  v_count integer;
begin
  perform pg_temp.act_as('33333333-3333-4333-8333-333333333333');
  set local role authenticated;

  perform pg_temp.expect((select count(*) from public.profiles) = 1, 'Carol sees only her own profile');
  perform pg_temp.expect((select count(*) from public.rooms) = 0, 'Carol must not see rooms she is not a member of');
  perform pg_temp.expect((select count(*) from public.rooms where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'Carol cannot fetch a room by id');
  perform pg_temp.expect((select count(*) from public.room_members) = 0, 'Carol must not see memberships of other rooms');
  perform pg_temp.expect((select count(*) from public.room_invitations) = 0, 'Carol must not see invitations');
  perform pg_temp.expect((select count(*) from public.room_activity) = 0, 'Carol must not see activity of other rooms');
  delete from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and user_id = '22222222-2222-4222-8222-222222222222';
  get diagnostics v_count = row_count;
  perform pg_temp.expect(v_count = 0, 'Carol cannot remove other people''s memberships');

  reset role;
end
$$;

-- ============================================================================
-- F. Service role: server-side primitives
-- ============================================================================
do $$
declare
  v_flag boolean;
  v_count integer;
  v_use integer;
  v_blocked boolean;
begin
  set local role service_role;

  -- rate limiter: limit 2 per 60s window (use a unique key per run)
  perform pg_temp.expect((select allowed from public.consume_rate_limit('rls-test:' || gen_random_uuid()::text || clock_timestamp()::text, 2, 60) limit 1) is true, 'rate limit 1st call allowed');
  -- Same key across three calls:
  perform set_config('test.rl_key', 'rls-key-' || gen_random_uuid()::text, true);
  perform pg_temp.expect((select allowed from public.consume_rate_limit(current_setting('test.rl_key'), 2, 60)), 'rate limit call 1 of 3 allowed');
  perform pg_temp.expect((select allowed from public.consume_rate_limit(current_setting('test.rl_key'), 2, 60)), 'rate limit call 2 of 3 allowed');
  select allowed, remaining into v_flag, v_count from public.consume_rate_limit(current_setting('test.rl_key'), 2, 60);
  perform pg_temp.expect(v_flag is false and v_count = 0, 'rate limit call 3 of 3 is rejected with 0 remaining');

  -- invitation redemption is atomic and respects max_uses = 1
  perform pg_temp.expect(public.claim_room_invitation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') is true, 'first claim of a single-use invitation succeeds');
  perform pg_temp.expect(public.claim_room_invitation('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') is false, 'second claim of a single-use invitation fails');
  select use_count into v_use from public.room_invitations where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.expect(v_use = 1, 'use_count stops at max_uses');
  perform public.release_room_invitation_use('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  select use_count into v_use from public.room_invitations where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  perform pg_temp.expect(v_use = 0, 'released use is returned');

  -- integrity constraints hold even for the service role
  v_blocked := false;
  begin
    insert into public.rooms (code, name, owner_id) values ('AAAA2345', 'Duplicate code', '11111111-1111-4111-8111-111111111111');
  exception when unique_violation then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'duplicate room codes are rejected');

  v_blocked := false;
  begin
    insert into public.rooms (code, name, owner_id) values ('lowercase', 'Bad code', '11111111-1111-4111-8111-111111111111');
  exception when check_violation then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'malformed room codes are rejected');

  v_blocked := false;
  begin
    insert into public.rooms (code, name, owner_id) values ('ZZZZ2345', '   ', '11111111-1111-4111-8111-111111111111');
  exception when check_violation then
    v_blocked := true;
  end;
  perform pg_temp.expect(v_blocked, 'blank room names are rejected');

  reset role;
end
$$;

-- ============================================================================
-- G. Cascades: deleting a room or an account leaves no orphans
-- ============================================================================
do $$
declare
  v_count integer;
begin
  set local role service_role;

  delete from public.rooms where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  perform pg_temp.expect((select count(*) from public.room_members where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'members are removed with their room');
  perform pg_temp.expect((select count(*) from public.room_invitations where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'invitations are removed with their room');
  perform pg_temp.expect((select count(*) from public.room_activity where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'activity is removed with its room');

  -- Deleting the auth user is an auth-admin operation (service role through the
  -- Auth admin API on Supabase); here we run it as the superuser.
  reset role;
  delete from auth.users where id = '22222222-2222-4222-8222-222222222222';
  perform pg_temp.expect((select count(*) from public.profiles where id = '22222222-2222-4222-8222-222222222222') = 0, 'profile is removed with the auth user');
end
$$;

select 'ALL RLS & INTEGRITY TESTS PASSED' as result;
rollback;
