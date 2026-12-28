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
  foreach t in array array['profiles', 'rooms', 'room_members', 'room_invitations', 'room_activity', 'rate_limits',
    'files', 'upload_sessions', 'file_downloads', 'file_deletion_jobs'] loop
    select c.relrowsecurity, c.relforcerowsecurity into r
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = t;
    perform pg_temp.expect(r.relrowsecurity, format('RLS must be enabled on public.%s', t));
    perform pg_temp.expect(r.relforcerowsecurity, format('RLS must be forced on public.%s', t));
  end loop;

  -- anon can touch nothing in public
  foreach t in array array['profiles', 'rooms', 'room_members', 'room_invitations', 'room_activity', 'rate_limits',
    'files', 'upload_sessions', 'file_downloads', 'file_deletion_jobs'] loop
    perform pg_temp.expect(not has_table_privilege('anon', 'public.' || t, 'select'), format('anon must not have SELECT on public.%s', t));
    perform pg_temp.expect(not has_table_privilege('anon', 'public.' || t, 'insert'), format('anon must not have INSERT on public.%s', t));
  end loop;

  -- Phase 2: browser roles can only read files / upload sessions / download history; never write
  foreach t in array array['files', 'upload_sessions', 'file_downloads'] loop
    perform pg_temp.expect(has_table_privilege('authenticated', 'public.' || t, 'select'), format('authenticated needs SELECT on public.%s', t));
    perform pg_temp.expect(not has_table_privilege('authenticated', 'public.' || t, 'insert'), format('authenticated must not INSERT public.%s', t));
    perform pg_temp.expect(not has_table_privilege('authenticated', 'public.' || t, 'update'), format('authenticated must not UPDATE public.%s', t));
    perform pg_temp.expect(not has_table_privilege('authenticated', 'public.' || t, 'delete'), format('authenticated must not DELETE public.%s', t));
  end loop;
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.file_deletion_jobs', 'select'), 'authenticated must not read file_deletion_jobs');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.file_deletion_jobs', 'insert'), 'authenticated must not insert file_deletion_jobs');
  perform pg_temp.expect(has_table_privilege('service_role', 'public.file_deletion_jobs', 'select'), 'service_role needs file_deletion_jobs');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.reserve_upload(uuid, uuid, text, text, text, bigint, text, integer, integer, bigint, bigint, bigint, timestamptz, timestamptz)', 'execute'), 'reserve_upload must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.complete_upload_record(uuid, uuid, bigint, text)', 'execute'), 'complete_upload_record must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.get_storage_usage(uuid, uuid, bigint, bigint)', 'execute'), 'get_storage_usage must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.expire_files()', 'execute'), 'expire_files must be service_role only');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.abort_expired_upload_sessions(integer)', 'execute'), 'abort_expired_upload_sessions must be service_role only');
  perform pg_temp.expect(not has_function_privilege('anon', 'public.expire_files()', 'execute'), 'anon must not call expire_files');
  perform pg_temp.expect(has_function_privilege('service_role', 'public.reserve_upload(uuid, uuid, text, text, text, bigint, text, integer, integer, bigint, bigint, bigint, timestamptz, timestamptz)', 'execute'), 'service_role needs reserve_upload');
  perform pg_temp.expect(has_function_privilege('service_role', 'public.complete_upload_record(uuid, uuid, bigint, text)', 'execute'), 'service_role needs complete_upload_record');
  perform pg_temp.expect(has_function_privilege('service_role', 'public.expire_files()', 'execute'), 'service_role needs expire_files');
  perform pg_temp.expect(has_function_privilege('service_role', 'public.abort_expired_upload_sessions(integer)', 'execute'), 'service_role needs abort_expired_upload_sessions');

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
-- F2. Phase 2 - upload reservation, quotas, duplicate names & completion
-- ============================================================================
do $$
declare
  v_res record;
  v_blocked boolean;
  v_msg text;
  v_id uuid;
  v_text text;
