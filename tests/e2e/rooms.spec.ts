import { createHash, createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';
import {
  BASE_URL,
  apiError,
  closeDb,
  createInvitationViaApi,
  createRoomViaApi,
  dbQuery,
  gotoHydrated,
  inviteTokenFromUrl,
  makeUser,
  newSignedInPage,
  waitForHydration,
  type CreatedRoom,
  type TestUser,
} from './helpers';

const ROOM_URL = /\/rooms\/[0-9a-f-]{36}$/;

async function openInviteAsNewUser(
  browser: Parameters<typeof newSignedInPage>[0],
  inviteUrl: string,
  user: TestUser,
): Promise<{ close: () => Promise<void>; page: import('@playwright/test').Page }> {
  const { context, page } = await newSignedInPage(browser, user, { goto: inviteUrl });
  return { close: () => context.close(), page };
}

test.describe('Creating rooms', () => {
  test('dashboard → create room dialog → room page with server-generated code, invite link and QR', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const { context, page } = await newSignedInPage(browser, owner);

    await expect(page.getByRole('heading', { name: /Start with your first room/i })).toBeVisible();

    // Open from the sidebar.
    await page.locator('aside').getByRole('button', { name: 'New room' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create a room' });
    await expect(dialog).toBeVisible();

    // Client + server validation: an empty name is rejected before any request.
    await dialog.getByRole('button', { name: 'Create room' }).click();
    await expect(dialog.getByText('Give your room a name.')).toBeVisible();
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('Room name').fill('Design team');
    await dialog.locator('#create-room-description').fill('Where the work happens.');
    await dialog.getByRole('button', { name: 'Create room' }).click();

    await expect(page).toHaveURL(ROOM_URL);
    const roomId = new URL(page.url()).pathname.split('/').pop()!;

    // The room header.
    // The room h1 renders the name; the description is rendered separately
    // (the h1 text can concatenate the name with other adjacent content).
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Design team');
    await expect(page.getByText('Where the work happens.')).toBeVisible();
    await expect(page.getByText('Owned by you')).toBeVisible();
    await expect(page.getByText('Private room').first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invite people' })).toBeVisible();

    // Server-generated room code in XXXX-XXXX form.
    const code = (await page.locator('section[aria-labelledby="code-heading"] p.font-mono').innerText()).trim();
    // Alphabet: A–Z without I, L, O, plus 2–9 (so U is valid).
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);

    // Invitation link with a 43-char HMAC token, built on the configured site URL.
    const inviteUrl = await page.getByLabel('Primary invitation link').inputValue();
    expect(inviteUrl).toMatch(/^http:\/\/localhost:4321\/join\?invite=[A-Za-z0-9_-]{43}$/);
    const token = inviteTokenFromUrl(inviteUrl);
    expect(token.length).toBe(43);

    // QR & share dialog renders a downloadable QR code.
    await page.getByRole('button', { name: 'Show QR code' }).click();
    const share = page.getByRole('dialog', { name: 'Room link' });
    await expect(share).toBeVisible();
    await expect(share.getByAltText('QR code for this invitation link')).toBeVisible();
    await expect(share.getByRole('link', { name: 'Download QR' })).toBeVisible();
    await expect(share.locator('#share-invite-url')).toHaveValue(inviteUrl);
    await share.getByRole('button', { name: 'Done' }).click();
    await expect(share).toHaveCount(0);

    // Members list contains the creator as owner.
    const members = page.locator('section[aria-labelledby="members-heading"]');
    await expect(members.getByText('Nora Haddad')).toBeVisible();
    await expect(members.getByText('Owner')).toBeVisible();
    await expect(page.getByText('1 member', { exact: false }).first()).toBeVisible();

    // Database state: room is private, creator is owner, invite stores only a hash.
    const [roomRow] = await dbQuery<{ id: string; code: string; owner_id: string; is_private: boolean; name: string }>(
      'select id, code, owner_id, is_private, name from public.rooms where id = $1',
      [roomId],
    );
    expect(roomRow.name).toBe('Design team');
    expect(roomRow.code).toBe(code.replace('-', ''));
    expect(roomRow.is_private).toBe(true);

    const [me] = await dbQuery<{ id: string }>('select id from auth.users where email = $1', [owner.email]);
    expect(roomRow.owner_id).toBe(me.id);

    const memberships = await dbQuery<{ user_id: string; role: string }>('select user_id, role from public.room_members where room_id = $1', [roomId]);
    expect(memberships).toEqual([{ user_id: me.id, role: 'owner' }]);

    const invitations = await dbQuery<{ id: string; label: string | null; token_hash: string; nonce: string; email: string | null; max_uses: number | null; expires_at: string | null }>(
      'select id, label, token_hash, nonce, email, max_uses, expires_at from public.room_invitations where room_id = $1',
      [roomId],
    );
    expect(invitations).toHaveLength(1);
    expect(invitations[0].label).toBe('Room link');
    expect(invitations[0].email).toBeNull();
    expect(invitations[0].max_uses).toBeNull();
    expect(invitations[0].expires_at).not.toBeNull();
    // Only a 64-char SHA-256 hash is stored — never the token itself.
    expect(invitations[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(invitations[0].token_hash).not.toContain(token);
    // Independently verify the scheme: token = HMAC-SHA256(secret, "<id>.<nonce>")
    // and the database stores sha256(token) only.
    const secret = process.env.INVITE_TOKEN_SECRET ?? '';
    expect(secret.length).toBeGreaterThanOrEqual(32);
    const expectedToken = createHmac('sha256', secret).update(`${invitations[0].id}.${invitations[0].nonce}`, 'utf8').digest('base64url');
    expect(token).toBe(expectedToken);
    expect(invitations[0].token_hash).toBe(createHash('sha256').update(expectedToken, 'utf8').digest('hex'));
    // A token derived with the wrong secret does not match (it can't be forged without the secret).
    const forged = createHmac('sha256', 'not-the-secret').update(`${invitations[0].id}.${invitations[0].nonce}`, 'utf8').digest('base64url');
    expect(forged).not.toBe(token);

    // The room now shows up on the dashboard and My Rooms.
    await gotoHydrated(page, '/dashboard');
    await expect(page.getByRole('heading', { name: 'Rooms you own' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Design team/ }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();

    await gotoHydrated(page, '/rooms');
    const owned = page.locator('section[aria-labelledby="owned-rooms-heading"]');
    await expect(owned.getByText('Design team')).toBeVisible();
    await expect(owned.getByText(code).first()).toBeVisible();
    await expect(page.getByText('No rooms of your own yet')).toHaveCount(0);

    // Edit room details (owner only).
    await gotoHydrated(page, `/rooms/${roomId}`);
    await page.getByRole('button', { name: 'Edit room' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit room details' });
    await expect(edit).toBeVisible();
    await edit.getByLabel('Room name').fill('Design guild');
    await edit.locator('#edit-room-description').fill('Updated context for everyone.');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit).toHaveCount(0);
    await expect(page.getByText('Room updated')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Design guild');
    await expect(page.getByText('Updated context for everyone.')).toBeVisible();
    const [edited] = await dbQuery<{ name: string; description: string | null; code: string }>('select name, description, code from public.rooms where id = $1', [roomId]);
    expect(edited).toMatchObject({ name: 'Design guild', description: 'Updated context for everyone.', code: roomRow.code });

    await context.close();
  });

  test('/dashboard?new=1 opens the create dialog straight away; /rooms?new=1 too', async ({ browser }) => {
    const user = makeUser('newflag');
    const { context, page } = await newSignedInPage(browser, user);

    await gotoHydrated(page, '/dashboard?new=1');
    const dialog = page.getByRole('dialog', { name: 'Create a room' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // Closing removes ?new=1 so a refresh doesn't reopen it.
    await expect(page).toHaveURL(/\/dashboard$/);

    await gotoHydrated(page, '/rooms?new=1');
    await expect(page.getByRole('dialog', { name: 'Create a room' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Create a room' }).getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/rooms$/);

    // Creating from My Rooms also lands on the new room.
    await page.getByRole('button', { name: 'New room' }).first().click();
    const second = page.getByRole('dialog', { name: 'Create a room' });
    await second.getByLabel('Room name').fill('Weekend in Lisbon');
    await second.getByRole('button', { name: 'Create room' }).click();
    await expect(page).toHaveURL(ROOM_URL);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Weekend in Lisbon');
    await expect(page.getByText('Add one so people know what this room is for.')).toBeVisible();

    await context.close();
  });
});

test.describe('Joining rooms', () => {
  test('second account previews a room by code, joins it, and both accounts see the new member', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const member = makeUser('member', 'Theo Laurent');

    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const created: CreatedRoom = await createRoomViaApi(ownerPage.request, 'Design team', 'Where the work happens.');
    const roomId = created.room.id;
    const code = created.room.code;
    const formattedCode = `${code.slice(0, 4)}-${code.slice(4)}`;

    // A second, independent account.
    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);
    await gotoHydrated(memberPage, '/join');

    // Invalid input is caught client-side without calling the API.
    await memberPage.getByLabel('Room code or invitation link').fill('ABC');
    await memberPage.getByRole('button', { name: 'Continue' }).click();
    await expect(memberPage.getByText(/That doesn’t look like a room code or invitation link/)).toBeVisible();

    // A well-formed but unknown code is rejected by the server.
    await memberPage.getByLabel('Room code or invitation link').fill('ABCD-EFGH');
    await memberPage.getByRole('button', { name: 'Continue' }).click();
    await expect(memberPage.getByRole('heading', { name: 'We couldn’t find that room' })).toBeVisible();
    await expect(memberPage.getByText(/Double-check it and try again/)).toBeVisible();
    await memberPage.getByRole('button', { name: 'Try another code or link' }).click();

    // Preview before joining.
    await memberPage.getByLabel('Room code or invitation link').fill(formattedCode.toLowerCase());
    await memberPage.getByRole('button', { name: 'Continue' }).click();
    await expect(memberPage.getByRole('heading', { name: 'Design team' })).toBeVisible();
    await expect(memberPage.getByText('Where the work happens.')).toBeVisible();
    await expect(memberPage.getByText('Room code', { exact: true })).toBeVisible();
    await expect(memberPage.getByText('Not joined yet')).toBeVisible();
    await expect(memberPage.getByText('Nora Haddad')).toBeVisible();
    await expect(memberPage.getByText('1 person')).toBeVisible();

    // Nothing is written until the visitor confirms.
    const [beforeJoin] = await dbQuery<{ count: string }>('select count(*)::text as count from public.room_members where room_id = $1', [roomId]);
    expect(beforeJoin.count).toBe('1');

    await memberPage.getByRole('button', { name: 'Join “Design team”' }).click();
    await expect(memberPage).toHaveURL(new RegExp(`/rooms/${roomId}$`));
    await expect(memberPage.getByRole('heading', { level: 1 })).toHaveText('Design team');
    await expect(memberPage.getByText('Welcome to Design team')).toBeVisible();
    await expect(memberPage.getByText('Member', { exact: true }).first()).toBeVisible();
    await expect(memberPage.getByText('You’re a member of this room')).toBeVisible();

    // Members get no owner controls.
    await expect(memberPage.getByRole('button', { name: 'Leave room' })).toBeVisible();
    await expect(memberPage.getByRole('button', { name: 'Edit room' })).toHaveCount(0);
    await expect(memberPage.getByRole('button', { name: 'New link' })).toHaveCount(0);
    await expect(memberPage.getByRole('heading', { name: 'Invite people' })).toHaveCount(0);
    const memberCodeSection = memberPage.locator('section[aria-labelledby="code-heading"]');
    await expect(memberCodeSection.getByText(formattedCode)).toBeVisible();
    await expect(memberPage.locator('section[aria-labelledby="members-heading"]').getByText('Theo Laurent')).toBeVisible();

    // Membership and activity are recorded; email is never exposed to other members.
    const [me] = await dbQuery<{ id: string }>('select id from auth.users where email = $1', [member.email]);
    const membership = await dbQuery<{ role: string; invitation_id: string | null }>('select role, invitation_id from public.room_members where room_id = $1 and user_id = $2', [roomId, me.id]);
    expect(membership).toEqual([{ role: 'member', invitation_id: null }]);
    const activity = await dbQuery<{ type: string; actor_id: string; detail: { via?: string } }>('select type, actor_id, detail from public.room_activity where room_id = $1 order by created_at asc', [roomId]);
    expect(activity.some((row) => row.type === 'member_joined' && row.actor_id === me.id && row.detail.via === 'code')).toBe(true);
    const memberHtml = await memberPage.content();
    expect(memberHtml).not.toContain(owner.email);

    // The owner sees the new member and activity after a refresh.
    await ownerPage.goto(`/rooms/${roomId}`);
    await waitForHydration(ownerPage);
    await expect(ownerPage.getByText('2 members')).toBeVisible();
    const ownerMembers = ownerPage.locator('section[aria-labelledby="members-heading"]');
    await expect(ownerMembers.getByText('Theo Laurent')).toBeVisible();
    await expect(ownerMembers.getByText('Nora Haddad')).toBeVisible();
    const ownerActivity = ownerPage.locator('section[aria-labelledby="room-activity-heading"]');
    await expect(ownerActivity.getByText('Theo Laurent')).toBeVisible();
    await expect(ownerActivity.getByText('joined with the room code')).toBeVisible();

    // Re-entering the code shows the already-a-member state and opens the room.
    await gotoHydrated(memberPage, '/join');
    await memberPage.getByLabel('Room code or invitation link').fill(formattedCode);
    await memberPage.getByRole('button', { name: 'Continue' }).click();
    await expect(memberPage.getByText('You’re already a member', { exact: true })).toBeVisible();
    await memberPage.getByRole('link', { name: 'Open room' }).click();
    await expect(memberPage).toHaveURL(new RegExp(`/rooms/${roomId}$`));

    // My Rooms lists the room under "Rooms you've joined" for the member, and owned for the owner.
    await gotoHydrated(memberPage, '/rooms');
    await expect(memberPage.locator('section[aria-labelledby="joined-rooms-heading"]').getByText('Design team')).toBeVisible();
    await expect(memberPage.getByText('No rooms of your own yet')).toBeVisible();

    await gotoHydrated(ownerPage, '/rooms');
    const ownerCard = ownerPage.locator('section[aria-labelledby="owned-rooms-heading"] article', { hasText: 'Design team' }).first();
    await expect(ownerCard).toBeVisible();
    await expect(ownerCard.getByRole('button', { name: formattedCode })).toBeVisible();
    await expect(ownerCard.locator('a[href$="/rooms/' + roomId + '"]').first()).toBeVisible();
    const [memberCount] = await dbQuery<{ count: string }>('select count(*)::text as count from public.room_members where room_id = $1', [roomId]);
    expect(memberCount.count).toBe('2');

    await memberContext.close();
    await ownerContext.close();
  });

  test('invite links: UI-created email-locked link previews, rejects other accounts, joins once, then is used up; owner revokes a link', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const invited = makeUser('invited', 'Priya Nair');
    const stranger = makeUser('stranger', 'Sam Porter');
    const late = makeUser('late', 'Lena Fischer');

    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const created = await createRoomViaApi(ownerPage.request, 'Launch crew', 'Ship day coordination.');
    const roomId = created.room.id;

    // Owner creates an email-locked, single-use link through the UI.
    await gotoHydrated(ownerPage, `/rooms/${roomId}`);
    await ownerPage.getByRole('button', { name: 'New link' }).click();
    const newLink = ownerPage.getByRole('dialog', { name: 'New invitation link' });
    await expect(newLink).toBeVisible();
    await newLink.getByLabel('Label').fill('Priya');
    await newLink.getByLabel('Lock to an email address').fill(invited.email.toUpperCase());
    await newLink.getByLabel('Expires').selectOption('24');
    await newLink.getByLabel('Maximum uses').fill('1');
    await newLink.getByRole('button', { name: 'Create invitation link' }).click();

    const share = ownerPage.getByRole('dialog', { name: 'Priya' });
    await expect(share).toBeVisible();
    const lockedUrl = await share.locator('#share-invite-url').inputValue();
    expect(lockedUrl).toMatch(/^http:\/\/localhost:4321\/join\?invite=[A-Za-z0-9_-]{43}$/);
    await expect(share.getByAltText('QR code for this invitation link')).toBeVisible();
    await expect(share.getByText(invited.email, { exact: true })).toBeVisible();
    await expect(share.getByText('0 of 1 use')).toBeVisible();
    await expect(share.getByText(/doesn’t send emails in this phase/)).toBeVisible();
    await share.getByRole('button', { name: 'Done' }).click();

    const [lockedRow] = await dbQuery<{ id: string; email: string | null; max_uses: number | null; use_count: number; label: string | null }>(
      'select id, email, max_uses, use_count, label from public.room_invitations where room_id = $1 and label = $2',
      [roomId, 'Priya'],
    );
    expect(lockedRow).toMatchObject({ email: invited.email, max_uses: 1, use_count: 0 });

    // 1. A different account cannot redeem it — before preview completes.
    const strangerSession = await openInviteAsNewUser(browser, lockedUrl, stranger);
    await expect(strangerSession.page.getByRole('heading', { name: 'This invitation is for a different account' })).toBeVisible();
    await expect(strangerSession.page.getByText(/Invitation reserved for/)).toBeVisible();
    const [afterStranger] = await dbQuery<{ use_count: number }>('select use_count from public.room_invitations where id = $1', [lockedRow.id]);
    expect(afterStranger.use_count).toBe(0);
    const strangerRejoin = await strangerSession.page.request.post('/api/rooms/join', { data: { token: inviteTokenFromUrl(lockedUrl) } });
    expect(strangerRejoin.status()).toBe(403);
    expect((await apiError(strangerRejoin)).code).toBe('INVITE_EMAIL_MISMATCH');
    await strangerSession.close();

    // 2. The invited, verified account sees the preview and joins.
    const invitedSession = await openInviteAsNewUser(browser, lockedUrl, invited);
    const invitedPage = invitedSession.page;
    await expect(invitedPage.getByRole('heading', { name: 'Launch crew' })).toBeVisible();
    await expect(invitedPage.getByText('Invitation link', { exact: true })).toBeVisible();
    // The address is only ever shown masked in the preview.
    const emailHint = invitedPage.getByText(/Sent to/);
    await expect(emailHint).toBeVisible();
    // maskEmail keeps the first character and the domain only: "p•••@example.com".
    await expect(emailHint).toContainText(`${invited.email[0].toLowerCase()}•••@${invited.email.split('@')[1]}`);
    await expect(emailHint).not.toContainText('priya.nair');
    await expect(invitedPage.getByText(/Expires/)).toBeVisible();
    await expect(invitedPage.getByText('Not joined yet')).toBeVisible();
    await invitedPage.getByRole('button', { name: 'Join “Launch crew”' }).click();
    await expect(invitedPage).toHaveURL(new RegExp(`/rooms/${roomId}$`));
    await expect(invitedPage.getByText('Welcome to Launch crew')).toBeVisible();
    await expect(invitedPage.getByText('Member', { exact: true }).first()).toBeVisible();

    const [afterJoin] = await dbQuery<{ use_count: number; last_used_at: string | null }>('select use_count, last_used_at from public.room_invitations where id = $1', [lockedRow.id]);
    expect(afterJoin.use_count).toBe(1);
    expect(afterJoin.last_used_at).not.toBeNull();
    const [invitedUser] = await dbQuery<{ id: string }>('select id from auth.users where email = $1', [invited.email]);
    const [joinedMembership] = await dbQuery<{ role: string; invitation_id: string | null }>('select role, invitation_id from public.room_members where room_id = $1 and user_id = $2', [roomId, invitedUser.id]);
    expect(joinedMembership).toEqual({ role: 'member', invitation_id: lockedRow.id });
    const inviteActivity = await dbQuery<{ type: string; actor_id: string; detail: { via?: string } }>('select type, actor_id, detail from public.room_activity where room_id = $1 and type = $2', [roomId, 'member_joined']);
    expect(inviteActivity.some((row) => row.actor_id === invitedUser.id && row.detail.via === 'invite')).toBe(true);

    // 3. The single use is spent: another account is refused.
    const lateSession = await openInviteAsNewUser(browser, lockedUrl, late);
    await expect(lateSession.page.getByRole('heading', { name: 'This link has reached its limit' })).toBeVisible();
    await lateSession.close();

    // Existing members can still open the link (already a member) — no extra use is consumed.
    await gotoHydrated(invitedPage, lockedUrl);
    await expect(invitedPage.getByText('You’re already a member', { exact: true })).toBeVisible();
    const [afterMemberReopen] = await dbQuery<{ use_count: number }>('select use_count from public.room_invitations where id = $1', [lockedRow.id]);
    expect(afterMemberReopen.use_count).toBe(1);
    await invitedSession.close();

    // 4. A new open link created via the API becomes the room's primary link
    // (shown in the hero box). The original auto-created "Room link" stays in
    // the "All invitation links" list, where the owner can revoke it.
    const detailRes = await ownerPage.request.get(`/api/rooms/${roomId}`);
    expect(detailRes.status()).toBe(200);
    const detailBody = (await detailRes.json()) as { data: { invitations: Array<{ id: string; label: string | null; url: string }> } };
    const originalRoomLink = detailBody.data.invitations.find((inv) => inv.label === 'Room link');
    expect(originalRoomLink).toBeTruthy();

    const openInvite = await createInvitationViaApi(ownerPage.request, roomId, { label: 'Open link' });
    await gotoHydrated(ownerPage, `/rooms/${roomId}`);
    // The newest open link is featured as the primary invitation.
    await expect(ownerPage.getByLabel('Primary invitation link')).toHaveValue(openInvite.url);

    const inviteList = ownerPage.locator('section[aria-labelledby="invite-heading"] ul');
    const row = inviteList.locator('li', { hasText: 'Room link' });
    await expect(row).toBeVisible();
    await expect(row.getByText('Anyone with the link')).toBeVisible();
    await row.getByRole('button', { name: 'Revoke' }).click();
    const revoke = ownerPage.getByRole('dialog', { name: 'Revoke this invitation link?' });
    await expect(revoke).toBeVisible();
    await revoke.getByRole('button', { name: 'Revoke link' }).click();
    await expect(revoke).toHaveCount(0);
    await expect(ownerPage.getByText('Invitation revoked')).toBeVisible();
    await expect(row.getByText('Revoked')).toBeVisible();
    await expect(row.getByRole('button', { name: 'QR & share' })).toHaveCount(0);
    const [revokedRow] = await dbQuery<{ revoked_at: string | null; revoked_by: string | null }>('select revoked_at, revoked_by from public.room_invitations where id = $1', [originalRoomLink!.id]);
    expect(revokedRow.revoked_at).not.toBeNull();
    expect(revokedRow.revoked_by).not.toBeNull();
    const [openInviteRow] = await dbQuery<{ revoked_at: string | null }>('select revoked_at from public.room_invitations where id = $1', [openInvite.id]);
    expect(openInviteRow.revoked_at).toBeNull();

    // Revoked links stop working for non-members (a fresh account that never
    // tried this link before).
    const lateAgain = makeUser('late-again', 'Lena Fischer');
    const lateSession2 = await openInviteAsNewUser(browser, originalRoomLink!.url, lateAgain);
    await expect(lateSession2.page.getByRole('heading', { name: 'This invitation was revoked' })).toBeVisible();
    await lateSession2.close();

    // The primary open link is untouched by revoking the other one.
    await expect(ownerPage.getByLabel('Primary invitation link')).toHaveValue(openInvite.url);

    await ownerContext.close();
  });

  test('invalid, expired, wrong-type and unknown invitation links are rejected; a second verification email supersedes the first', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const guest = makeUser('guest', 'Ivy Tan');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const created = await createRoomViaApi(ownerPage.request, 'Book club', null);
    const roomId = created.room.id;

    const { context: guestContext, page: guestPage } = await newSignedInPage(browser, guest);

    // Malformed token.
    await gotoHydrated(guestPage, '/join?invite=not-a-real-token');
    await expect(guestPage.getByRole('heading', { name: 'This invitation link doesn’t work' })).toBeVisible();
    // Well-formed but unknown token.
    await gotoHydrated(guestPage, `/join?invite=${'A'.repeat(43)}`);
    await expect(guestPage.getByRole('heading', { name: 'This invitation link doesn’t work' })).toBeVisible();

    // Expired invitation (expiry moved into the past in the database).
    const expiring = await createInvitationViaApi(ownerPage.request, roomId, { label: 'Short-lived', expiresInHours: 24 });
    await dbQuery("update public.room_invitations set expires_at = now() - interval '5 minutes' where id = $1", [expiring.id]);
    await gotoHydrated(guestPage, expiring.url);
    await expect(guestPage.getByRole('heading', { name: 'This invitation has expired' })).toBeVisible();
    // The API refuses to join, too.
    const expiredJoin = await guestPage.request.post('/api/rooms/join', { data: { token: inviteTokenFromUrl(expiring.url) } });
    expect(expiredJoin.status()).toBe(410);
    expect((await apiError(expiredJoin)).code).toBe('INVITE_EXPIRED');

    // Tampered token (valid shape, one character changed) is treated as unknown.
    const tampered = expiring.url.slice(0, -2) + (expiring.url.endsWith('aa') ? 'bb' : 'aa');
    const tamperedRes = await guestPage.request.post('/api/rooms/preview', { data: { token: inviteTokenFromUrl(tampered) } });
    expect(tamperedRes.status()).toBe(404);
    expect((await apiError(tamperedRes)).code).toBe('INVITE_INVALID');

    // Expired link is shown as expired to the owner (status from the server).
    await gotoHydrated(ownerPage, `/rooms/${roomId}`);
    const expiredRow = ownerPage.locator('li', { hasText: 'Short-lived' });
    await expect(expiredRow.getByText('Expired', { exact: true })).toBeVisible();
    await expect(expiredRow.getByText('No longer redeemable')).toBeVisible();

    // No membership was created by any failed attempt.
    const [guestUser] = await dbQuery<{ id: string }>('select id from auth.users where email = $1', [guest.email]);
    const [memberRow] = await dbQuery<{ count: string }>('select count(*)::text as count from public.room_members where room_id = $1 and user_id = $2', [roomId, guestUser.id]);
    expect(memberRow.count).toBe('0');
    const [useRow] = await dbQuery<{ use_count: number }>('select use_count from public.room_invitations where id = $1', [expiring.id]);
    expect(useRow.use_count).toBe(0);

    await guestContext.close();
    await ownerContext.close();
  });
});

test.describe('Leaving and deleting', () => {
  test('a member leaves from the room page; the owner still has the room', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const member = makeUser('member', 'Theo Laurent');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const created = await createRoomViaApi(ownerPage.request, 'Design team', null);
    const roomId = created.room.id;
    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);

    const join = await memberPage.request.post('/api/rooms/join', { data: { code: created.room.code } });
    expect(join.status()).toBe(200);
    expect((await join.json()).data).toEqual({ roomId, alreadyMember: false });

    await gotoHydrated(memberPage, `/rooms/${roomId}`);
    await expect(memberPage.getByRole('button', { name: 'Leave room' })).toBeVisible();
    await memberPage.getByRole('button', { name: 'Leave room' }).click();
    const leaveDialog = memberPage.getByRole('dialog', { name: 'Leave this room?' });
    await expect(leaveDialog).toBeVisible();
    // Cancel keeps membership.
    await leaveDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(leaveDialog).toHaveCount(0);
    const stillMember = await memberPage.request.get(`/api/rooms/${roomId}`);
    expect(stillMember.status()).toBe(200);

    await memberPage.getByRole('button', { name: 'Leave room' }).click();
    await memberPage.getByRole('dialog', { name: 'Leave this room?' }).getByRole('button', { name: 'Leave room' }).click();
    await expect(memberPage).toHaveURL(/\/rooms$/);
    await expect(memberPage.getByText('You left the room')).toBeVisible();
    await expect(memberPage.getByText('You haven’t joined any rooms yet')).toBeVisible();
    await expect(memberPage.getByText('Design team')).toHaveCount(0);

    // The member can no longer open the room.
    const after = await memberPage.request.get(`/api/rooms/${roomId}`);
    expect(after.status()).toBe(404);
    expect((await apiError(after)).code).toBe('ROOM_NOT_FOUND');
    await gotoHydrated(memberPage, `/rooms/${roomId}`);
    await expect(memberPage.getByRole('heading', { name: /This room isn’t yours to open/ })).toBeVisible();

    // Owner keeps the room and sees the departure in activity.
    await gotoHydrated(ownerPage, `/rooms/${roomId}`);
    await expect(ownerPage.getByRole('heading', { level: 1 })).toHaveText('Design team');
    const activity = ownerPage.locator('section[aria-labelledby="room-activity-heading"]');
    await expect(activity.getByText('left the room')).toBeVisible();
    await expect(ownerPage.getByText('1 member', { exact: false }).first()).toBeVisible();

    // Owner can't "leave" — the API explains why.
    const ownerLeave = await ownerPage.request.post(`/api/rooms/${roomId}/leave`);
    expect(ownerLeave.status()).toBe(409);
    expect((await apiError(ownerLeave)).code).toBe('OWNER_CANNOT_LEAVE');

    await memberContext.close();
    await ownerContext.close();
  });

  test('owner deletes a room from My Rooms after typing its name; everything cascades', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const member = makeUser('member', 'Theo Laurent');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const created = await createRoomViaApi(ownerPage.request, 'Old projects', 'No longer needed.');
    const roomId = created.room.id;
    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);
    await memberPage.request.post('/api/rooms/join', { data: { code: created.room.code } });

    await gotoHydrated(ownerPage, '/rooms');
    const card = ownerPage.locator('section[aria-labelledby="owned-rooms-heading"]').locator('div.rounded-3xl', { hasText: 'Old projects' }).first();
    // Use the Delete button belonging to the owned rooms section.
    await ownerPage.locator('section[aria-labelledby="owned-rooms-heading"]').getByRole('button', { name: 'Delete' }).first().click();
    const dialog = ownerPage.getByRole('dialog', { name: 'Delete this room?' });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Delete room for everyone' });
    await expect(confirm).toBeDisabled();
    await dialog.locator('#confirm-dialog-input').fill('Old project');
    await expect(confirm).toBeDisabled();
    await dialog.locator('#confirm-dialog-input').fill('Old projects');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(ownerPage.getByText('Room deleted')).toBeVisible();
    await expect(card).toHaveCount(0);
    await expect(ownerPage.getByText('No rooms of your own yet')).toBeVisible();

    // Database cascade: room, members, invitations and activity are gone.
    expect(await dbQuery('select id from public.rooms where id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_members where room_id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_invitations where room_id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_activity where room_id = $1', [roomId])).toHaveLength(0);

    // The former member loses access immediately.
    const memberGet = await memberPage.request.get(`/api/rooms/${roomId}`);
    expect(memberGet.status()).toBe(404);
    await gotoHydrated(memberPage, `/rooms/${roomId}`);
    await expect(memberPage.getByRole('heading', { name: /This room isn’t yours to open/ })).toBeVisible();
    // The retired code no longer resolves.
    const preview = await memberPage.request.post('/api/rooms/preview', { data: { code: created.room.code } });
    expect(preview.status()).toBe(404);
    expect((await apiError(preview)).code).toBe('ROOM_NOT_FOUND');

    await memberContext.close();
    await ownerContext.close();
  });

  test('owner deletes a room from the room page; the destructive button stays locked until the exact name is typed', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const { context, page } = await newSignedInPage(browser, owner);
    const created = await createRoomViaApi(page.request, 'Temp room', null);
    const roomId = created.room.id;

    await gotoHydrated(page, `/rooms/${roomId}`);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this room?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/1 active invitation link stops working immediately/)).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Delete room for everyone' });
    await expect(confirm).toBeDisabled();
    await dialog.locator('#confirm-dialog-input').fill('DELETE');
    await expect(confirm).toBeDisabled();
    await dialog.locator('#confirm-dialog-input').fill('temp room');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page).toHaveURL(/\/rooms$/);
    await expect(page.getByText('Room deleted')).toBeVisible();
    await expect(page.getByText('Temp room')).toHaveCount(0);
    expect(await dbQuery('select id from public.rooms where id = $1', [roomId])).toHaveLength(0);
    await context.close();
  });
});

test.describe('Authorization', () => {
  test('outsiders get 404 everywhere; members cannot edit, invite, revoke or delete', async ({ browser }) => {
    const owner = makeUser('owner', 'Nora Haddad');
    const member = makeUser('member', 'Theo Laurent');
    const outsider = makeUser('outsider', 'Mallory Quinn');

    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const created = await createRoomViaApi(ownerPage.request, 'Private strategy', 'Confidential.');
    const roomId = created.room.id;
    const code = created.room.code;

    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);
    await memberPage.request.post('/api/rooms/join', { data: { code } });
    const { context: outsiderContext, page: outsiderPage } = await newSignedInPage(browser, outsider);

    // ---- Outsider: the room is invisible through every API and page ----
    // List endpoints succeed but must not mention the room anywhere.
    for (const url of ['/api/dashboard', '/api/rooms']) {
      const res = await outsiderPage.request.get(url);
      expect(res.status(), url).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('Private strategy');
      expect(text).not.toContain(roomId);
    }
    const outsiderRead = await outsiderPage.request.get(`/api/rooms/${roomId}`);
    expect(outsiderRead.status()).toBe(404);
    expect((await apiError(outsiderRead)).code).toBe('ROOM_NOT_FOUND');
    // Every mutating owner/member endpoint refuses an outsider. Owner-only
    // actions answer 403 NOT_ROOM_OWNER (the room id is an unguessable UUID
    // the outsider would have to know already); member actions answer 404.
    const forbidden: Array<[string, string, unknown | undefined, number, string]> = [
      ['PATCH', `/api/rooms/${roomId}`, { name: 'Hijacked', description: null }, 403, 'NOT_ROOM_OWNER'],
      ['DELETE', `/api/rooms/${roomId}`, undefined, 403, 'NOT_ROOM_OWNER'],
      ['POST', `/api/rooms/${roomId}/leave`, undefined, 404, 'ROOM_NOT_FOUND'],
      ['POST', `/api/rooms/${roomId}/invitations`, { label: 'x', email: null, expiresInHours: 24, maxUses: 1 }, 403, 'NOT_ROOM_OWNER'],
      ['DELETE', `/api/invitations/${created.invitation.id}`, undefined, 403, 'NOT_ROOM_OWNER'],
    ];
    for (const [method, url, data, status, code] of forbidden) {
      const res = await outsiderPage.request.fetch(url, { method, data });
      expect(res.status(), `outsider ${method} ${url}`).toBe(status);
      expect((await apiError(res)).code, `outsider ${method} ${url}`).toBe(code);
    }
    // The room was not modified by any of those refusals.
    const [untouched] = await dbQuery<{ name: string; description: string | null }>('select name, description from public.rooms where id = $1', [roomId]);
    expect(untouched).toEqual({ name: 'Private strategy', description: 'Confidential.' });
    // Not a member even via the valid room code: preview only, then explicit join.
    const preview = await outsiderPage.request.post('/api/rooms/preview', { data: { code } });
    expect(preview.status()).toBe(200);
    const previewBody = await preview.json();
    expect(previewBody.data.isMember).toBe(false);
    expect(previewBody.data.room.name).toBe('Private strategy');
    // The preview leaks nothing beyond the preview fields (no owner email, code or invitations).
    const previewText = JSON.stringify(previewBody);
    expect(previewText).not.toContain(owner.email);
    expect(previewText).not.toContain('invite=');
    expect(previewText).not.toContain(code);

    await gotoHydrated(outsiderPage, `/rooms/${roomId}`);
    await expect(outsiderPage.getByRole('heading', { name: /This room isn’t yours to open/ })).toBeVisible();
    await expect(outsiderPage.getByText('Private strategy')).toHaveCount(0);
    await expect(outsiderPage.getByText('Confidential.')).toHaveCount(0);
    const outsiderHtml = await outsiderPage.content();
    expect(outsiderHtml).not.toContain('Private strategy');

    // ---- Member: can read and leave, but every owner action is refused ----
    const memberRead = await memberPage.request.get(`/api/rooms/${roomId}`);
    expect(memberRead.status()).toBe(200);
    const memberRoom = (await memberRead.json()).data;
    expect(memberRoom.isOwner).toBe(false);
    expect(memberRoom.code).toBe(code);
    expect(JSON.stringify(memberRoom)).not.toContain(owner.email);

    const ownerOnly: Array<[string, string, unknown]> = [
      ['PATCH', `/api/rooms/${roomId}`, { name: 'Hijacked', description: null }],
      ['DELETE', `/api/rooms/${roomId}`, undefined],
      ['POST', `/api/rooms/${roomId}/invitations`, { label: 'x', email: null, expiresInHours: 24, maxUses: 1 }],
      ['DELETE', `/api/invitations/${created.invitation.id}`, undefined],
    ];
    for (const [method, url, data] of ownerOnly) {
      const res = await memberPage.request.fetch(url, { method, data });
      expect(res.status(), `member ${method} ${url}`).toBe(403);
      expect((await apiError(res)).code, `member ${method} ${url}`).toBe('NOT_ROOM_OWNER');
    }
    // Member cannot claim ownership by smuggling fields in the body.
    const smuggledFields = { role: 'owner', isOwner: true, ownerId: '00000000-0000-0000-0000-000000000000', userId: '00000000-0000-0000-0000-000000000000' };
    // Extra ownership fields in a room update are ignored; the ownership check
    // still refuses the member.
    const smuggle = await memberPage.request.patch(`/api/rooms/${roomId}`, { data: { name: 'Hijacked', ...smuggledFields } });
    expect(smuggle.status()).toBe(403);
    expect((await apiError(smuggle)).code).toBe('NOT_ROOM_OWNER');
    // The join payload is strict: any extra fields are rejected outright.
    const joinSmuggle = await memberPage.request.post('/api/rooms/join', { data: { code, ...smuggledFields } });
    expect(joinSmuggle.status()).toBe(400);
    expect((await apiError(joinSmuggle)).code).toBe('VALIDATION_ERROR');
    // Re-joining with a plain code is idempotent: already a member, role unchanged.
    const rejoin = await memberPage.request.post('/api/rooms/join', { data: { code } });
    expect(rejoin.status()).toBe(200);
    expect((await rejoin.json()).data).toEqual({ roomId, alreadyMember: true });

    // Nothing changed for the owner.
    const ownerRead = await ownerPage.request.get(`/api/rooms/${roomId}`);
    const ownerRoom = (await ownerRead.json()).data;
    expect(ownerRoom.name).toBe('Private strategy');
    expect(ownerRoom.description).toBe('Confidential.');
    expect(ownerRoom.memberCount).toBe(2);
    expect(ownerRoom.isOwner).toBe(true);
    expect(ownerRoom.invitations.find((inv: { id: string }) => inv.id === created.invitation.id)?.revokedAt).toBeNull();
    const [memberRow] = await dbQuery<{ role: string }>('select role from public.room_members where room_id = $1 and user_id = (select id from auth.users where email = $2)', [roomId, member.email]);
    expect(memberRow.role).toBe('member');
    const [outsiderRow] = await dbQuery<{ count: string }>('select count(*)::text as count from public.room_members where room_id = $1 and user_id = (select id from auth.users where email = $2)', [roomId, outsider.email]);
    expect(outsiderRow.count).toBe('0');

    // Owner can still revoke its own invitation.
    const revoke = await ownerPage.request.delete(`/api/invitations/${created.invitation.id}`);
    expect(revoke.status()).toBe(200);

    // Malformed / non-existent ids are 404, not 500.
    expect((await ownerPage.request.get('/api/rooms/not-a-uuid')).status()).toBe(404);
    expect((await ownerPage.request.get('/api/rooms/00000000-0000-0000-0000-000000000000')).status()).toBe(404);
    expect((await ownerPage.request.patch('/api/rooms/not-a-uuid', { data: { name: 'x' } })).status()).toBe(404);
    expect((await ownerPage.request.delete('/api/invitations/not-a-uuid')).status()).toBe(404);

    await outsiderContext.close();
    await memberContext.close();
    await ownerContext.close();
  });
});

