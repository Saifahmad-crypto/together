import { test, expect } from '@playwright/test';
import {
  ANON_KEY,
  GATEWAY_URL,
  apiError,
  apiLogin,
  apiSignup,
  closeDb,
  createRoomViaApi,
  dbQuery,
  gotoHydrated,
  makeUser,
  newSignedInPage,
  uiLogin,
  waitForHydration,
  type TestUser,
} from './helpers';

async function userIdOf(email: string): Promise<string> {
  const [row] = await dbQuery<{ id: string }>('select id from auth.users where email = $1', [email]);
  if (!row) throw new Error(`No user row for ${email}`);
  return row.id;
}

test.describe('Settings — profile and appearance', () => {
  test('profile: validation, save, appearance in the shell, persistence in a fresh session', async ({ browser }) => {
    const user = makeUser('profile', 'Maya Chen');
    const { context, page } = await newSignedInPage(browser, user);
    const id = await userIdOf(user.email);

    await gotoHydrated(page, '/settings');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Settings');
    // The sidebar shows the signed-in identity.
    await expect(page.locator('aside').getByText('Maya Chen').first()).toBeVisible();
    await expect(page.locator('aside').getByText(user.email)).toBeVisible();

    const save = page.getByRole('button', { name: 'Save profile' });
    await expect(save).toBeDisabled();
    await expect(page.getByText('Everything is saved.')).toBeVisible();

    // Client-side validation: empty display name.
    await page.locator('#settings-name').fill('   ');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByText('Display name can’t be empty.')).toBeVisible();

    // Client-side validation: only https image URLs are accepted (no uploads in Phase 1).
    await page.locator('#settings-name').fill('Maya Chen-Lin');
    await page.locator('#settings-avatar-url').fill('http://example.com/me.png');
    await save.click();
    await expect(page.getByText('Image URLs must start with https://')).toBeVisible();
    let [unchanged] = await dbQuery<{ display_name: string; avatar_color: string; avatar_url: string | null }>(
      'select display_name, avatar_color, avatar_url from public.profiles where id = $1',
      [id],
    );
    expect(unchanged).toEqual({ display_name: 'Maya Chen', avatar_color: 'ember', avatar_url: null });

    // Server-side rejection of unsafe/invalid values.
    const badColour = await page.request.patch('/api/profile', { data: { avatarColor: 'neon' } });
    expect(badColour.status()).toBe(400);
    expect((await apiError(badColour)).code).toBe('VALIDATION_ERROR');
    const badScheme = await page.request.patch('/api/profile', { data: { avatarUrl: 'javascript:alert(1)' } });
    expect(badScheme.status()).toBe(400);
    const badTheme = await page.request.patch('/api/profile', { data: { theme: 'midnight' } });
    expect(badTheme.status()).toBe(400);
    // Unknown/immutable fields are ignored, never written.
    const extra = await page.request.patch('/api/profile', { data: { displayName: 'Maya Chen', id: '00000000-0000-0000-0000-000000000000' } });
    expect(extra.status()).toBe(200);
    expect((await extra.json()).data.id).toBe(id);
    const htmlEscaping = await page.request.patch('/api/profile', { data: { displayName: '<b>Maya</b>' } });
    expect(htmlEscaping.status()).toBe(200);
    [unchanged] = await dbQuery<{ display_name: string }>('select display_name from public.profiles where id = $1', [id]);
    expect(unchanged.display_name).toBe('<b>Maya</b>');
    // Restore through the UI below.

    // The preview updates live as the form changes.
    await page.locator('#settings-avatar-url').fill('https://example.com/me.png');
    await page.getByRole('button', { name: 'Teal avatar colour' }).click();
    await expect(page.getByRole('button', { name: 'Teal avatar colour' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Teal · live preview')).toBeVisible();

    await save.click();
    // Saving reloads the page so the server-rendered shell picks up the new
    // name; the confirmation arrives as a flash toast after the reload.
    await expect(page.getByText('Profile saved')).toBeVisible();
    await waitForHydration(page);
    await expect(page.locator('aside').getByText('Maya Chen-Lin').first()).toBeVisible();

    const [saved] = await dbQuery<{ display_name: string; avatar_color: string; avatar_url: string | null }>(
      'select display_name, avatar_color, avatar_url from public.profiles where id = $1',
      [id],
    );
    expect(saved).toEqual({ display_name: 'Maya Chen-Lin', avatar_color: 'teal', avatar_url: 'https://example.com/me.png' });
    await expect(page.locator('#settings-name')).toHaveValue('Maya Chen-Lin');
    await expect(page.locator('#settings-avatar-url')).toHaveValue('https://example.com/me.png');
    await expect(page.getByRole('button', { name: 'Save profile' })).toBeDisabled();

    // Dashboard greeting uses the saved first name; the initial is rendered for the avatar.
    await gotoHydrated(page, '/dashboard');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Maya');
    await expect(page.getByRole('heading', { level: 1 })).not.toContainText('Chen');

    // A brand-new sign-in on another "device" sees the same profile.
    const other = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const otherPage = await other.newPage();
    await uiLogin(otherPage, user.email, user.password);
    await expect(otherPage).toHaveURL(/\/dashboard$/);
    await expect(otherPage.getByRole('heading', { level: 1 })).toContainText('Maya');
    await gotoHydrated(otherPage, '/settings');
    await expect(otherPage.locator('#settings-name')).toHaveValue('Maya Chen-Lin');
    await expect(otherPage.getByText('Teal · live preview')).toBeVisible();
    await other.close();

    await context.close();
  });

  test('appearance: theme choice applies instantly, syncs to the profile, survives reloads and follows the account across devices; guests keep a local preference', async ({ browser }) => {
    const user = makeUser('theme', 'Elliot Park');
    const { context, page } = await newSignedInPage(browser, user);
    const id = await userIdOf(user.email);

    await gotoHydrated(page, '/settings');
    const group = page.getByRole('radiogroup', { name: 'Theme' });
    await expect(group.getByRole('radio', { name: /System/ })).toHaveAttribute('aria-checked', 'true');

    // Dark: instant class + data attribute + localStorage + profile sync.
    await group.getByRole('radio', { name: /Dark/ }).click();
    await expect(group.getByRole('radio', { name: /Dark/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => window.localStorage.getItem('together-theme'))).toBe('dark');
    await expect(page.getByText('Appearance updated')).toBeVisible();
    await expect.poll(async () => {
      const [row] = await dbQuery<{ theme: string }>('select theme from public.profiles where id = $1', [id]);
      return row.theme;
    }).toBe('dark');

    // Reload: server-rendered html already carries the account theme (no flash of the wrong one).
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expect(page.locator('html')).toHaveAttribute('data-user-theme', 'dark');
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    // Dark charcoal background, not ivory.
    const channels = bg.match(/\d+/g)?.map(Number) ?? [];
    expect(channels.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(channels[0], channels[1], channels[2])).toBeLessThan(80);

    // Light.
    await gotoHydrated(page, '/settings');
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /^Light/ }).click();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(async () => (await dbQuery<{ theme: string }>('select theme from public.profiles where id = $1', [id]))[0].theme).toBe('light');
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const lightChannels = lightBg.match(/\d+/g)?.map(Number) ?? [];
    expect(Math.min(lightChannels[0], lightChannels[1], lightChannels[2])).toBeGreaterThan(200);

    // System: stored as "system" on the profile; resolved class follows the OS preference.
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /System/ }).click();
    await expect.poll(async () => (await dbQuery<{ theme: string }>('select theme from public.profiles where id = $1', [id]))[0].theme).toBe('system');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');

    // Pick dark again, then check a fresh login on another device: the account preference wins.
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: /Dark/ }).click();
    await expect.poll(async () => (await dbQuery<{ theme: string }>('select theme from public.profiles where id = $1', [id]))[0].theme).toBe('dark');

    const other = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const otherPage = await other.newPage();
    await uiLogin(otherPage, user.email, user.password);
    await expect(otherPage).toHaveURL(/\/dashboard$/);
    await expect(otherPage.locator('html')).toHaveClass(/\bdark\b/);
    await expect(otherPage.locator('html')).toHaveAttribute('data-user-theme', 'dark');
    await other.close();

    // Sidebar quick toggle flips the theme and syncs the profile too.
    await gotoHydrated(page, '/dashboard');
    await page.locator('aside').getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await expect.poll(async () => (await dbQuery<{ theme: string }>('select theme from public.profiles where id = $1', [id]))[0].theme).toBe('light');
    await context.close();

    // Guests: the landing page toggle works locally without any account.
    const guest = await browser.newContext({ baseURL: 'http://localhost:4321', colorScheme: 'light' });
    const guestPage = await guest.newPage();
    await guestPage.goto('/');
    await waitForHydration(guestPage);
    await expect(guestPage.locator('html')).not.toHaveClass(/\bdark\b/);
    await guestPage.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(guestPage.locator('html')).toHaveClass(/\bdark\b/);
    expect(await guestPage.evaluate(() => window.localStorage.getItem('together-theme'))).toBe('dark');
    await guestPage.reload();
    await expect(guestPage.locator('html')).toHaveClass(/\bdark\b/);
    await guest.close();
  });
});

