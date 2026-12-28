import { test, expect } from '@playwright/test';
import {
  actionLink,
  apiLogin,
  apiSignup,
  closeDb,
  dbQuery,
  gotoHydrated,
  makeUser,
  newSignedInPage,
  outbox,
  signOutViaSidebar,
  submitSignupForm,
  uiLogin,
} from './helpers';

test.describe('Landing page', () => {
  test('shows the brand, hero and every section; CTAs point to the right places', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/TOGETHER/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Everything,');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('in one place.');
    await expect(page.getByText('Private rooms for every device')).toBeVisible();

    // Primary CTAs for a guest.
    const heroCreate = page.locator('main a', { hasText: 'Create a room' }).first();
    await expect(heroCreate).toHaveAttribute('href', '/rooms/create');
    await expect(page.locator('main a', { hasText: 'Join a room' }).first()).toHaveAttribute('href', '/join');

    // Sections: how it works, features, security, closing CTA, footer.
    await expect(page.getByRole('heading', { name: /Three steps from scattered/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /feel safe/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Locked down by design/ })).toBeVisible();
    await expect(page.locator('footer')).toBeVisible();
    await expect(page.locator('footer').getByRole('link', { name: 'Sign in' })).toBeVisible();

    // Navigation links work.
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Features' }).click();
    await expect(page).toHaveURL(/#features$/);
    await expect(page.locator('#features')).toBeInViewport();

    // Guest-first: "Create a room" and "Join a room" go through the guest
    // identity flow (/guest?next=…) instead of forcing registration.
    await heroCreate.click();
    await expect(page).toHaveURL(/\/guest\?next=%2Frooms%2Fcreate$/);
    await expect(page.getByRole('button', { name: 'Continue as guest' })).toBeVisible();
    await page.goto('/');
    await page.locator('main a', { hasText: 'Join a room' }).first().click();
    await expect(page).toHaveURL(/\/guest\?next=%2Fjoin$/);
  });

  test('unknown URLs render the branded 404 page', async ({ page }) => {
    const response = await page.goto('/this-page-does-not-exist');
    expect(response?.status()).toBe(404);
    await expect(page.getByText('Error 404')).toBeVisible();
    await expect(page.getByRole('heading', { name: /doesn’t exist/ })).toBeVisible();
    await page.getByRole('link', { name: 'Back to home' }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});

test.describe('Route protection', () => {
  test('protected pages redirect to login with a safe next param; APIs answer 401 JSON', async ({ page, request }) => {
    // Account pages redirect to login; room pages/join offer the guest flow first.
    const pages: Array<[string, RegExp, 'login' | 'guest']> = [
      ['/dashboard', /\/login\?next=%2Fdashboard$/, 'login'],
      ['/rooms', /\/guest\?next=%2Frooms$/, 'guest'],
      ['/rooms/2f5242ba-3d7c-4eb5-b956-cc1cd909f73a', /\/guest\?next=%2Frooms%2F/, 'guest'],
      ['/settings', /\/login\?next=%2Fsettings$/, 'login'],
      ['/join?invite=abc', /\/guest\?next=%2Fjoin/, 'guest'],
    ];
    for (const [path, pattern, kind] of pages) {
      await page.goto(path);
      await expect(page, `guest visiting ${path}`).toHaveURL(pattern);
      if (kind === 'login') {
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
      } else {
        await expect(page.getByRole('button', { name: 'Continue as guest' })).toBeVisible();
      }
    }

    // Password reset is a special case: no session means the recovery link is gone.
    await page.goto('/reset-password');
    await expect(page).toHaveURL(/\/forgot-password\?notice=link-expired$/);
    await expect(page.getByText(/password reset link has expired/i)).toBeVisible();

    // API routes never redirect HTML — they return a JSON 401 envelope.
    const candidates: Array<[string, string]> = [
      ['GET', '/api/dashboard'],
      ['GET', '/api/profile'],
      ['GET', '/api/rooms'],
      ['POST', '/api/rooms'],
      ['POST', '/api/rooms/preview'],
      ['POST', '/api/rooms/join'],
      ['GET', '/api/rooms/2f5242ba-3d7c-4eb5-b956-cc1cd909f73a'],
      ['DELETE', '/api/rooms/2f5242ba-3d7c-4eb5-b956-cc1cd909f73a'],
      ['POST', '/api/rooms/2f5242ba-3d7c-4eb5-b956-cc1cd909f73a/invitations'],
      ['POST', '/api/account/signout-all'],
      ['POST', '/api/account/delete'],
    ];
    for (const [method, url] of candidates) {
      const response = await request.fetch(url, { method, data: method === 'GET' ? undefined : {}, maxRedirects: 0 });
      expect(response.status(), `${method} ${url}`).toBe(401);
      const body = await response.json();
      expect(body.error?.code, `${method} ${url}`).toBe('UNAUTHENTICATED');
    }
  });
});

test.describe('Sign up, email verification and sessions', () => {
  test('signup → verify via email link → dashboard → persistent session → sign out', async ({ page, browser }) => {
    const user = makeUser('signup', 'Amara Okafor');

    await submitSignupForm(page, user);

    // No session is issued until the email is verified.
    const [row] = await dbQuery<{ email_confirmed_at: string | null; id: string }>('select id, email_confirmed_at from auth.users where email = $1', [user.email]);
    expect(row).toBeTruthy();
    expect(row.email_confirmed_at).toBeNull();
    const cookiesBefore = await page.context().cookies();
    // (A PKCE code-verifier cookie may exist; what must NOT exist is a session.)
    expect(cookiesBefore.some((cookie) => cookie.name.startsWith('sb-') && cookie.name.endsWith('-auth-token'))).toBe(false);

    // A profile was created by the signup trigger with the display name.
    const [profile] = await dbQuery<{ display_name: string }>('select display_name from public.profiles where id = $1', [row.id]);
    expect(profile.display_name).toBe('Amara Okafor');

    // Signing in before verifying is refused with a helpful message.
    const blocked = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const blockedPage = await blocked.newPage();
    await uiLogin(blockedPage, user.email, user.password);
    await expect(blockedPage.getByText(/isn’t verified yet/i)).toBeVisible();
    await expect(blockedPage).toHaveURL(/\/login/);
    await blocked.close();

    // The email contains a single-use verification link with a token hash.
    const link = await actionLink(user.email, 'signup');
    expect(link).toContain('/auth/callback?');
    expect(link).toContain('token_hash=');
    expect(link).toContain('type=signup');

    await page.goto(link);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Amara');
    await expect(page.getByText('Verify your email address').first()).toHaveCount(0);

    // Session cookie is persisted and survives a reload + a new tab in the same context.
    const cookies = await page.context().cookies();
    const sessionCookie = cookies.find((cookie) => cookie.name.startsWith('sb-') && cookie.name.endsWith('auth-token'));
    expect(sessionCookie, 'session cookie').toBeTruthy();
    expect(sessionCookie?.value.length ?? 0).toBeGreaterThan(50);
    expect(sessionCookie?.sameSite).toBe('Lax');

    await page.reload();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Amara');

    // Email is now verified in the database.
    const [verified] = await dbQuery<{ email_confirmed_at: string | null }>('select email_confirmed_at from auth.users where email = $1', [user.email]);
    expect(verified.email_confirmed_at).not.toBeNull();

    // Guest-only pages bounce signed-in visitors to the dashboard.
    await page.goto('/login');
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/signup');
    await expect(page).toHaveURL(/\/dashboard$/);

    // The landing page now greets a signed-in visitor.
    await page.goto('/');
    await expect(page.locator('header').getByRole('link', { name: 'Open dashboard' })).toBeVisible();
    await expect(page.locator('header').getByRole('link', { name: 'Create a room' })).toHaveCount(0);

    // Sign out from the dashboard sidebar (returns to the landing page).
    await gotoHydrated(page, '/dashboard');
    await signOutViaSidebar(page);
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);

    // The single-use verification link can't be replayed once signed out:
    // the callback refuses it and the login page explains why.
    await page.goto(link);
    await expect(page).toHaveURL(/\/login\?error=link-invalid$/);
    await expect(page.getByText(/link is invalid or has expired/i)).toBeVisible();

    // A verification link visited while still signed in never signs the
    // visitor out — it simply lands them back on their dashboard.
    const replayUser = makeUser('replay', 'Ravi Shah');
    await submitSignupForm(page, replayUser);
    const replayLink = await actionLink(replayUser.email, 'signup');
    await page.goto(replayLink);
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto(replayLink);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Ravi');
  });

  test('duplicate signup is rejected with a pointer to sign in', async ({ page }) => {
    const user = makeUser('dupe');
    await submitSignupForm(page, user);

    const second = await page.context().browser()!.newContext({ baseURL: 'http://localhost:4321' });
    const secondPage = await second.newPage();
    await gotoHydrated(secondPage, '/signup');
    await secondPage.getByLabel('Display name', { exact: true }).fill('Someone Else');
    await secondPage.getByLabel('Email', { exact: true }).fill(user.email);
    await secondPage.getByLabel('Password', { exact: true }).fill('AnotherPass123');
    await secondPage.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(secondPage.getByText(/already an account with that email/i)).toBeVisible();
    await second.close();
  });

  test('the resend endpoint issues a fresh verification link and the newest link works', async ({ page }) => {
    const user = makeUser('resend');
    await submitSignupForm(page, user);
    const first = await actionLink(user.email, 'signup');

    // Request another verification email through the app's verify page (guest mode).
    const context = await page.context().browser()!.newContext({ baseURL: 'http://localhost:4321' });
    const fresh = await context.newPage();
    await gotoHydrated(fresh, '/verify-email');
    await fresh.getByLabel('Email', { exact: true }).fill(user.email);
    await fresh.getByRole('button', { name: 'Send verification link' }).click();
    await expect(fresh.getByText(/a new link is on its way/i)).toBeVisible();
    await context.close();

    const second = await actionLink(user.email, 'signup');
    expect(second).not.toBe(first);

    await page.goto(first);
    await expect(page).toHaveURL(/\/login\?error=link-invalid$/);

    await page.goto(second);
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

test.describe('Sign in and sign out', () => {
  test('wrong password is rejected, right password returns to the requested page, logout ends the session', async ({ page, browser }) => {
    const user = makeUser('login', 'Jonas Weber');
    await apiSignup(user);
    const link = await actionLink(user.email, 'signup');
    const verifier = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const verifierPage = await verifier.newPage();
    await verifierPage.goto(link);
    await expect(verifierPage).toHaveURL(/\/dashboard$/);
    await verifier.close();

    // Deep link to an account page → login → returns to the deep link.
    // (Room paths now offer the guest flow first; see Route protection above.)
    await gotoHydrated(page, '/dashboard');
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);

    await page.getByLabel('Email', { exact: true }).fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill('WrongPassword9');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText(/email and password don’t match/i)).toBeVisible();
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard$/);

    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Session is real: the API accepts it.
    const profile = await page.request.get('/api/profile');
    expect(profile.status()).toBe(200);
    expect((await profile.json()).data.displayName).toBe('Jonas Weber');

    // The previous login was recorded.
    const session = await apiLogin(user.email, user.password);
    expect(session.user.email).toBe(user.email);

    // Dashboard shows the personalised greeting.
    await gotoHydrated(page, '/dashboard');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Jonas');
    await expect(page.getByRole('heading', { name: /Start with your first room/i })).toBeVisible();
    await expect(page.getByRole('link', { name: 'I have an invitation' })).toBeVisible();

    await signOutViaSidebar(page);
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login\?next=%2Fsettings$/);

    // A wrong password on a fresh login page shows the error again (session really gone).
    await uiLogin(page, user.email, 'StillWrong1');
    await expect(page.getByText(/email and password don’t match/i)).toBeVisible();
  });

  test('forgot password → reset link → new password works and old password stops working', async ({ page, browser }) => {
    const user = makeUser('reset', 'Maya Chen');
    const { context: ownerContext, page: ownerPage } = await newSignedInPage(browser, user);
    await signOutViaSidebar(ownerPage);
    await ownerContext.close();

    await gotoHydrated(page, '/forgot-password');
    await page.getByLabel('Email', { exact: true }).fill(user.email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await expect(page.getByText(/If an account exists for/i)).toBeVisible();

    const link = await actionLink(user.email, 'recovery');
    expect(link).toContain('type=recovery');
    await gotoHydrated(page, link);
    await expect(page).toHaveURL(/\/reset-password$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Mismatched confirmation is caught client-side.
    await page.getByLabel('New password', { exact: true }).fill('BrandNew456');
    await page.getByLabel('Confirm new password', { exact: true }).fill('BrandNew457');
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByText(/passwords don’t match/i)).toBeVisible();

    await page.getByLabel('Confirm new password', { exact: true }).fill('BrandNew456');
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByRole('heading', { name: 'Password updated' })).toBeVisible();
    await page.getByRole('button', { name: 'Go to your dashboard' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    // Synchronize on the dashboard actually finishing its data load before
    // signing out: the URL assertion above can pass on SSR markup while the
    // /api/dashboard fetch is still in flight, and its 401 handler would
    // race the sign-out form navigation (landing on /login instead of /).
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)|Still up/ })).toBeVisible();

    await signOutViaSidebar(page);

    // Old password no longer works.
    await uiLogin(page, user.email, user.password);
    await expect(page.getByText(/email and password don’t match/i)).toBeVisible();
    await expect(page).toHaveURL(/\/login/);

    // New password works.
    await page.getByLabel('Password', { exact: true }).fill('BrandNew456');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // The reset link was single-use.
    const replay = await browser.newContext({ baseURL: 'http://localhost:4321' });
    const replayPage = await replay.newPage();
    await replayPage.goto(link);
    await expect(replayPage).toHaveURL(/\/forgot-password\?notice=link-expired$/);
    await expect(replayPage.getByText(/password reset link has expired/i)).toBeVisible();
    await replay.close();
  });

  test('password reset for an unknown email gives nothing away and sends no email', async ({ page }) => {
    const email = `nobody.${Date.now()}@example.com`;
    await gotoHydrated(page, '/forgot-password');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    expect(await outbox(email, 'recovery', false)).toHaveLength(0);
  });
});

test.afterAll(async () => {
  await closeDb();
});