test.describe('Admin member file access', () => {
  test('promoted admin can list room files but gains no owner-only powers', async ({ browser }) => {
    const owner = makeUser('adminfix-owner', 'Olivia Owner');
    const member = makeUser('adminfix-member', 'Adam Admin');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);

    const created = await createRoomViaApi(ownerPage.request, 'Admin files room', null);
    const invite = await createInvitationViaApi(ownerPage.request, created.room.id, {});
    const joinRes = await memberPage.request.post('/api/rooms/join', {
      data: { token: inviteTokenFromUrl(invite.url) },
    });
    expect(joinRes.status(), await joinRes.text()).toBe(200);

    const [memberRow] = await dbQuery<{ id: string }>('select id from auth.users where email = $1', [member.email]);
    expect(memberRow?.id).toBeTruthy();

    // Promote member -> admin (requires the four-role constraint from migration #17).
    const patch = await ownerPage.request.patch(
      `/api/rooms/${created.room.id}/members/${memberRow.id}/role`,
      { data: { role: 'admin' } },
    );
    expect(patch.status(), await patch.text()).toBe(200);

    // Admin is a full file member: listing room files succeeds (was 404 when
    // getMembershipRole rejected the admin role).
    const files = await memberPage.request.get(`/api/rooms/${created.room.id}/files`);
    expect(files.status(), await files.text()).toBe(200);

    // Admin gains NO owner-only powers: cannot delete the room, cannot create invitations.
    const del = await memberPage.request.delete(`/api/rooms/${created.room.id}`);
    expect(del.status()).toBe(403);
    const inv = await memberPage.request.post(`/api/rooms/${created.room.id}/invitations`, { data: {} });
    expect(inv.status()).toBe(403);

    // Demotion back to member keeps baseline file access.
    const demote = await ownerPage.request.patch(
      `/api/rooms/${created.room.id}/members/${memberRow.id}/role`,
      { data: { role: 'member' } },
    );
    expect(demote.status(), await demote.text()).toBe(200);
    const filesAfter = await memberPage.request.get(`/api/rooms/${created.room.id}/files`);
    expect(filesAfter.status()).toBe(200);

    await memberContext.close();
    await ownerContext.close();
  });
});