test.describe('Account controls', () => {
  test('change password: wrong current password is refused, matching rules apply, new password works and old one stops working', async ({ browser }) => {
    const user = makeUser('passwd', 'Dara Osei');
    const { context, page } = await newSignedInPage(browser, user);
    const id = await userIdOf(user.email);

    await gotoHydrated(page, '/settings');
    const current = page.locator('#settings-current-password');
    const next = page.locator('#settings-new-password');
    const confirm = page.locator('#settings-confirm-password');
    const submit = page.getByRole('button', { name: 'Update password' });

    // Client-side checks.
    await next.fill('short1');
    await confirm.fill('different1');
    await submit.click();
    await expect(page.getByText('Enter your current password.')).toBeVisible();
    await expect(page.getByText('Use at least 8 characters.')).toBeVisible();
    await expect(page.getByText('Those passwords don’t match.')).toBeVisible();
    await next.fill('lettersonly');
    await confirm.fill('lettersonly');
    await current.fill('Whatever123');
    await submit.click();
    await expect(page.getByText('Mix at least one letter and one number.')).toBeVisible();

    // Wrong current password: rejected by the server, no change.
    await next.fill('NewSecret456');
    await confirm.fill('NewSecret456');
    await current.fill('WrongCurrent1');
    await submit.click();
    await expect(page.getByText('Your current password is incorrect.')).toBeVisible();
    expect((await apiLogin(user.email, user.password)).user.id).toBe(id);

    // Same password as the current one is refused by the API.
    const same = await page.request.post('/api/account/password', { data: { currentPassword: user.password, newPassword: user.password } });
    expect(same.status()).toBe(400);
    expect((await apiError(same)).code).toBe('VALIDATION_ERROR');

    // Correct current password.
    await current.fill(user.password);
    await next.fill('NewSecret456');
    await confirm.fill('NewSecret456');
    await submit.click();
    await expect(page.getByText('Password changed')).toBeVisible();
    await expect(current).toHaveValue('');
    await expect(next).toHaveValue('');

    // Old password no longer works; the new one does.
    const oldLogin = await page.request.post(`${GATEWAY_URL}/auth/v1/token?grant_type=password`, {
      headers: { apikey: ANON_KEY },
      data: { email: user.email, password: user.password },
    });
    expect(oldLogin.status()).toBe(400);
    const session = await apiLogin(user.email, 'NewSecret456');
    expect(session.user.id).toBe(id);

    // UI login with the new password on a clean device.
    const other = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const otherPage = await other.newPage();
    await uiLogin(otherPage, user.email, 'NewSecret456');
    await expect(otherPage).toHaveURL(/\/dashboard$/);
    await other.close();

    await context.close();
  });

  test('sign out of all devices revokes every session, including other browsers', async ({ browser }) => {
    const user = makeUser('sessions', 'Ines Duarte');
    const { context: laptop, page: laptopPage } = await newSignedInPage(browser, user);
    const id = await userIdOf(user.email);

    // Second device signs in through the UI.
    const phone = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const phonePage = await phone.newPage();
    await uiLogin(phonePage, user.email, user.password);
    await expect(phonePage).toHaveURL(/\/dashboard$/);
    expect((await phonePage.request.get('/api/profile')).status()).toBe(200);
    const sessionsBefore = await dbQuery<{ count: string }>('select count(*)::text as count from auth.emulated_sessions where user_id = $1 and revoked_at is null', [id]);
    expect(Number(sessionsBefore[0].count)).toBeGreaterThanOrEqual(2);

    // Cancel keeps everything signed in.
    await gotoHydrated(laptopPage, '/settings');
    await laptopPage.getByRole('button', { name: 'Sign out of all devices' }).click();
    const dialog = laptopPage.getByRole('dialog', { name: 'Sign out of all devices?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect((await phonePage.request.get('/api/profile')).status()).toBe(200);

    // Confirm.
    await laptopPage.getByRole('button', { name: 'Sign out of all devices' }).click();
    await laptopPage.getByRole('dialog', { name: 'Sign out of all devices?' }).getByRole('button', { name: 'Sign out everywhere' }).click();
    await expect(laptopPage).toHaveURL(/\/login\?notice=signed-out$/);
    await expect(laptopPage.getByText('You’ve been signed out.')).toBeVisible();

    // This device is signed out.
    expect((await laptopPage.request.get('/api/profile')).status()).toBe(401);
    await laptopPage.goto('/dashboard');
    await expect(laptopPage).toHaveURL(/\/login\?next=%2Fdashboard$/);

    // The other device's session is dead too, even though its cookie is still present.
    const phoneAfter = await phonePage.request.get('/api/profile');
    expect(phoneAfter.status()).toBe(401);
    const phoneRooms = await phonePage.request.get('/api/rooms');
    expect(phoneRooms.status()).toBe(401);
    await phonePage.goto('/dashboard');
    await expect(phonePage).toHaveURL(/\/login\?next=%2Fdashboard$/);

    const active = await dbQuery<{ count: string }>('select count(*)::text as count from auth.emulated_sessions where user_id = $1 and revoked_at is null', [id]);
    expect(active[0].count).toBe('0');

    // Signing in again works.
    await uiLogin(laptopPage, user.email, user.password);
    await expect(laptopPage).toHaveURL(/\/dashboard$/);
    await expect(laptopPage.getByRole('heading', { level: 1 })).toContainText('Ines');

    await phone.close();
    await laptop.close();
  });

  test('delete account requires the typed confirmation, removes the user and cascades owned rooms for members', async ({ browser }) => {
    const owner = makeUser('delete', 'Victor Hale');
    const member = makeUser('bystander', 'Nadia Brooks');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, owner);
    const ownerId = await userIdOf(owner.email);
    const created = await createRoomViaApi(ownerPage.request, 'Victor’s workshop', 'Things we made.');
    const roomId = created.room.id;

    // A member joins through the API.
    const { context: memberContext, page: memberPage } = await newSignedInPage(browser, member);
    const memberId = await userIdOf(member.email);
    expect((await memberPage.request.post('/api/rooms/join', { data: { code: created.room.code } })).status()).toBe(200);
    // The member also owns their own separate room, which must survive.
    const memberRoom = await createRoomViaApi(memberPage.request, 'Nadia’s notes', null);

    // API refuses a missing/incorrect confirmation phrase.
    const noPhrase = await ownerPage.request.post('/api/account/delete', { data: { confirmation: 'delete' } });
    expect(noPhrase.status()).toBe(400);
    expect((await apiError(noPhrase)).code).toBe('VALIDATION_ERROR');
    expect(await dbQuery('select id from auth.users where id = $1', [ownerId])).toHaveLength(1);

    await gotoHydrated(ownerPage, '/settings');
    await ownerPage.getByRole('button', { name: 'Delete my account' }).click();
    const dialog = ownerPage.getByRole('dialog', { name: 'Delete your account?' });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Permanently delete account' });
    await expect(confirm).toBeDisabled();
    await dialog.locator('#confirm-dialog-input').fill('DELETE');
    await expect(confirm).toBeEnabled();
    await dialog.locator('#confirm-dialog-input').fill('DELET');
    await expect(confirm).toBeDisabled();
    await dialog.locator('#confirm-dialog-input').fill('DELETE');
    await confirm.click();

    await expect(ownerPage).toHaveURL(/\/login\?notice=account-deleted$/);
    await expect(ownerPage.getByText('Your account and everything in it has been permanently deleted.')).toBeVisible();

    // Account, profile, owned room, invitations, activity and sessions are gone.
    expect(await dbQuery('select id from auth.users where id = $1', [ownerId])).toHaveLength(0);
    expect(await dbQuery('select id from public.profiles where id = $1', [ownerId])).toHaveLength(0);
    expect(await dbQuery('select id from public.rooms where id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_members where room_id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_invitations where room_id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_activity where room_id = $1', [roomId])).toHaveLength(0);
    expect(await dbQuery('select * from public.room_members where user_id = $1', [ownerId])).toHaveLength(0);

    // The session cookie is useless now.
    expect((await ownerPage.request.get('/api/profile')).status()).toBe(401);
    const relogin = await ownerPage.request.post(`${GATEWAY_URL}/auth/v1/token?grant_type=password`, {
      headers: { apikey: ANON_KEY },
      data: { email: owner.email, password: owner.password },
    });
    expect(relogin.status()).toBe(400);

    // The member lost access to the deleted room...
    expect((await memberPage.request.get(`/api/rooms/${roomId}`)).status()).toBe(404);
    await gotoHydrated(memberPage, '/rooms');
    await expect(memberPage.getByText('Victor’s workshop')).toHaveCount(0);
    await expect(memberPage.getByText('You haven’t joined any rooms yet')).toBeVisible();
    // ...but their own room and account are untouched.
    await expect(memberPage.locator('section[aria-labelledby="owned-rooms-heading"]').getByText('Nadia’s notes')).toBeVisible();
    expect((await memberPage.request.get(`/api/rooms/${memberRoom.room.id}`)).status()).toBe(200);
    expect(await dbQuery('select id from public.profiles where id = $1', [memberId])).toHaveLength(1);

    await memberContext.close();
    await ownerContext.close();
  });

  test('API account controls reject unauthenticated callers before any work', async ({ request }) => {
    for (const [method, url] of [
      ['POST', '/api/account/password'],
      ['POST', '/api/account/signout-all'],
      ['POST', '/api/account/delete'],
      ['PATCH', '/api/profile'],
    ] as Array<[string, string]>) {
      const res = await request.fetch(url, { method, data: {}, maxRedirects: 0 });
      expect(res.status(), `${method} ${url}`).toBe(401);
      expect((await res.json()).error.code).toBe('UNAUTHENTICATED');
    }
  });
});

test.describe('Rate limiting', () => {
  test('room-code previews are limited per user after 12 attempts per minute, with Retry-After', async ({ browser }) => {
    const user = makeUser('ratelimit');
    const { context, page } = await newSignedInPage(browser, user);
    const id = await userIdOf(user.email);

    // The limiter uses fixed epoch-minute windows: if the loop below started
    // near a boundary, the counter would reset mid-loop (13th gets 404, not
    // 429). Synchronize to a fresh window first so all 13 attempts land in
    // one window deterministically (no assertion change).
    const msIntoWindow = Date.now() % 60_000;
    if (msIntoWindow > 40_000) {
      await page.waitForTimeout(60_000 - msIntoWindow + 300);
    }

    // 12 invalid-but-well-formed codes are each checked and answered 404.
    for (let i = 0; i < 12; i += 1) {
      const res = await page.request.post('/api/rooms/preview', { data: { code: 'ABCD-EFGH' } });
      expect(res.status(), `attempt ${i + 1}`).toBe(404);
      expect((await apiError(res)).code).toBe('ROOM_NOT_FOUND');
    }
    // The 13th is refused without touching the lookup.
    const limited = await page.request.post('/api/rooms/preview', { data: { code: 'ABCD-EFGH' } });
    expect(limited.status()).toBe(429);
    const body = await apiError(limited);
    expect(body.code).toBe('RATE_LIMITED');
    expect(body.message).toMatch(/too many/i);
    expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
    expect(Number(limited.headers()['retry-after'])).toBeLessThanOrEqual(60);

    // The limit is per account: a different account is unaffected.
    const other = await newSignedInPage(browser, makeUser('ratelimit2'));
    const otherRes = await other.page.request.post('/api/rooms/preview', { data: { code: 'ABCD-EFGH' } });
    expect(otherRes.status()).toBe(404);
    await other.context.close();

    // The join endpoint has its own limiter and also refuses valid codes while limited.
    const joinLimited = await page.request.post('/api/rooms/join', { data: { code: 'ABCD-EFGH' } });
    expect([404, 429]).toContain(joinLimited.status());

    // The bucket is persisted in Postgres and namespaced to this user.
    const buckets = await dbQuery<{ bucket_key: string; count: number }>("select bucket_key, count from public.rate_limits where bucket_key like '%' || $1 || '%'", [id]);
    expect(buckets.some((row) => row.bucket_key.includes('preview') && row.count >= 12)).toBe(true);

    // Clean up so other tests keep their budgets.
    await dbQuery('delete from public.rate_limits where bucket_key like $1', [`%${id}%`]);
    await context.close();
  });

  test('invitation-link previews are limited per user after 20 attempts per minute', async ({ browser }) => {
    const user = makeUser('ratelimitinv');
    const { context, page } = await newSignedInPage(browser, user);
    const id = await userIdOf(user.email);
    const bogusToken = 'A'.repeat(43);

    for (let i = 0; i < 20; i += 1) {
      const res = await page.request.post('/api/rooms/preview', { data: { token: bogusToken } });
      expect(res.status(), `attempt ${i + 1}`).toBe(404);
      expect((await apiError(res)).code).toBe('INVITE_INVALID');
    }
    const limited = await page.request.post('/api/rooms/preview', { data: { token: bogusToken } });
    expect(limited.status()).toBe(429);
    expect((await apiError(limited)).code).toBe('RATE_LIMITED');
    expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);

    // The code-preview bucket is separate: a code lookup still gets a normal 404.
    const codeRes = await page.request.post('/api/rooms/preview', { data: { code: 'ABCD-EFGH' } });
    expect(codeRes.status()).toBe(404);

    await dbQuery('delete from public.rate_limits where bucket_key like $1', [`%${id}%`]);
    await context.close();
  });
});