begin
  set local role service_role;

  -- Authorized upload reserves a row + quota and gets a server-generated key.
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'Report.pdf', 'application/pdf', 'pdf', 1000, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform pg_temp.expect(v_res.final_name = 'Report.pdf', 'first upload keeps its name');
  perform pg_temp.expect(v_res.storage_key = 'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/' || v_res.file_id::text, 'storage key is server-generated from room and file id');
  perform pg_temp.expect((select status from public.files where id = v_res.file_id) = 'uploading', 'reserved file starts as uploading');
  perform pg_temp.expect((select uploader_name from public.files where id = v_res.file_id) = 'Alice A.', 'uploader name is snapshotted from the profile');
  perform set_config('test.p2_report_file', v_res.file_id::text, true);
  perform set_config('test.p2_report_session', v_res.upload_id::text, true);
  perform set_config('test.p2_report_key', v_res.storage_key, true);

  -- Duplicate names in a room are auto-renamed (case-insensitive).
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'Report.pdf', 'application/pdf', 'pdf', 1000, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform pg_temp.expect(v_res.final_name = 'Report (1).pdf', 'second upload with the same name becomes "Report (1).pdf"');
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'REPORT.PDF', 'application/pdf', 'pdf', 1000, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform pg_temp.expect(lower(v_res.final_name) = 'report (2).pdf', 'third upload with a differently-cased name becomes "REPORT (2).PDF"');

  -- Room quota override: 3000 bytes already reserved, limit 3500.
  update public.rooms set storage_quota_bytes = 3500 where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  v_blocked := false;
  v_msg := null;
  begin
    perform 1 from public.reserve_upload(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
      'too-big.bin', 'application/octet-stream', 'other', 600, 'single', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then
    v_blocked := true;
    v_msg := sqlerrm;
  end;
  perform pg_temp.expect(v_blocked and v_msg = 'QUOTA_EXCEEDED:room', 'upload above the room quota is rejected with QUOTA_EXCEEDED:room');
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'fits.bin', 'application/octet-stream', 'other', 500, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform pg_temp.expect(v_res.final_name = 'fits.bin', 'upload that fits the remaining room quota is accepted');
  perform pg_temp.expect(v_res.room_usage_bytes = 3500 and v_res.room_quota_bytes = 3500, 'reservation reports the exact quota usage');
  update public.rooms set storage_quota_bytes = null where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  -- Account quota override for Bob: 500 bytes.
  update public.profiles set storage_quota_bytes = 500 where id = '22222222-2222-4222-8222-222222222222';
  v_blocked := false;
  v_msg := null;
  begin
    perform 1 from public.reserve_upload(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222',
      'bob-too-big.bin', 'application/octet-stream', 'other', 600, 'single', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then
    v_blocked := true;
    v_msg := sqlerrm;
  end;
  perform pg_temp.expect(v_blocked and v_msg = 'QUOTA_EXCEEDED:account', 'upload above the account quota is rejected with QUOTA_EXCEEDED:account');
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222',
    'bob-note.txt', 'text/plain', 'text', 500, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform set_config('test.p2_bob_file', v_res.file_id::text, true);
  perform set_config('test.p2_bob_session', v_res.upload_id::text, true);
  update public.profiles set storage_quota_bytes = null where id = '22222222-2222-4222-8222-222222222222';

  -- Rejections: too large, non-member, bad name, negative size, bad multipart plan.
  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.reserve_upload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
      'huge.bin', 'application/octet-stream', 'other', 100000001, 'single', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'FILE_TOO_LARGE', 'files above the configured size limit are rejected');

  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.reserve_upload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '33333333-3333-4333-8333-333333333333',
      'intruder.txt', 'text/plain', 'text', 10, 'single', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'UPLOAD_FORBIDDEN', 'non-members cannot reserve uploads');

  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.reserve_upload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
      '   ', 'text/plain', 'text', 10, 'single', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'INVALID_FILE_NAME', 'blank file names are rejected');

  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.reserve_upload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
      'negative.bin', 'application/octet-stream', 'other', -1, 'single', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'INVALID_FILE_SIZE', 'negative sizes are rejected');

  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.reserve_upload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
      'bad-plan.bin', 'application/octet-stream', 'other', 6000000, 'multipart', null, null,
      100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'INVALID_MULTIPART_CONFIG', 'multipart uploads without a part plan are rejected');

  -- Completion verifies ownership, idempotency and that the real size never exceeds the reserved size.
  select * into v_res from public.complete_upload_record(current_setting('test.p2_report_session')::uuid,
    '11111111-1111-4111-8111-111111111111', 1000, 'etag-report');
  perform pg_temp.expect(v_res.name = 'Report.pdf' and v_res.size_bytes = 1000, 'complete_upload_record returns the verified file');
  perform pg_temp.expect((select status from public.files where id = current_setting('test.p2_report_file')::uuid) = 'ready', 'completed file becomes ready');
  perform pg_temp.expect((select status from public.upload_sessions where id = current_setting('test.p2_report_session')::uuid) = 'completed', 'completed session is closed');

  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.complete_upload_record(current_setting('test.p2_report_session')::uuid,
      '11111111-1111-4111-8111-111111111111', 1000, 'etag-report');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'UPLOAD_ALREADY_COMPLETED', 'a completed upload cannot be completed twice');

  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.complete_upload_record(current_setting('test.p2_bob_session')::uuid,
      '11111111-1111-4111-8111-111111111111', 500, 'etag-stolen');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'UPLOAD_SESSION_NOT_FOUND', 'another user cannot complete someone else''s upload');

  perform 1 from public.complete_upload_record(current_setting('test.p2_bob_session')::uuid,
    '22222222-2222-4222-8222-222222222222', 500, 'etag-bob');

  -- Size mismatch: reserve 400, claim 401 on completion.
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'mismatch.bin', 'application/octet-stream', 'other', 400, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform set_config('test.p2_mismatch_session', v_res.upload_id::text, true);
  v_blocked := false; v_msg := null;
  begin
    perform 1 from public.complete_upload_record(v_res.upload_id, '11111111-1111-4111-8111-111111111111', 401, 'etag-big');
  exception when others then v_blocked := true; v_msg := sqlerrm; end;
  perform pg_temp.expect(v_blocked and v_msg = 'SIZE_MISMATCH', 'completion rejects an object larger than the reserved size');
  perform pg_temp.expect((select status from public.files where id = v_res.file_id) = 'uploading', 'a rejected completion leaves the row uploading');

  -- Expired ready file (to be reaped by expire_files below).
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'old.txt', 'text/plain', 'text', 10, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform 1 from public.complete_upload_record(v_res.upload_id, '11111111-1111-4111-8111-111111111111', 10, 'etag-old');
  update public.files set expires_at = now() - interval '1 day' where id = v_res.file_id;

  -- Soft-deleted (deletion pending) file + its cleanup job, as the server writes them.
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'pending.bin', 'application/octet-stream', 'other', 300, 'single', null, null,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  update public.files set status = 'deletion_pending', deleted_at = now(), deletion_reason = 'user_deleted' where id = v_res.file_id;
  insert into public.file_deletion_jobs (file_id, room_id, storage_key, reason, status)
  values (v_res.file_id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', v_res.storage_key, 'user_deleted', 'pending');

  -- Fully deleted row: must never be visible to members and must not enqueue another job.
  insert into public.files (id, room_id, uploader_id, uploader_name, storage_key, original_name, name, mime_type, category, size_bytes, status, deleted_at, deletion_reason, expires_at)
  values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Alice A.',
          'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'gone.bin', 'gone.bin',
          'application/octet-stream', 'other', 250, 'deleted', now(), 'user_deleted', now() + interval '10 days');

  -- Download history: one single-file download by Alice and one ZIP by Bob.
  insert into public.file_downloads (file_id, room_id, user_id, user_name, file_name, kind, bytes)
  values (current_setting('test.p2_report_file')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Alice A.', 'Report.pdf', 'single', 1000),
         (null, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '22222222-2222-4222-8222-222222222222', 'Bob', 'Report.pdf + 1 more', 'zip', 2000);

  -- Storage usage: defaults + live usage (Alice: 4210 bytes, room: 4710 bytes).
  select * into v_res from public.get_storage_usage('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 9000000, 8000000);
  perform pg_temp.expect(v_res.room_quota_bytes = 9000000 and v_res.account_quota_bytes = 8000000, 'usage uses the default quotas when no override is set');
  perform pg_temp.expect(v_res.room_bytes = 4710, format('room usage sums uploading + ready + deletion_pending rows (got %s)', v_res.room_bytes));
  perform pg_temp.expect(v_res.account_bytes = 4210, format('account usage sums only the caller''s rows (got %s)', v_res.account_bytes));
  update public.rooms set storage_quota_bytes = 7000 where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  select * into v_res from public.get_storage_usage('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 9000000, 8000000);
  perform pg_temp.expect(v_res.room_quota_bytes = 7000, 'room quota override takes precedence over the default');
  update public.rooms set storage_quota_bytes = null where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  reset role;
end
$$;

-- ============================================================================
-- F3. Phase 2 - row level security on files, upload sessions & history
-- ============================================================================
do $$
declare
  v_names text;
  v_count integer;
  v_blocked boolean;
begin
  -- Alice (room owner): sees only ready, non-expired files in her room.
  perform pg_temp.act_as('11111111-1111-4111-8111-111111111111');
  set local role authenticated;

  select count(*), string_agg(name, ',' order by name) into v_count, v_names from public.files;
  perform pg_temp.expect(v_count = 2 and v_names = 'Report.pdf,bob-note.txt', format('Alice sees exactly the two ready, non-expired files (got %s: %s)', v_count, v_names));
  perform pg_temp.expect((select count(*) from public.files where name = 'old.txt') = 0, 'expired files are hidden from members');
  perform pg_temp.expect((select count(*) from public.files where status <> 'ready') = 0, 'non-ready files are hidden from members');
  perform pg_temp.expect((select count(*) from public.upload_sessions) = 7, 'Alice sees only her own upload sessions');
  perform pg_temp.expect((select count(*) from public.upload_sessions where uploader_id <> '11111111-1111-4111-8111-111111111111') = 0, 'Alice cannot see Bob''s upload session');
  perform pg_temp.expect((select count(*) from public.file_downloads) = 2, 'room members can read the room download history');

  v_blocked := false;
  begin
    insert into public.files (room_id, storage_key, original_name, name, mime_type, category, size_bytes, status)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'forged.txt', 'forged.txt', 'text/plain', 'text', 5, 'ready');
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not insert files directly');

  v_blocked := false;
  begin
    update public.files set status = 'deleted' where name = 'Report.pdf';
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not update files directly');

  v_blocked := false;
  begin
    delete from public.files where name = 'Report.pdf';
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not delete files directly');

  v_blocked := false;
  begin
    insert into public.upload_sessions (file_id, room_id, uploader_id, upload_mode, declared_size_bytes, expires_at)
    values (current_setting('test.p2_report_file')::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'single', 10, now() + interval '1 hour');
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not insert upload sessions directly');

  v_blocked := false;
  begin
    insert into public.file_downloads (room_id, user_id, user_name, file_name, kind, bytes)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'Alice A.', 'faked.bin', 'single', 1);
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not write download history directly');

  v_blocked := false;
  begin
    perform 1 from public.file_deletion_jobs;
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not read the deletion job outbox');

  v_blocked := false;
  begin
    perform 1 from public.reserve_upload('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
      'x.txt', 'text/plain', 'text', 1, 'single', null, null, 1000, 1000, 1000, now() + interval '1 hour', now() + interval '1 day');
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not reserve uploads through the RPC');

  v_blocked := false;
  begin
    perform public.expire_files();
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'authenticated must not run maintenance RPCs');

  reset role;

  -- Bob (regular member): same files and history as Alice, but only his own session.
  perform pg_temp.act_as('22222222-2222-4222-8222-222222222222');
  set local role authenticated;

  perform pg_temp.expect((select count(*) from public.files) = 2, 'Bob sees the room''s ready files');
  perform pg_temp.expect((select count(*) from public.file_downloads) = 2, 'Bob sees the room download history');
  perform pg_temp.expect((select count(*) from public.upload_sessions) = 1, 'Bob sees exactly his own upload session');
  perform pg_temp.expect((select count(*) from public.upload_sessions where uploader_id = '22222222-2222-4222-8222-222222222222') = 1, 'Bob''s visible session is his');

  v_blocked := false;
  begin
    update public.files set name = 'Renamed by Bob' where name = 'Report.pdf';
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'members must not rename files directly');

  v_blocked := false;
  begin
    delete from public.file_downloads;
  exception when insufficient_privilege then v_blocked := true; end;
  perform pg_temp.expect(v_blocked, 'members must not erase download history');

  reset role;

  -- Carol (not a member of the room): sees nothing.
  perform pg_temp.act_as('33333333-3333-4333-8333-333333333333');
  set local role authenticated;

  perform pg_temp.expect((select count(*) from public.files) = 0, 'non-members must not see files of other rooms');
  perform pg_temp.expect((select count(*) from public.upload_sessions) = 0, 'non-members must not see upload sessions of other rooms');
  perform pg_temp.expect((select count(*) from public.file_downloads) = 0, 'non-members must not see download history of other rooms');

  reset role;