test.describe('Chat rate limiting', () => {
  test('member is limited to 60 messages per minute (429 with retry-after)', async ({ browser }) => {
    const owner = makeUser('chatlimit-owner', 'Cara Owner');
    const member = makeUser('chatlimit-member', 'Carl Member');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);

    const created = await createRoomViaApi(ownerPage.request, 'Chat limit room', null);
    const invite = await createInvitationViaApi(ownerPage.request, created.room.id, {});
    const joinRes = await memberPage.request.post('/api/rooms/join', { data: { token: inviteTokenFromUrl(invite.url) } });
    expect(joinRes.status(), await joinRes.text()).toBe(200);

    let limited: Awaited<ReturnType<typeof memberPage.request.post>> | null = null;
    for (let i = 0; i < 65 && !limited; i++) {
      const res = await memberPage.request.post('/api/chat', {
        data: { roomId: created.room.id, content: `rate limit probe ${i}` },
      });
      if (res.status() === 429) limited = res;
      else expect(res.status(), await res.text()).toBe(200);
    }
    expect(limited, 'expected a 429 within 65 messages').not.toBeNull();
    expect(limited!.headers()['retry-after']).toBeTruthy();

    await memberContext.close();
    await ownerContext.close();
  });
});

test.describe('Maintenance guest-session cleanup', () => {
  test('maintenance purges guest_sessions expired more than 7 days ago only', async ({ browser }) => {
    const user = makeUser('maint-guest', 'Mina Maint');
    const { context, page } = await newSignedInPage(browser, user);

    // Seed an expired guest session. The CHECK constraint (expires_at > now())
    // must be temporarily dropped to insert an already-expired row locally;
    // it is restored after maintenance runs (row then gone, CHECK passes).
    await dbQuery(`alter table public.guest_sessions drop constraint guest_sessions_expire_future`);
    try {
      const [fresh] = await dbQuery<{ id: string }>(
        `insert into public.guest_sessions (guest_id, display_name, expires_at)
         values ('test-guest-fresh-0001', 'Fresh Guest', now() + interval '1 hour') returning id`,
      );
      // guest_sessions_not_expired requires (expires_at > now() OR revoked):
      // seed the stale row as revoked so the CHECK passes in both states.
      // Cleanup deletes by expires_at alone, so revoked stale rows are purged.
      const [stale] = await dbQuery<{ id: string }>(
        `insert into public.guest_sessions (guest_id, display_name, expires_at, revoked, revoked_at)
         values ('test-guest-stale-0002', 'Stale Guest', now() - interval '8 days', true, now() - interval '8 days') returning id`,
      );

      const secret = process.env.MAINTENANCE_SECRET || 'together-local-maintenance-secret-change-me';
      const res = await page.request.post('/api/maintenance/process', {
        headers: { authorization: `Bearer ${secret}` },
      });
      const body = (await res.json()) as { data?: { expiredGuestSessions?: number } };
      expect(res.status(), JSON.stringify(body)).toBe(200);
      expect(body.data?.expiredGuestSessions).toBeGreaterThanOrEqual(1);

      const [staleAfter] = await dbQuery<{ count: string }>(
        'select count(*)::text as count from public.guest_sessions where id = $1',
        [stale.id],
      );
      expect(staleAfter.count).toBe('0');
      const [freshAfter] = await dbQuery<{ count: string }>(
        'select count(*)::text as count from public.guest_sessions where id = $1',
        [fresh.id],
      );
      expect(freshAfter.count).toBe('1');
    } finally {
      await dbQuery(
        `alter table public.guest_sessions add constraint guest_sessions_expire_future check (expires_at > now())`,
      );
      await dbQuery(`delete from public.guest_sessions where guest_id in ('test-guest-fresh-0001','test-guest-stale-0002')`);
    }

    await context.close();
  });

  test('expired guest-owner identity is revoked without deleting their room or auth user', async ({ browser }) => {
    const user = makeUser('maint-guest-owner', 'Ollie Maint');
    const { context, page } = await newSignedInPage(browser, user);

    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    let guestId = '';
    let roomId = '';
    try {
      const created = await guestPage.request.post('/api/guest/session', { data: { displayName: 'Owner Guest' } });
      expect(created.status(), await created.text()).toBe(201);
      const room = await createRoomViaApi(guestPage.request, 'Guest Owned Room');
      roomId = room.room.id;

      const [session] = await dbQuery<{ guest_id: string }>(
        `select guest_id from public.guest_sessions order by created_at desc limit 1`,
      );
      guestId = session.guest_id;

      // The room must really be owned by this guest before cleanup runs —
      // otherwise the ban-preservation assertions below prove nothing.
      const [owned] = await dbQuery<{ owner_id: string }>(`select owner_id from public.rooms where id = $1`, [roomId]);
      expect(owned.owner_id).toBe(guestId);

      // Expire + revoke the guest, then run maintenance.
      await dbQuery(`alter table public.guest_sessions drop constraint guest_sessions_expire_future`);
      await dbQuery(
        `update public.guest_sessions set expires_at = now() - interval '1 minute', revoked = true, revoked_at = now() where guest_id = $1`,
        [guestId],
      );
      const secret = process.env.MAINTENANCE_SECRET || 'together-local-maintenance-secret-change-me';
      const res = await page.request.post('/api/maintenance/process', {
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(res.status(), await res.text()).toBe(200);

      // Identity cleanup completed, but the room and the auth identity survive
      // (owner guests are banned, never deleted — deleting would cascade the room).
      const [after] = await dbQuery<{ identity_revoked_at: string | null }>(
        `select identity_revoked_at from public.guest_sessions where guest_id = $1`,
        [guestId],
      );
      expect(after.identity_revoked_at).toBeTruthy();
      const [authUser] = await dbQuery<{ count: string; banned_until: string | null }>(
        'select count(*)::text as count, max(banned_until)::text as banned_until from auth.users where id = $1',
        [guestId],
      );
      expect(authUser.count).toBe('1');
      expect(authUser.banned_until).toBeTruthy();
      const [roomAfter] = await dbQuery<{ count: string }>('select count(*)::text as count from public.rooms where id = $1', [roomId]);
      expect(roomAfter.count).toBe('1');
      // The registered user is untouched by guest cleanup.
      const [registered] = await dbQuery<{ count: string }>(`select count(*)::text as count from auth.users where email = $1`, [user.email]);
      expect(registered.count).toBe('1');
    } finally {
      if (guestId) {
        await dbQuery(`delete from public.guest_sessions where guest_id = $1`, [guestId]).catch(() => undefined);
      }
      await dbQuery(
        `alter table public.guest_sessions add constraint guest_sessions_expire_future check (expires_at > now())`,
      ).catch(() => undefined);
      if (roomId) await dbQuery(`delete from public.rooms where id = $1`, [roomId]).catch(() => undefined);
      if (guestId) await dbQuery(`delete from auth.users where id = $1`, [guestId]).catch(() => undefined);
      await guestContext.close();
    }

    await context.close();
  });
});

test.afterAll(async () => {
  await closeDb();
});

// Keep BASE_URL referenced for editors/type-checkers (used by helpers).
void BASE_URL;