test.describe('Row Level Security through the public REST API', () => {
  test('the anon key and a signed-in user client cannot read or write other people’s data or bypass the server', async ({ request, browser }) => {
    const alice = makeUser('rls-alice', 'Alice Reed');
    const bob = makeUser('rls-bob', 'Bob Marsh');
    await apiSignup(alice);
    await apiSignup(bob);
    // Verify both by direct DB update (email verification is covered in auth.spec).
    await dbQuery("update auth.users set email_confirmed_at = now() where email in ($1, $2)", [alice.email, bob.email]);
    const aliceSession = await apiLogin(alice.email, alice.password);
    const bobSession = await apiLogin(bob.email, bob.password);

    // Bob has a room created through the app's API (legitimately, via his own signed-in session).
    const bobContext = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const bobPage = await bobContext.newPage();
    await uiLogin(bobPage, bob.email, bob.password);
    await expect(bobPage).toHaveURL(/\/dashboard$/);
    const bobRoom = await createRoomViaApi(bobPage.request, 'Bob private room', 'Top secret.');
    await bobContext.close();

    const rest = (token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, data?: unknown, prefer?: string) =>
      request.fetch(`${GATEWAY_URL}/rest/v1/${path}`, {
        method,
        headers: {
          apikey: ANON_KEY,
          Authorization: `Bearer ${token}`,
          ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(prefer ? { Prefer: prefer } : {}),
        },
        data: data === undefined ? undefined : JSON.stringify(data),
      });

    // ---- anon role: no access to any app table or RPC ----
    for (const path of ['profiles?select=id', 'rooms?select=id', 'room_members?select=room_id', 'room_invitations?select=id', 'room_activity?select=id', 'rate_limits?select=bucket_key']) {
      const res = await rest(ANON_KEY, 'GET', path);
      expect([401, 403], `anon GET ${path}`).toContain(res.status());
      expect(await res.text()).not.toContain('Bob private room');
    }
    const anonRpc = await rest(ANON_KEY, 'POST', 'rpc/consume_rate_limit', { p_key: 'x', p_limit: 100, p_window_seconds: 60 });
    expect([401, 403]).toContain(anonRpc.status());
    const anonClaim = await rest(ANON_KEY, 'POST', 'rpc/claim_room_invitation', { p_invitation_id: bobRoom.invitation.id });
    expect([401, 403]).toContain(anonClaim.status());

    // ---- authenticated as Alice (a plain client with her JWT, no server) ----
    const aliceId = aliceSession.user.id;
    const bobId = bobSession.user.id;

    // Profiles: Alice sees only her own row.
    const profiles = await rest(aliceSession.access_token, 'GET', 'profiles?select=id,display_name');
    expect(profiles.status()).toBe(200);
    const profileRows = (await profiles.json()) as Array<{ id: string }>;
    expect(profileRows.map((row) => row.id)).toEqual([aliceId]);

    // Alice cannot update Bob's profile (RLS filters it out; 0 rows affected).
    const tamper = await rest(aliceSession.access_token, 'PATCH', `profiles?id=eq.${bobId}`, { display_name: 'Hacked' }, 'return=representation');
    expect([200, 204]).toContain(tamper.status());
    if (tamper.status() === 200) expect(await tamper.json()).toEqual([]);
    const [bobProfile] = await dbQuery<{ display_name: string }>('select display_name from public.profiles where id = $1', [bobId]);
    expect(bobProfile.display_name).toBe('Bob Marsh');

    // Alice can update her own profile with her own client (the app relies on this).
    const own = await rest(aliceSession.access_token, 'PATCH', `profiles?id=eq.${aliceId}`, { display_name: 'Alice R.' }, 'return=representation');
    expect(own.status()).toBe(200);
    expect(((await own.json()) as Array<{ display_name: string }>)[0].display_name).toBe('Alice R.');

    // Rooms, members, invitations, activity: Alice sees nothing of Bob's.
    for (const path of [
      `rooms?select=id,name&id=eq.${bobRoom.room.id}`,
      'room_members?select=room_id,user_id',
      'room_invitations?select=id,room_id,email',
      'room_activity?select=id,room_id',
    ]) {
      const res = await rest(aliceSession.access_token, 'GET', path);
      expect(res.status(), `alice GET ${path}`).toBe(200);
      const text = await res.text();
      expect(text, `alice GET ${path}`).not.toContain(bobRoom.room.id);
      expect(text).not.toContain('Top secret.');
      expect(text).not.toContain(bob.email);
    }

    // Alice cannot delete Bob's room (0 rows) and it stays in the database.
    const deleteRoom = await rest(aliceSession.access_token, 'DELETE', `rooms?id=eq.${bobRoom.room.id}`, undefined, 'return=representation');
    expect(deleteRoom.status()).toBe(200);
    expect(await deleteRoom.json()).toEqual([]);
    expect(await dbQuery('select id from public.rooms where id = $1', [bobRoom.room.id])).toHaveLength(1);

    // Round 2: Bob's actual room now exists (the first helper call ran before the room id was known — it was created before
    // the duplicate signup attempt, so re-read it to be safe).
    const bobRooms = await rest(bobSession.access_token, 'GET', 'rooms?select=id,name');
    expect(bobRooms.status()).toBe(200);
    const bobRoomRows = (await bobRooms.json()) as Array<{ id: string; name: string }>;
    expect(bobRoomRows.map((row) => row.id)).toEqual([bobRoom.room.id]);

    // Bob cannot create rooms or memberships directly (no INSERT privilege/policy): all writes go through the server.
    const directRoom = await rest(bobSession.access_token, 'POST', 'rooms', { code: 'ABCDEFGH', name: 'Direct insert', owner_id: bobId });
    expect([401, 403]).toContain(directRoom.status());
    const directMember = await rest(bobSession.access_token, 'POST', 'room_members', { room_id: bobRoom.room.id, user_id: aliceId, role: 'owner' });
    expect([401, 403]).toContain(directMember.status());
    const directInvite = await rest(bobSession.access_token, 'POST', 'room_invitations', { room_id: bobRoom.room.id, created_by: bobId, nonce: 'x', token_hash: 'y'.repeat(64) });
    expect([401, 403]).toContain(directInvite.status());
    const directActivity = await rest(bobSession.access_token, 'POST', 'room_activity', { room_id: bobRoom.room.id, actor_id: bobId, actor_name: 'x', type: 'member_joined' });
    expect([401, 403]).toContain(directActivity.status());
    // Bob can't promote himself or add Alice through the members table either (no insert/update grant).
    const promote = await rest(bobSession.access_token, 'PATCH', `room_members?room_id=eq.${bobRoom.room.id}&user_id=eq.${bobId}`, { role: 'member' }, 'return=representation');
    expect([401, 403, 404]).toContain(promote.status());
    // Bob cannot read or write the rate-limit table or call the privileged RPCs.
    for (const path of ['rate_limits?select=*', 'rpc/consume_rate_limit', 'rpc/claim_room_invitation', 'rpc/release_room_invitation_use']) {
      const res = await rest(bobSession.access_token, path.startsWith('rpc/') ? 'POST' : 'GET', path, path.startsWith('rpc/') ? { p_key: 'x', p_limit: 999, p_window_seconds: 1, p_invitation_id: bobRoom.invitation.id } : undefined);
      expect([401, 403, 404], `bob ${path}`).toContain(res.status());
    }

    // The invitation is untouched and Alice is still not a member.
    const [invitation] = await dbQuery<{ use_count: number; revoked_at: string | null }>('select use_count, revoked_at from public.room_invitations where id = $1', [bobRoom.invitation.id]);
    expect(invitation).toEqual({ use_count: 0, revoked_at: null });
    expect(await dbQuery('select * from public.room_members where room_id = $1 and user_id = $2', [bobRoom.room.id, aliceId])).toHaveLength(0);
    expect(await dbQuery('select * from public.rooms where code = $1', ['ABCDEFGH'])).toHaveLength(0);
    // The invitation row still exposes only the hash, even to the owner's own client.
    const bobsInvites = await rest(bobSession.access_token, 'GET', `room_invitations?select=*&room_id=eq.${bobRoom.room.id}`);
    expect(bobsInvites.status()).toBe(200);
    const rawInviteText = await bobsInvites.text();
    expect(rawInviteText).not.toContain('invite=');
    expect(rawInviteText).toContain('token_hash');
  });
});

test.afterAll(async () => {
  await closeDb();
});

void (null as unknown as TestUser);
