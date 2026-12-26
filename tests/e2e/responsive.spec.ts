import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import {
  BASE_URL,
  SCREENSHOT_DIR,
  closeDb,
  createInvitationViaApi,
  createRoomViaApi,
  gotoHydrated,
  makeUser,
  newSignedInPage,
  waitForHydration,
} from './helpers';

/**
 * Responsive coverage: every key page must fit its viewport (no horizontal
 * scrolling), navigation must work at phone width, and screenshots of each
 * layout are kept as artefacts.
 */

interface Viewport {
  name: 'mobile' | 'tablet' | 'desktop';
  width: number;
  height: number;
  options: BrowserContextOptions;
}

const VIEWPORTS: Viewport[] = [
  { name: 'mobile', width: 390, height: 844, options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } },
  { name: 'tablet', width: 820, height: 1180, options: { viewport: { width: 820, height: 1180 }, hasTouch: true, deviceScaleFactor: 2 } },
  { name: 'desktop', width: 1440, height: 900, options: { viewport: { width: 1440, height: 900 } } },
];

const SHOTS = path.join(SCREENSHOT_DIR, 'responsive');
fs.mkdirSync(SHOTS, { recursive: true });

/** Waits for fonts, hydration and entrance animations to settle. */
async function settle(page: Page): Promise<void> {
  await waitForHydration(page);
  await page.evaluate(async () => {
    try {
      await document.fonts.ready;
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
    const animations = document.getAnimations ? document.getAnimations() : [];
    await Promise.race([
      Promise.all(animations.map((animation) => animation.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  });
}

async function expectFitsViewport(page: Page, label: string, width: number): Promise<void> {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    return {
      docScroll: doc.scrollWidth,
      docClient: doc.clientWidth,
      bodyScroll: body.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(metrics.docScroll, `${label}: document scrolls horizontally (${metrics.docScroll} > ${metrics.docClient})`).toBeLessThanOrEqual(metrics.docClient + 1);
  expect(metrics.bodyScroll, `${label}: body scrolls horizontally (${metrics.bodyScroll} > ${metrics.innerWidth})`).toBeLessThanOrEqual(metrics.innerWidth + 1);
  if (width <= 430) expect(metrics.docClient, `${label}: viewport meta missing`).toBeLessThanOrEqual(width);
}

async function open(context: Browser, viewport: Viewport, url: string): Promise<{ context: BrowserContextLike; page: Page }> {
  const ctx = await context.newContext({ baseURL: BASE_URL, ...viewport.options });
  const page = await ctx.newPage();
  await page.goto(url);
  await settle(page);
  return { context: ctx, page };
}

type BrowserContextLike = Awaited<ReturnType<Browser['newContext']>>;

async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' });
}

test.describe('Responsive layouts', () => {
  for (const viewport of VIEWPORTS) {
    test(`${viewport.name} (${viewport.width}×${viewport.height}): landing, auth pages and every app page fit without horizontal scrolling`, async ({ browser }) => {
      test.setTimeout(150_000);

      // ---------------- Guest pages ----------------
      {
        const { context, page } = await open(browser, viewport, '/');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expectFitsViewport(page, `${viewport.name} landing`, viewport.width);
        await shoot(page, `${viewport.name}-landing`);

        await page.goto('/login');
        await settle(page);
        await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
        await expectFitsViewport(page, `${viewport.name} login`, viewport.width);
        await shoot(page, `${viewport.name}-login`);

        await page.goto('/signup');
        await settle(page);
        await expect(page.getByLabel('Display name', { exact: true })).toBeVisible();
        await expectFitsViewport(page, `${viewport.name} signup`, viewport.width);
        await shoot(page, `${viewport.name}-signup`);

        await page.goto('/forgot-password');
        await settle(page);
        await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
        await expectFitsViewport(page, `${viewport.name} forgot-password`, viewport.width);

        await context.close();
      }

      // ---------------- Signed-in pages ----------------
      const user = makeUser(`resp-${viewport.name}`, 'Amara Okafor');
      const { context, page } = await newSignedInPage(browser, user, { contextOptions: viewport.options });

      // Dashboard — empty state.
      await expect(page.getByRole('heading', { name: /Start with your first room/i })).toBeVisible();
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} dashboard (empty)`, viewport.width);
      await shoot(page, `${viewport.name}-dashboard-empty`);

      // A room owned by this account, plus a second account that joins it so
      // the room page shows multiple members, activity and invitations.
      const created = await createRoomViaApi(
        page.request,
        'Design team',
        'Where the work happens — plans, decisions and the people making them.',
      );
      const member = makeUser(`resp-member-${viewport.name}`, 'Theo Laurent');
      const memberSession = await newSignedInPage(browser, member);
      const joined = await memberSession.page.request.post('/api/rooms/join', { data: { code: created.room.code } });
      expect(joined.status()).toBe(200);
      await memberSession.context.close();

      await gotoHydrated(page, '/dashboard');
      await expect(page.getByRole('heading', { name: 'Rooms you own' })).toBeVisible();
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} dashboard`, viewport.width);
      await shoot(page, `${viewport.name}-dashboard`);

      await gotoHydrated(page, '/rooms');
      await expect(page.getByRole('heading', { level: 1 })).toContainText('My rooms');
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} my rooms`, viewport.width);
      await shoot(page, `${viewport.name}-rooms`);

      // The create-room dialog must fit a phone screen too.
      await page.getByRole('button', { name: 'New room' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Create a room' });
      await expect(dialog).toBeVisible();
      await settle(page);
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox, 'create dialog box').not.toBeNull();
      expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
      expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      await shoot(page, `${viewport.name}-create-dialog`);
      await dialog.getByRole('button', { name: 'Cancel' }).click();

      await gotoHydrated(page, '/join');
      await expect(page.getByLabel('Room code or invitation link')).toBeVisible();
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} join`, viewport.width);
      await shoot(page, `${viewport.name}-join`);

      await gotoHydrated(page, `/rooms/${created.room.id}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Design team');
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} room detail`, viewport.width);
      await shoot(page, `${viewport.name}-room-detail`);

      // The QR & share dialog fits the viewport as well.
      await page.getByRole('button', { name: 'Show QR code' }).click();
      const share = page.getByRole('dialog', { name: 'Room link' });
      await expect(share).toBeVisible();
      await settle(page);
      const shareBox = await share.boundingBox();
      expect(shareBox).not.toBeNull();
      expect(shareBox!.x + shareBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      await shoot(page, `${viewport.name}-share-dialog`);
      await share.getByRole('button', { name: 'Done' }).click();

      // A second, limited invitation link appears in the links list and keeps
      // the layout intact at this width.
      await createInvitationViaApi(page.request, created.room.id, { label: 'Weekend crew', maxUses: 5, expiresInHours: 168 });
      await page.reload();
      await settle(page);
      await expect(page.getByText('Weekend crew').first()).toBeVisible();
      await expectFitsViewport(page, `${viewport.name} room detail (invitation links)`, viewport.width);
      await shoot(page, `${viewport.name}-room-detail-links`);

      await gotoHydrated(page, '/settings');
      await expect(page.getByRole('heading', { level: 1 })).toContainText('Settings');
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} settings`, viewport.width);
      await shoot(page, `${viewport.name}-settings`);

      await context.close();
    });
  }

  test('phone navigation: landing menu and the app drawer open, navigate and close', async ({ browser }) => {
    const phone = VIEWPORTS[0];

    // Landing mobile menu.
    {
      const { context, page } = await open(browser, phone, '/');
      // Desktop navigation is hidden at phone width; the menu button is the way in.
      await expect(page.getByRole('navigation', { name: 'Primary' })).toBeHidden();
      const menuButton = page.getByRole('button', { name: 'Open menu' }).first();
      await expect(menuButton).toBeVisible();
      await menuButton.click();
      const menu = page.getByRole('dialog', { name: 'Menu' });
      await expect(menu).toBeVisible();
      await expect(menu.getByRole('link', { name: 'How it works' })).toBeVisible();
      await expect(menu.getByRole('link', { name: 'Security' })).toBeVisible();
      await expect(menu.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await shoot(page, 'mobile-landing-menu');
      // Closing with Escape restores the page.
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      // Reopen and navigate to sign up.
      await menuButton.click();
      await page.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name: 'Create a room' }).click();
      // Guest-first: room creation goes through the guest identity flow.
      await expect(page).toHaveURL(/\/guest\?next=%2Frooms%2Fcreate$/);
      await expect(page.getByRole('button', { name: 'Continue as guest' })).toBeVisible();
      await context.close();
    }

    // Signed-in app drawer.
    {
      const user = makeUser('resp-nav', 'Amara Okafor');
      const { context, page } = await newSignedInPage(browser, user, { contextOptions: phone.options });
      // The fixed desktop sidebar must be hidden on a phone.
      await expect(page.locator('aside')).toBeHidden();
      const menuButton = page.getByRole('button', { name: 'Open menu' });
      await expect(menuButton).toBeVisible();

      await menuButton.click();
      const menu = page.getByRole('dialog', { name: 'Menu' });
      await expect(menu).toBeVisible();
      const appNav = menu.getByRole('navigation', { name: 'App' });
      await expect(appNav.getByRole('link', { name: /Dashboard/ })).toBeVisible();
      await expect(appNav.getByRole('link', { name: /Join a room/ })).toBeVisible();
      await shoot(page, 'mobile-app-menu');

      await appNav.getByRole('link', { name: /My rooms/ }).click();
      await expect(page).toHaveURL(/\/rooms$/);
      await expect(menu).toHaveCount(0);
      await settle(page);
      await expect(page.getByRole('heading', { level: 1 })).toContainText('My rooms');

      // The header's New room button opens the create dialog on a phone.
      await page.locator('header.sticky').getByRole('button', { name: 'New room' }).click();
      const dialog = page.getByRole('dialog', { name: 'Create a room' });
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('Room name').fill('From my phone');
      await dialog.getByRole('button', { name: 'Create room' }).click();
      await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('From my phone');

      // Open the drawer again and use Escape to close it.
      await page.getByRole('button', { name: 'Open menu' }).click();
      await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Menu' })).toHaveCount(0);
      await context.close();
    }
  });

  test('dark theme renders the landing page and the app in dark colours at desktop and phone widths', async ({ browser }) => {
    test.setTimeout(90_000);
    for (const viewport of [VIEWPORTS[2], VIEWPORTS[0]]) {
      // Guest landing with an explicit dark preference.
      const guest = await browser.newContext({ baseURL: BASE_URL, ...viewport.options, colorScheme: 'dark' });
      const guestPage = await guest.newPage();
      await guestPage.goto('/');
      await settle(guestPage);
      await expect(guestPage.locator('html')).toHaveClass(/\bdark\b/);
      const guestBg = await guestPage.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const guestChannels = guestBg.match(/\d+/g)?.map(Number) ?? [];
      expect(Math.max(...guestChannels.slice(0, 3))).toBeLessThan(80);
      await expectFitsViewport(guestPage, `${viewport.name} dark landing`, viewport.width);
      await shoot(guestPage, `${viewport.name}-landing-dark`);
      await guest.close();

      // Signed-in app with the dark theme saved on the profile.
      const user = makeUser(`resp-dark-${viewport.name}`, 'Amara Okafor');
      const { context, page } = await newSignedInPage(browser, user, { contextOptions: viewport.options });
      const res = await page.request.patch('/api/profile', { data: { theme: 'dark' } });
      expect(res.status()).toBe(200);
      const created = await createRoomViaApi(page.request, 'Night shift', 'For the people who work after dark.');
      await gotoHydrated(page, '/dashboard');
      await settle(page);
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      await expectFitsViewport(page, `${viewport.name} dark dashboard`, viewport.width);
      await shoot(page, `${viewport.name}-dashboard-dark`);

      await gotoHydrated(page, `/rooms/${created.room.id}`);
      await settle(page);
      await expectFitsViewport(page, `${viewport.name} dark room detail`, viewport.width);
      await shoot(page, `${viewport.name}-room-detail-dark`);

      await page.reload();
      await settle(page);
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      await context.close();
    }
  });
});

test.afterAll(async () => {
  await closeDb();
});