end
$$;

-- ============================================================================
-- F4. Phase 2 - maintenance RPCs: expiry and abandoned upload cleanup
-- ============================================================================
do $$
declare
  v_res record;
  v_count integer;
  v_job record;
begin
  set local role service_role;

  -- Expiry moves the ready, past-due file to deletion_pending and queues a job.
  perform pg_temp.expect(public.expire_files() = 1, 'expire_files reaps exactly the one expired file');
  perform pg_temp.expect(public.expire_files() = 0, 'expire_files is idempotent');
  perform pg_temp.expect((select status = 'deletion_pending' and deletion_reason = 'expired' from public.files where original_name = 'old.txt'), 'expired file is marked deletion_pending with reason expired');
  select * into v_job from public.file_deletion_jobs j join public.files f on f.id = j.file_id where f.original_name = 'old.txt';
  perform pg_temp.expect(v_job.reason = 'expired' and v_job.status = 'pending', 'expiry enqueues a pending bucket cleanup job');

  -- Abandoned multipart upload: expired session → file row removed → abort job carries the multipart upload id.
  select * into v_res from public.reserve_upload(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
    'abandoned.bin', 'application/octet-stream', 'other', 6000000, 'multipart', 5242880, 2,
    100000000, 100000000, 100000000, now() + interval '1 hour', now() + interval '10 days');
  perform set_config('test.p2_abandoned_key', v_res.storage_key, true);
  update public.files set multipart_upload_id = 'up-abandoned-1' where id = v_res.file_id;
  update public.upload_sessions set expires_at = now() - interval '1 minute' where id = v_res.upload_id;

  perform pg_temp.expect(public.abort_expired_upload_sessions(24) = 1, 'abort_expired_upload_sessions removes the abandoned upload');
  perform pg_temp.expect((select count(*) from public.files where id = v_res.file_id) = 0, 'abandoned file row is removed');
  perform pg_temp.expect((select count(*) from public.upload_sessions where id = v_res.upload_id) = 0, 'abandoned upload session is removed');
  select * into v_job from public.file_deletion_jobs where storage_key = current_setting('test.p2_abandoned_key');
  perform pg_temp.expect(v_job.reason = 'upload_aborted' and v_job.r2_upload_id = 'up-abandoned-1' and v_job.status = 'pending', 'abandoned upload enqueues an abort job that carries the multipart upload id');
  perform pg_temp.expect(public.abort_expired_upload_sessions(24) = 0, 'abandoned upload cleanup is idempotent');

  -- A fully deleted row never produces a cleanup job.
  perform pg_temp.expect((select count(*) from public.file_deletion_jobs where storage_key = 'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/dddddddd-dddd-4ddd-8ddd-dddddddddddd') = 0, 'already-deleted rows are not queued again');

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
  perform pg_temp.expect((select count(*) from public.files where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'files are removed with their room');
  perform pg_temp.expect((select count(*) from public.upload_sessions where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'upload sessions are removed with their room');
  perform pg_temp.expect((select count(*) from public.file_downloads where room_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') = 0, 'download history is removed with its room');
  perform pg_temp.expect((select count(*) from public.file_deletion_jobs where storage_key like 'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%' and status = 'pending') = 9,
    format('bucket cleanup jobs survive room deletion and cover every removed object (got %s)', (select count(*) from public.file_deletion_jobs where storage_key like 'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%')));
  perform pg_temp.expect((select bool_and(reason = 'row_deleted') from public.file_deletion_jobs where storage_key like 'rooms/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/%' and storage_key not in (select storage_key from public.file_deletion_jobs where reason in ('user_deleted', 'expired', 'upload_aborted'))) is true, 'cascade-removed files are queued with reason row_deleted');

  -- Deleting the auth user is an auth-admin operation (service role through the
  -- Auth admin API on Supabase); here we run it as the superuser.
  reset role;
  delete from auth.users where id = '22222222-2222-4222-8222-222222222222';
  perform pg_temp.expect((select count(*) from public.profiles where id = '22222222-2222-4222-8222-222222222222') = 0, 'profile is removed with the auth user');
end
$$;

do $$
begin
  -- Corrective #18: FK columns must be nullable so ON DELETE SET NULL works.
  perform pg_temp.expect(
    (select is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'sender_id') = 'YES',
    'messages.sender_id is nullable (SET NULL compatible)');
  perform pg_temp.expect(
    (select is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'feedback_reports' and column_name = 'user_id') = 'YES',
    'feedback_reports.user_id is nullable (SET NULL compatible)');
  -- Corrective #18: admin_deleted is a valid deletion reason in both constraints.
  perform pg_temp.expect(
    (select pg_get_constraintdef(oid) from pg_constraint where conname = 'files_deletion_reason_valid') like '%admin_deleted%',
    'files deletion_reason constraint includes admin_deleted');
  perform pg_temp.expect(
    (select pg_get_constraintdef(oid) from pg_constraint where conname = 'file_deletion_jobs_reason_valid') like '%admin_deleted%',
    'file_deletion_jobs reason constraint includes admin_deleted');
end
$$;

-- ============================================================================
-- J. Security hardening #19: guest validity gate (H1), presence policies (M1),
--    guest quota in reserve_upload (M3), atomic download counter (L5)
-- ============================================================================
do $$
declare
  v_guest constant uuid := '44444444-4444-4444-8444-444444444444';
  v_room constant uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  v_file_id uuid;
  v_blocked boolean;
begin
  reset role;
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
    (v_guest, 'guest@test.dev', '{"guest": true, "display_name": "Guest"}', now());
  insert into public.rooms (id, code, name, description, owner_id)
  values (v_room, 'CCCC2345', 'Hardening Room', 'test', '11111111-1111-4111-8111-111111111111');
  insert into public.room_members (room_id, user_id, role) values
    (v_room, v_guest, 'member');
  insert into public.guest_sessions (guest_id, display_name, expires_at)
  values (v_guest::text, 'Guest', now() + interval '1 hour');
  update public.profiles set guest_upload_quota_bytes = 1000 where id = v_guest;

  -- Valid guest: membership visible, room readable via RLS.
  perform pg_temp.act_as(v_guest);
  set local role authenticated;
  perform pg_temp.expect(public.is_room_member(v_room, v_guest), 'valid guest passes is_room_member');
  perform pg_temp.expect((select count(*) from public.rooms where id = v_room) = 1, 'valid guest can read member room');
  reset role;

  -- Presence: members see typing/online rows for their room; outsiders see none.
  insert into public.chat_typing (room_id, user_id) values (v_room, '11111111-1111-4111-8111-111111111111');
  insert into public.online_status (user_id, in_room_id) values ('11111111-1111-4111-8111-111111111111', v_room);
  perform pg_temp.act_as('33333333-3333-4333-8333-333333333333');
  set local role authenticated;
  perform pg_temp.expect((select count(*) from public.chat_typing where room_id = v_room) = 0, 'non-member cannot read chat_typing');
  perform pg_temp.expect((select count(*) from public.online_status where user_id = '11111111-1111-4111-8111-111111111111') = 0, 'non-member cannot read online_status');
  reset role;
  perform pg_temp.act_as('11111111-1111-4111-8111-111111111111');
  set local role authenticated;
  perform pg_temp.expect((select count(*) from public.chat_typing where room_id = v_room) = 1, 'member can read chat_typing');
  perform pg_temp.expect((select count(*) from public.online_status where user_id = '11111111-1111-4111-8111-111111111111') = 1, 'member can read online_status of co-room user');
  reset role;

  -- Guest quota (M3): 2000 bytes against a 1000-byte guest cap is rejected;
  -- a small valid reservation succeeds and yields a file row.
  v_blocked := false;
  begin
    perform public.reserve_upload(v_room, v_guest, 'big.bin', 'application/octet-stream', 'other',
      2000, 'single', null, null, 100000000, 100000000, 100000000,
      now() + interval '1 hour', now() + interval '7 days');
  exception when others then
    v_blocked := sqlerrm like 'QUOTA_EXCEEDED%';
  end;
  perform pg_temp.expect(v_blocked, 'guest upload over guest quota is rejected atomically');

  select file_id into v_file_id from public.reserve_upload(v_room, v_guest, 'small.bin', 'application/octet-stream', 'other',
    500, 'single', null, null, 100000000, 100000000, 100000000,
    now() + interval '1 hour', now() + interval '7 days');
  perform pg_temp.expect(v_file_id is not null, 'valid guest under quota can reserve upload');

  -- L5: atomic counter increments exactly.
  perform public.increment_file_download_count(v_file_id);
  perform public.increment_file_download_count(v_file_id);
  perform pg_temp.expect((select download_count from public.files where id = v_file_id) = 2, 'download_count increments atomically');

  -- Expire the guest (drop the future-expiry CHECK inside this rolled-back
  -- transaction, mirroring the E2E maintenance test): RLS membership, room
  -- reads and new reservations must all fail closed.
  alter table public.guest_sessions drop constraint guest_sessions_expire_future;
  update public.guest_sessions set expires_at = now() - interval '1 minute', revoked = true, revoked_at = now()
  where guest_id = v_guest::text;
  perform pg_temp.expect(not public.is_room_member(v_room, v_guest), 'expired guest fails is_room_member');
  perform pg_temp.act_as(v_guest);
  set local role authenticated;
  perform pg_temp.expect((select count(*) from public.rooms where id = v_room) = 0, 'expired guest cannot read rooms via RLS');
  perform pg_temp.expect(not public.is_room_member(v_room), 'expired guest fails 1-arity is_room_member');
  reset role;

  v_blocked := false;
  begin
    perform public.reserve_upload(v_room, v_guest, 'late.bin', 'application/octet-stream', 'other',
      10, 'single', null, null, 100000000, 100000000, 100000000,
      now() + interval '1 hour', now() + interval '7 days');
  exception when others then
    v_blocked := sqlerrm = 'UPLOAD_FORBIDDEN';
  end;
  perform pg_temp.expect(v_blocked, 'expired guest cannot reserve uploads');

  -- Registered users are unaffected by the guest gate.
  perform pg_temp.expect(public.guest_access_valid_for('11111111-1111-4111-8111-111111111111'), 'registered user passes guest gate');
  perform pg_temp.expect(not public.guest_access_valid_for(null), 'null user fails guest gate');

  -- Maintenance lock table exists and is invisible to authenticated.
  perform pg_temp.expect(to_regclass('public.maintenance_locks') is not null, 'maintenance_locks table exists');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.maintenance_locks', 'select'), 'authenticated cannot read maintenance_locks');
end
$$;

select 'ALL RLS & INTEGRITY TESTS PASSED' as result;
rollback;
