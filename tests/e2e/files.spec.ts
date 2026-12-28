import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  request as playwrightRequest,
  test,
  expect,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  BASE_URL,
  apiError,
  closeDb,
  createRoomViaApi,
  dbQuery,
  gotoHydrated,
  makeUser,
  newSignedInPage,
  resetLocalTestData,
  resetStorageEmulator,
  type TestUser,
} from './helpers';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MB = 1024 * 1024;

// 1x1 transparent PNG.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

// Supabase Storage emulator base origin. The app talks to storage through
// the gateway proxy (/storage/v1/* -> emulator, see scripts/dev-stack/
// proxy.mjs); these test-only diagnostics talk to the emulator directly on
// its own port, which is how its /object/info and /__admin routes are shaped.
const STORAGE_ORIGIN = `http://127.0.0.1:${Number(process.env.STORAGE_EMULATOR_PORT || 19002)}`;
// Browser-facing storage origin (gateway proxy). TUS upload URLs point here,
// so network interruption injection must intercept this origin, not the
// emulator's direct port above.
const GATEWAY_ORIGIN = (process.env.PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321').replace(/\/+$/, '');
const BUCKET = process.env.R2_BUCKET || 'together-files';
const MAINTENANCE_SECRET = process.env.MAINTENANCE_SECRET || 'together-local-maintenance-secret-change-me';

/** True when the object exists in the storage emulator (checked via its info endpoint). */
async function objectExists(key: string): Promise<boolean> {
  try {
    const res = await fetch(`${STORAGE_ORIGIN}/object/info/${BUCKET}/${key}`, {
      method: 'GET',
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

interface EmulatorUpload {
  uploadId: string;
  key: string;
}

/** In-progress multipart uploads known to the storage emulator (its diagnostic endpoint). */
async function emulatorUploads(): Promise<EmulatorUpload[]> {
  const res = await fetch(`${STORAGE_ORIGIN}/__admin/uploads`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { uploads: EmulatorUpload[] }).uploads;
}

async function readData<T>(res: APIResponse, expected: number | number[]): Promise<T> {
  const text = await res.text();
  const allowed = Array.isArray(expected) ? expected : [expected];
  expect(allowed, text).toContain(res.status());
  return (JSON.parse(text) as { data: T }).data;
}

const sha256 = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');

async function openRoom(page: Page, roomId: string): Promise<void> {
  await gotoHydrated(page, `/rooms/${roomId}`);
  const section = page.locator('[data-testid="shared-files"]');
  await expect(section).toBeVisible();
  await expect(section.locator('[data-testid="storage-usage"]')).toBeVisible();
}

function sectionOf(page: Page) {
  return page.locator('[data-testid="shared-files"]');
}

/** The visible row/card for a file in whichever view (list or grid) is active. */
function fileEntry(page: Page, name: string) {
  return sectionOf(page).locator(`[data-testid="file-row"][data-file-name="${name}"], [data-testid="file-card"][data-file-name="${name}"]`);
}

async function listedNames(page: Page): Promise<string[]> {
  return sectionOf(page)
    .locator('[data-testid="file-row"], [data-testid="file-card"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-file-name') ?? ''));
}

interface InitResult {
  sessionId: string;
  fileId: string;
  name: string;
  originalName: string;
  mimeType: string;
  category: string;
  sizeBytes: number;
  mode: 'single' | 'multipart';
  uploadUrl: string | null;
  uploadHeaders: Record<string, string>;
  partSizeBytes: number | null;
  partCount: number | null;
  partUrls: { partNumber: number; url: string }[];
}

interface ApiFile {
  id: string;
  name: string;
  originalName: string;
  mimeType: string;
  category: string;
  sizeBytes: number;
  uploaderName: string;
  canDelete: boolean;
  expiresAt: string | null;
}

/** Full upload through the public API (init → signed PUT(s) → complete).
 *  For single files: PUT to the signed upload URL returned by the server.
 *  For multipart/TUS: the test intercepts PUT requests to the storage emulator
 *  and simulates part uploads via TUS PATCH with upload-offset header. Parts are
 *  reported as complete via the /part-complete endpoint.
 */
async function apiUpload(
  request: APIRequestContext,
  roomId: string,
  fileName: string,
  body: Buffer,
  mimeType = 'application/octet-stream',
): Promise<ApiFile> {
  const init = await readData<InitResult>(
    await request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName, sizeBytes: body.length } }),
    201,
  );
  if (init.mode === 'single') {
    // Single file: PUT to the signed upload URL returned by the server.
    // Use fetch with explicit PUT method to avoid TypeError.
    const put = await request.fetch(init.uploadUrl as string, {
      method: 'PUT',
      headers: { 'content-type': init.mimeType },
      data: body,
    });
    expect(put.status(), await put.text()).toBe(200);
  } else {
    // Multipart/TUS: HEAD for the server offset, then PATCH each chunk with
    // upload-offset + x-signature, reporting each part as its boundary lands.
    const partSize = init.partSizeBytes as number;
    const tusUrl = init.uploadUrl as string;
    const tusHeaders = { ...(init.uploadHeaders ?? {}), 'tus-resumable': '1.0.0.0' };
    const head = await request.fetch(tusUrl, { method: 'HEAD', headers: tusHeaders });
    expect(head.status(), await head.text()).toBe(200);
    let offset = Number(head.headers()['upload-offset'] ?? 0);
    while (offset < body.length) {
      const partNumber = Math.floor(offset / partSize) + 1;
      const end = Math.min(body.length, partNumber * partSize);
      const patched = await request.fetch(tusUrl, {
        method: 'PATCH',
        headers: { ...tusHeaders, 'upload-offset': String(offset) },
        data: body.subarray(offset, end),
      });
      expect(patched.status(), await patched.text()).toBe(204);
      offset = Number(patched.headers()['upload-offset'] ?? end);
      const report = await request.post(`/api/upload-sessions/${init.sessionId}/part-complete`, {
        data: { partNumber },
      });
      expect(report.status(), await report.text()).toBe(200);
    }
  }
  const file = await readData<ApiFile>(await request.post(`/api/upload-sessions/${init.sessionId}/complete`), 200);
  expect(file.sizeBytes, `${fileName} (${mimeType})`).toBe(body.length);
  return file;
}

interface DownloadTicket {
  status: number;
  location: string;
}

/** Asks the app for a download ticket (no redirect following). */
async function downloadTicket(request: APIRequestContext, fileId: string): Promise<DownloadTicket> {
  const res = await request.get(`/api/files/${fileId}/download`, { maxRedirects: 0 });
  return { status: res.status(), location: res.headers()['location'] ?? '' };
}

/** Downloads a file the way a browser does after the 302: straight from the signed URL. */
async function downloadBytes(request: APIRequestContext, fileId: string): Promise<{ body: Buffer; headers: Record<string, string>; ticket: string }> {
  const ticket = await downloadTicket(request, fileId);
  expect(ticket.status, ticket.location).toBe(302);
  const res = await request.get(ticket.location);
  expect(res.status()).toBe(200);
  return { body: await res.body(), headers: res.headers(), ticket: ticket.location };
}

async function joinRoom(browser: Browser, user: TestUser, room: { id: string; code: string }): Promise<{ context: BrowserContext; page: Page }> {
  const session = await newSignedInPage(browser, user);
  const join = await session.page.request.post('/api/rooms/join', { data: { code: room.code } });
  expect(join.status(), await join.text()).toBe(200);
  return session;
}

/** Minimal ZIP reader (stored + deflate) so tests can inspect the server-built archive. */
function readZip(buffer: Buffer): Record<string, Buffer> {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP end-of-central-directory record not found');
  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files: Record<string, Buffer> = {};
  for (let n = 0; n < entries; n += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP central directory entry');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    files[name] = method === 0 ? Buffer.from(data) : inflateRawSync(data);
  }
  return files;
}

function bigPatternBuffer(size: number): Buffer {
  const buffer = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += 1) buffer[i] = (i * 31 + (i >> 8)) & 0xff;
  return buffer;
}

test.afterAll(async () => {
  await closeDb();
});

// ===========================================================================
// 1. File manager UI: multi-upload, duplicate names, search/sort/filter/views,
//    safe previews, download retry, history
// ===========================================================================

test('Shared Files manager: multi-file upload, duplicate names, search, sort, filter, views, safe previews, download retry, history', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = makeUser('fileowner', 'Olive Owner');
  const { context, page } = await newSignedInPage(browser, owner);
  const created = await createRoomViaApi(page.request, 'File manager room', null);
  const roomId = created.room.id;
  await openRoom(page, roomId);

  const section = sectionOf(page);
  await expect(section.getByRole('heading', { name: 'Shared Files' })).toBeVisible();
  await expect(section.getByText('No files shared yet')).toBeVisible();
  await expect(section.locator('[data-testid="dropzone"]')).toContainText('Drag files here');
  await expect(section.locator('[data-testid="storage-usage"]')).toContainText('used in this room');

  // ---- Multiple files in one picker action ---------------------------------
  const notes = Buffer.from('Hello from TOGETHER!\n<b>not bold</b> & <script>window.__xss=1</script>\n', 'utf8');
  const html = Buffer.from('<html><body><h1>Hi</h1><script>window.__xss=1;window.top.__xss=1;</script></body></html>', 'utf8');
  await section.locator('[data-testid="file-input"]').setInputFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: notes },
    { name: 'photo.png', mimeType: 'image/png', buffer: PNG_1X1 },
    { name: 'page.html', mimeType: 'text/html', buffer: html },
  ]);

  for (const name of ['notes.txt', 'photo.png', 'page.html']) {
    await expect(fileEntry(page, name), `${name} should appear after upload`).toBeVisible({ timeout: 25_000 });
  }
  // Completed queue rows remove themselves shortly after success.
  await expect(section.locator('[data-testid="upload-item"]')).toHaveCount(0, { timeout: 20_000 });
  expect(await listedNames(page)).toHaveLength(3);
  // Server-derived categories drive the type chips and filters.
  await expect(fileEntry(page, 'notes.txt')).toHaveAttribute('data-category', 'text');
  await expect(fileEntry(page, 'photo.png')).toHaveAttribute('data-category', 'image');
  await expect(fileEntry(page, 'page.html')).toHaveAttribute('data-category', 'other');

  // Usage meter reflects the new files.
  const usageText = await section.locator('[data-testid="storage-usage"]').innerText();
  expect(usageText).toContain('used in this room');
  expect(usageText).toMatch(/Your account: .* used across\s+all rooms\./);

  // ---- Duplicate filename handling ----------------------------------------
  await section.locator('[data-testid="file-input"]').setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: notes }]);
  await expect(fileEntry(page, 'notes (1).txt')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText('Uploaded with a new name').first()).toBeVisible();
  await expect(section.locator('[data-testid="upload-item"]')).toHaveCount(0, { timeout: 20_000 });
  expect((await listedNames(page)).sort()).toEqual(['notes (1).txt', 'notes.txt', 'page.html', 'photo.png']);

  // ---- Search ---------------------------------------------------------------
  const search = section.getByLabel('Search files');
  await search.fill('photo');
  await expect.poll(() => listedNames(page)).toEqual(['photo.png']);
  await section.getByRole('button', { name: 'Clear search' }).click();
  await expect.poll(async () => (await listedNames(page)).length).toBe(4);

  // ---- Type filter ----------------------------------------------------------
  const typeFilter = section.getByLabel('Filter by file type');
  await typeFilter.selectOption('text');
  await expect.poll(async () => (await listedNames(page)).sort()).toEqual(['notes (1).txt', 'notes.txt']);
  const categoryValues = await section.locator('[data-testid="file-row"]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-category')));
  expect(categoryValues).toEqual(['text', 'text']);
  await typeFilter.selectOption('image');
  await expect.poll(() => listedNames(page)).toEqual(['photo.png']);
  await typeFilter.selectOption('other');
  await expect.poll(() => listedNames(page)).toEqual(['page.html']);

  // Empty filtered state with a way back.
  await search.fill('does-not-exist');
  await expect(section.getByText('No files match these filters')).toBeVisible();
  await section.getByRole('button', { name: 'Clear filters' }).click();
  await expect.poll(async () => (await listedNames(page)).length).toBe(4);
  expect(await search.inputValue()).toBe('');
  expect(await typeFilter.inputValue()).toBe('all');

  // ---- Sorting --------------------------------------------------------------
  const sort = section.getByLabel('Sort files');
  await sort.selectOption('name:asc');
  await expect.poll(() => listedNames(page)).toEqual(['notes (1).txt', 'notes.txt', 'page.html', 'photo.png']);
  await sort.selectOption('name:desc');
  await expect.poll(() => listedNames(page)).toEqual(['photo.png', 'page.html', 'notes.txt', 'notes (1).txt']);
  await sort.selectOption('size:asc');
  await expect.poll(async () => (await listedNames(page))[0]).toBe('photo.png');
  await sort.selectOption('date:desc');
  await expect.poll(async () => (await listedNames(page))[0]).toBe('notes (1).txt');

  // ---- Grid / list views -----------------------------------------------------
  await section.getByRole('button', { name: 'Grid view' }).click();
  await expect(section.locator('[data-testid="file-grid"]')).toBeVisible();
  await expect(section.locator('[data-testid="file-card"]')).toHaveCount(4);
  await expect(section.locator('[data-testid="file-row"]')).toHaveCount(0);
  await section.getByRole('button', { name: 'List view' }).click();
  await expect(section.locator('[data-testid="file-list"]')).toBeVisible();
  await expect(section.locator('[data-testid="file-row"]')).toHaveCount(4);

  // ---- Plain-text preview: rendered as text only, never as markup ----------
  await section.getByRole('button', { name: 'notes.txt', exact: true }).click();
  const textDialog = page.getByRole('dialog', { name: 'notes.txt' });
  await expect(textDialog).toBeVisible();
  await expect(textDialog.locator('pre')).toContainText('Hello from TOGETHER!');
  await expect(textDialog.locator('pre')).toContainText('<b>not bold</b> & <script>window.__xss=1</script>');
  expect(await textDialog.locator('pre b').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
  await textDialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(textDialog).toBeHidden();

  // ---- Image preview from a short-lived signed URL --------------------------
  await section.getByRole('button', { name: 'Preview photo.png' }).click();
  const imageDialog = page.getByRole('dialog', { name: 'photo.png' });
  await expect(imageDialog).toBeVisible();
  const img = imageDialog.getByRole('img', { name: 'Preview of photo.png' });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1);
  const imgSrc = await img.getAttribute('src');
  // Supabase signed URLs contain a token parameter; check for it or AWS sigv4 format.
  expect(imgSrc).toMatch(/[?&]token=|X-Amz-Signature=/);
  const expiresMatch = imgSrc.match(/[?&]expiresIn=(\d+)/) || imgSrc.match(/X-Amz-Expires=(\d+)/);
  const expires = expiresMatch ? Number(expiresMatch[1]) : 0;
  expect(expires).toBeLessThanOrEqual(300);
  await imageDialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(imageDialog).toBeHidden();

  // ---- HTML is never rendered inline -----------------------------------------
  await section.getByRole('button', { name: 'Preview page.html' }).click();
  const htmlDialog = page.getByRole('dialog', { name: 'page.html' });
  await expect(htmlDialog).toBeVisible();
  await expect(htmlDialog.getByText('No inline preview for this file type')).toBeVisible();
  await expect(htmlDialog.locator('iframe, img, script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
  await htmlDialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(htmlDialog).toBeHidden();

  // ...and it is downloaded as an unexecutable attachment.
  const list = await readData<{ files: ApiFile[] }>(await page.request.get(`/api/rooms/${roomId}/files`), 200);
  const htmlFile = list.files.find((f) => f.name === 'page.html') as ApiFile;
  expect(htmlFile.category).toBe('other');
  const htmlDownload = await downloadBytes(page.request, htmlFile.id);
  expect(htmlDownload.body.equals(html)).toBe(true);
  expect(htmlDownload.headers['content-disposition']).toContain('attachment');
  expect(htmlDownload.headers['content-type']).toContain('application/octet-stream');
  expect(htmlDownload.headers['content-disposition']).toContain('page.html');

  // ---- Download progress + retry ---------------------------------------------
  let failOnce = true;
  await page.route('**/api/files/*/download', async (route) => {
    if (failOnce) {
      failOnce = false;
      await route.abort('failed');
      return;
    }
    await route.continue();
  });
  // Trigger through the preview dialog's download button (uses the in-page downloader).
  await section.getByRole('button', { name: 'notes.txt', exact: true }).click();
  const retryDialog = page.getByRole('dialog', { name: 'notes.txt' });
  await expect(retryDialog.locator('pre')).toContainText('Hello from TOGETHER!');
  await retryDialog.getByRole('button', { name: 'Download' }).click();
  const downloadStatus = section.locator('[data-testid="download-status"]');
  await expect(downloadStatus).toContainText('Download failed');
  await retryDialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(retryDialog).toBeHidden();
  await expect(downloadStatus.getByRole('button', { name: 'Retry download' })).toBeVisible();
  await downloadStatus.getByRole('button', { name: 'Retry download' }).click();
  await expect(downloadStatus).toContainText('Saved “notes.txt”', { timeout: 15_000 });
  await page.unroute('**/api/files/*/download');

  // ---- History dialog ---------------------------------------------------------
  await section.getByRole('button', { name: 'History' }).click();
  const history = page.getByRole('dialog', { name: 'File history' });
  await expect(history).toBeVisible();
  const uploadsList = history.locator('[data-testid="history-uploads"]');
  await expect(uploadsList.locator('li')).toHaveCount(4);
  await expect(uploadsList).toContainText('notes (1).txt');
  await expect(uploadsList).toContainText('Olive Owner');
  await history.getByRole('tab', { name: /Downloads/ }).click();
  // Two downloads: the HTML attachment fetched via the API helper plus the notes.txt retry above.
  await expect(history.locator('[data-testid="history-downloads"] li')).toHaveCount(2);
  await expect(history.locator('[data-testid="history-downloads"]')).toContainText('page.html');
  await expect(history.locator('[data-testid="history-downloads"]')).toContainText('notes.txt');
  await history.getByRole('button', { name: 'Close dialog' }).click();

  // Uploader can delete their own files (delete control is offered).
  await expect(section.getByRole('button', { name: 'Delete notes.txt' })).toBeVisible();

  await context.close();
});

// ===========================================================================
// 2. Large multipart upload: network interruption + reload resume
// ===========================================================================

test('Large multipart upload is resumable after a network interruption and a full page reload', async ({ browser }) => {
  test.setTimeout(180_000);
  const owner = makeUser('bigfile', 'Milo Multipart');
  const { context, page } = await newSignedInPage(browser, owner);
  const created = await createRoomViaApi(page.request, 'Big files room', null);
  const roomId = created.room.id;
  await openRoom(page, roomId);
  const section = sectionOf(page);

  // 17 MiB with the default 8 MiB part size → 3 parts (8 + 8 + 1 MiB).
  const big = bigPatternBuffer(17 * MB);
  const bigSha = sha256(big);

  let blockPart2 = true;
  const partRequests: number[] = [];
  await page.route(`${GATEWAY_ORIGIN}/storage/v1/upload/resumable/**`, async (route) => {
    const req = route.request();
    if (req.method() !== 'PATCH') {
      await route.continue();
      return;
    }
    const partNumber = Number(new URL(req.url()).searchParams.get('partNumber') ?? '0');
    partRequests.push(partNumber);
    if (partNumber === 2 && blockPart2) {
      await route.abort('connectionfailed');
      return;
    }
    await route.continue();
  });

  await section.locator('[data-testid="file-input"]').setInputFiles({ name: 'big.bin', mimeType: 'application/octet-stream', buffer: big });

  const item = section.locator('[data-testid="upload-item"][data-file-name="big.bin"]');
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('data-mode', 'multipart');
  // Part 1 succeeds, part 2 keeps failing → the task surfaces an interruption with Resume.
  await expect(item).toHaveAttribute('data-status', 'error', { timeout: 40_000 });
  await expect(item).toContainText('Connection lost while uploading part 2 of 3');
  await expect(item).toContainText('1 of 3 parts are saved');
  await expect(item.getByRole('button', { name: 'Retry' })).toBeVisible();

  // Only part 1 reached the server; the upload session remembers it.
  expect(partRequests.filter((n) => n === 1)).toHaveLength(1);
  expect(partRequests.filter((n) => n === 2).length).toBeGreaterThanOrEqual(3);
  expect(partRequests.filter((n) => n === 3)).toHaveLength(0);
  const sessionRows = await dbQuery<{ id: string; parts: { partNumber: number; sizeBytes: number }[]; status: string }>(
    `select s.id, s.parts, s.status from public.upload_sessions s join public.files f on f.id = s.file_id where f.room_id = $1 and f.original_name = 'big.bin'`,
    [roomId],
  );
  expect(sessionRows).toHaveLength(1);
  expect(sessionRows[0].status).toBe('active');
  expect(sessionRows[0].parts.map((p) => p.partNumber)).toEqual([1]);
  expect(Number(sessionRows[0].parts[0].sizeBytes)).toBe(8 * MB);
  const fileBefore = await dbQuery<{ status: string; size_bytes: string }>(`select status, size_bytes from public.files where room_id = $1 and original_name = 'big.bin'`, [roomId]);
  expect(fileBefore[0].status).toBe('uploading');
  expect(Number(fileBefore[0].size_bytes)).toBe(17 * MB);
  // Not listed as a shared file yet.
  await expect(fileEntry(page, 'big.bin')).toHaveCount(0);

  // ---- Simulate closing the tab / reloading: the resumable session persists ---
  await openRoom(page, roomId);
  const active = section.locator('[data-testid="active-upload"][data-file-name="big.bin"]');
  await expect(active).toBeVisible();
  await expect(active).toContainText('1 of 3 parts saved');
  await expect(active).toContainText('17.0 MB');
  await expect(fileEntry(page, 'big.bin')).toHaveCount(0);

  // Network is back. Continue → re-select the same file → only parts 2 and 3 are sent.
  blockPart2 = false;
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    active.getByRole('button', { name: 'Continue' }).click(),
  ]);
  await chooser.setFiles({ name: 'big.bin', mimeType: 'application/octet-stream', buffer: big });

  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('data-mode', 'multipart');
  await expect(fileEntry(page, 'big.bin')).toBeVisible({ timeout: 60_000 });
  await expect(item).toHaveCount(0, { timeout: 20_000 }); // done → auto-removed from queue

  // Part 1 was never re-sent; parts 2 and 3 were each sent exactly once more.
  expect(partRequests.filter((n) => n === 1)).toHaveLength(1);
  expect(partRequests.filter((n) => n === 2)).toHaveLength(4); // initial + 2 retries, then one resumed attempt
  expect(partRequests.filter((n) => n === 3)).toHaveLength(1);

  const rows = await dbQuery<{ id: string; status: string; size_bytes: string; upload_mode: string; multipart_upload_id: string | null; etag: string | null }>(
    `select id, status, size_bytes, upload_mode, multipart_upload_id, etag from public.files where room_id = $1 and original_name = 'big.bin'`,
    [roomId],
  );
  expect(rows[0].status).toBe('ready');
  expect(rows[0].upload_mode).toBe('multipart');
  expect(Number(rows[0].size_bytes)).toBe(17 * MB);
  expect(rows[0].multipart_upload_id).toBeNull();
  expect(rows[0].etag).toBeTruthy();
  const sessionsAfter = await dbQuery<{ status: string; parts: { partNumber: number }[] }>(`select status, parts from public.upload_sessions where file_id = $1`, [rows[0].id]);
  expect(sessionsAfter[0].status).toBe('completed');
  expect(sessionsAfter[0].parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);

  // The reassembled object is byte-for-byte identical to the original file.
  const downloaded = await downloadBytes(page.request, rows[0].id);
  expect(downloaded.body.length).toBe(17 * MB);
  expect(sha256(downloaded.body)).toBe(bigSha);
  expect(downloaded.headers['content-disposition']).toContain('attachment');
  expect(downloaded.headers['content-disposition']).toContain('big.bin');

  // No dangling multipart upload remains in storage.
  const pendingUploads = await emulatorUploads();
  const keyRow = await dbQuery<{ storage_key: string }>(`select storage_key from public.files where id = $1`, [rows[0].id]);
  expect(pendingUploads.some((u) => u.key === keyRow[0].storage_key)).toBe(false);

  await page.unroute(`${GATEWAY_ORIGIN}/storage/v1/upload/resumable/**`);
  await context.close();
});

// ===========================================================================
// 3. Second device, uploader offline, ZIP, download history, authorization
// ===========================================================================

test('Second device downloads and ZIP work after the uploader goes offline; strangers are denied', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = makeUser('uploader', 'Alice Uploader');
  const ownerSession = await newSignedInPage(browser, owner);
  const created = await createRoomViaApi(ownerSession.page.request, 'Handoff room', null);
  const roomId = created.room.id;
  const room = { id: roomId, code: created.room.code };

  const alpha = Buffer.from('alpha content for the second device\n', 'utf8');
  const beta = Buffer.from('beta content — with unicode ✓\n', 'utf8');
  const alphaFile = await apiUpload(ownerSession.page.request, roomId, 'alpha.txt', alpha);
  const betaFile = await apiUpload(ownerSession.page.request, roomId, 'beta.txt', beta);
  const picFile = await apiUpload(ownerSession.page.request, roomId, 'pic.png', PNG_1X1);

  // Find the uploader's active session for later IDOR checks.
  const ownerSessionRow = await dbQuery<{ id: string }>(`select s.id from public.upload_sessions s join public.files f on f.id = s.file_id where f.id = $1`, [alphaFile.id]);

  // ---- Uploader goes offline (browser closed) ---------------------------------
  await ownerSession.context.close();

  // ---- Second device: Bob signs in on a fresh context and joins the room ------
  const bob = makeUser('reader', 'Bob Reader');
  const bobSession = await joinRoom(browser, bob, room);
  const bobPage = bobSession.page;
  await openRoom(bobPage, roomId);

  for (const name of ['alpha.txt', 'beta.txt', 'pic.png']) {
    await expect(fileEntry(bobPage, name)).toBeVisible();
  }
  // Bob is a regular member: no delete controls for files he didn't upload.
  await expect(sectionOf(bobPage).getByRole('button', { name: /^Delete / })).toHaveCount(0);

  // ---- Single-file download through a short-lived signed URL -----------------
  const ticket = await downloadTicket(bobPage.request, alphaFile.id);
  expect(ticket.status).toBe(302);
  const signed = new URL(ticket.location);
  // Supabase signed URLs use a token parameter; the emulator uses a custom token.
  // Check for either the Supabase token format or the AWS sigv4 format.
  expect(signed.searchParams.get('token') || signed.searchParams.get('X-Amz-Signature')).toBeTruthy();
  const expires = Number(signed.searchParams.get('expiresIn') || signed.searchParams.get('X-Amz-Expires') || '0');
  expect(expires).toBeGreaterThan(0);
  expect(expires).toBeLessThanOrEqual(300);
  expect(signed.searchParams.get('response-content-disposition')).toContain('attachment');
  expect(signed.searchParams.get('response-content-disposition')).toContain('alpha.txt');

  const objectRes = await bobPage.request.get(ticket.location);
  expect(objectRes.status()).toBe(200);
  expect((await objectRes.body()).equals(alpha)).toBe(true);
  expect(objectRes.headers()['content-disposition']).toContain('attachment');
  expect(objectRes.headers()['content-disposition']).toContain('alpha.txt');
  expect(objectRes.headers()['content-type']).toContain('text/plain');

  // Every download goes through a freshly signed, short-lived URL - the app never
  // hands out a permanent object URL.
  // The token can be a Supabase-style token or AWS sigv4; just check one exists.
  expect(signed.searchParams.get('token') || signed.searchParams.get('X-Amz-Signature')).toBeTruthy();
  const secondTicket = await downloadTicket(bobPage.request, alphaFile.id);
  // Check for token or X-Amz-Signature in the location
  expect(secondTicket.location).toMatch(/[?&]token=|X-Amz-Signature=/);
  // The app itself never exposes the raw bucket path.
  const rawViaApp = await bobPage.request.get(`/api/rooms/${roomId}/files?key=rooms/${roomId}/${alphaFile.id}`);
  expect(rawViaApp.ok()).toBe(true);
  expect(await rawViaApp.text()).not.toMatch(/[?&]token=|X-Amz-Signature/);

  // Member previews also use short-lived signed URLs.
  const preview = await readData<{ file: ApiFile; preview: { kind: string; url: string; expiresAt: string } | null }>(
    await bobPage.request.get(`/api/files/${alphaFile.id}/preview`),
    200,
  );
  expect(preview.preview?.kind).toBe('text');
  // Supabase signed URLs contain a token parameter; check for it or AWS sigv4 format.
  expect(preview.preview?.url).toMatch(/[?&]token=|X-Amz-Signature=/);
  const previewRes = await bobPage.request.get(preview.preview?.url as string);
  expect(previewRes.status()).toBe(200);
  expect((await previewRes.body()).equals(alpha)).toBe(true);
  const imagePreview = await readData<{ preview: { kind: string } | null }>(await bobPage.request.get(`/api/files/${picFile.id}/preview`), 200);
  expect(imagePreview.preview?.kind).toBe('image');

  // ---- Multi-file ZIP (API + in-page UI) --------------------------------------
  const zipRes = await bobPage.request.post(`/api/rooms/${roomId}/files/zip`, {
    data: { fileIds: [alphaFile.id, betaFile.id, picFile.id] },
  });
  expect(zipRes.status(), await zipRes.text()).toBe(200);
  expect(zipRes.headers()['content-type']).toContain('application/zip');
  expect(zipRes.headers()['content-disposition']).toContain('attachment');
  expect(zipRes.headers()['content-disposition']).toMatch(/\.zip/i);
  const zipBuffer = await zipRes.body();
  expect(zipBuffer.subarray(0, 2).toString('latin1')).toBe('PK');
  const entries = readZip(zipBuffer);
  expect(Object.keys(entries).sort()).toEqual(['alpha.txt', 'beta.txt', 'pic.png']);
  expect(entries['alpha.txt'].equals(alpha)).toBe(true);
  expect(entries['beta.txt'].equals(beta)).toBe(true);
  expect(entries['pic.png'].equals(PNG_1X1)).toBe(true);

  // ZIP through the UI: select all → Download ZIP → progress/status feedback.
  await sectionOf(bobPage).getByLabel('Select all files').check();
  await expect(sectionOf(bobPage).getByText('3 selected')).toBeVisible();
  await sectionOf(bobPage).getByRole('button', { name: 'Download ZIP (3)' }).click();
  const downloadStatus = sectionOf(bobPage).locator('[data-testid="download-status"]');
  await expect(downloadStatus).toContainText('Saved “ZIP of 3 files”', { timeout: 20_000 });
  await expect.poll(async () => (await listedNames(bobPage)).length).toBe(3);

  // ---- History records who uploaded and who downloaded ------------------------
  const history = await readData<{
    uploads: { name: string; uploaderName: string; status: string }[];
    downloads: { fileName: string; kind: string; userName: string; bytes: number }[];
  }>(await bobPage.request.get(`/api/rooms/${roomId}/history`), 200);
  expect(history.uploads.map((u) => u.name).sort()).toEqual(['alpha.txt', 'beta.txt', 'pic.png']);
  expect(history.uploads.every((u) => u.uploaderName === 'Alice Uploader' && u.status === 'ready')).toBe(true);
  // Every download is recorded: one row per file for singles, one row per archived file for ZIPs.
  expect(history.downloads).toHaveLength(8);
  const singleDownloads = history.downloads.filter((d) => d.kind === 'single');
  expect(singleDownloads.map((d) => d.fileName)).toEqual(['alpha.txt', 'alpha.txt']);
  expect(singleDownloads.every((d) => d.userName === 'Bob Reader' && d.bytes === alphaFile.sizeBytes)).toBe(true);
  const zipDownloads = history.downloads.filter((d) => d.kind === 'zip');
  expect(zipDownloads.map((d) => d.fileName).sort()).toEqual(['alpha.txt', 'alpha.txt', 'beta.txt', 'beta.txt', 'pic.png', 'pic.png']);
  expect(zipDownloads.every((d) => d.userName === 'Bob Reader' && d.bytes > 0)).toBe(true);

  // Visible in the History dialog as well.
  await sectionOf(bobPage).getByRole('button', { name: 'History' }).click();
  const historyDialog = bobPage.getByRole('dialog', { name: 'File history' });
  await expect(historyDialog).toBeVisible();
  await expect(historyDialog.locator('[data-testid="history-uploads"] li')).toHaveCount(3);
  await historyDialog.getByRole('tab', { name: /Downloads/ }).click();
  await expect(historyDialog.locator('[data-testid="history-downloads"] li')).toHaveCount(8);
  await expect(historyDialog.locator('[data-testid="history-downloads"]')).toContainText('alpha.txt');
  await expect(historyDialog.locator('[data-testid="history-downloads"]')).toContainText('ZIP');
  await historyDialog.getByRole('button', { name: 'Close dialog' }).click();

  // The download counter on the file row advanced: 2 single-file tickets (direct + API helper) and 2 ZIPs that included it.
  const countRow = await dbQuery<{ download_count: number }>(`select download_count from public.files where id = $1`, [alphaFile.id]);
  expect(Number(countRow[0].download_count)).toBe(4);
  const betaCount = await dbQuery<{ download_count: number }>(`select download_count from public.files where id = $1`, [betaFile.id]);
  expect(Number(betaCount[0].download_count)).toBe(2); // ZIP only

  // ---- Member cannot delete someone else's file --------------------------------
  const bobDelete = await bobPage.request.delete(`/api/files/${alphaFile.id}`);
  expect(bobDelete.status()).toBe(403);
  expect((await apiError(bobDelete)).code).toBe('DELETE_FORBIDDEN');
  expect(await objectExists(`rooms/${roomId}/${alphaFile.id}`)).toBe(true);

  // Bob cannot read the uploader's upload-session state.
  const bobSessionPeek = await bobPage.request.get(`/api/upload-sessions/${ownerSessionRow[0].id}`);
  expect(bobSessionPeek.status()).toBe(404);
  expect((await apiError(bobSessionPeek)).code).toBe('UPLOAD_NOT_FOUND');

  // ---- Stranger (authenticated, not a member): everything is denied -----------
  const carol = makeUser('stranger', 'Carol Stranger');
  const carolSession = await newSignedInPage(browser, carol);
  const stranger = carolSession.page.request;

  const checks: Array<[string, APIResponse, number, string]> = [
    ['download', await stranger.get(`/api/files/${alphaFile.id}/download`, { maxRedirects: 0 }), 404, 'FILE_NOT_FOUND'],
    ['preview', await stranger.get(`/api/files/${alphaFile.id}/preview`), 404, 'FILE_NOT_FOUND'],
    ['delete', await stranger.delete(`/api/files/${alphaFile.id}`), 404, 'FILE_NOT_FOUND'],
    ['zip', await stranger.post(`/api/rooms/${roomId}/files/zip`, { data: { fileIds: [alphaFile.id, betaFile.id] } }), 404, 'ROOM_NOT_FOUND'],
    ['list', await stranger.get(`/api/rooms/${roomId}/files`), 404, 'ROOM_NOT_FOUND'],
    ['history', await stranger.get(`/api/rooms/${roomId}/history`), 404, 'ROOM_NOT_FOUND'],
    ['upload init', await stranger.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'evil.txt', sizeBytes: 4 } }), 404, 'ROOM_NOT_FOUND'],
    ['upload session', await stranger.get(`/api/upload-sessions/${ownerSessionRow[0].id}`), 404, 'UPLOAD_NOT_FOUND'],
    ['upload complete', await stranger.post(`/api/upload-sessions/${ownerSessionRow[0].id}/complete`), 404, 'UPLOAD_NOT_FOUND'],
    ['upload abort', await stranger.delete(`/api/upload-sessions/${ownerSessionRow[0].id}`), 404, 'UPLOAD_NOT_FOUND'],
  ];
  for (const [label, res, status, code] of checks) {
    const err = await apiError(res);
    expect(err.status, `${label}: ${err.message}`).toBe(status);
    expect(err.code, label).toBe(code);
  }
  // The stranger's upload attempts created nothing anywhere.
  const strayFiles = await dbQuery<{ count: string }>(`select count(*) from public.files where original_name = 'evil.txt'`);
  expect(Number(strayFiles[0].count)).toBe(0);
  // Visiting the room page directly shows no shared-files UI to a non-member.
  await gotoHydrated(carolSession.page, `/rooms/${roomId}`);
  await expect(carolSession.page.getByRole('heading', { level: 1 })).toContainText('yours to open');
  await expect(carolSession.page.locator('main')).toContainText('Rooms are private');
  await expect(carolSession.page.locator('[data-testid="shared-files"]')).toHaveCount(0);
  await carolSession.context.close();

  // ---- Anonymous caller ---------------------------------------------------------
  const anon = await playwrightRequest.newContext({ baseURL: BASE_URL });
  try {
    const anonDownload = await anon.get(`/api/files/${alphaFile.id}/download`, { maxRedirects: 0 });
    expect(anonDownload.status()).toBe(401);
    expect((await apiError(anonDownload)).code).toBe('UNAUTHENTICATED');
    const anonList = await anon.get(`/api/rooms/${roomId}/files`);
    expect(anonList.status()).toBe(401);
  } finally {
    await anon.dispose();
  }

  await bobSession.context.close();
});

// ===========================================================================
// 4. Quotas, size/name validation, delete authorization, storage cleanup
// ===========================================================================

test('Quotas and size limits are enforced server-side; only the uploader or owner can delete; deletion cleans storage', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = makeUser('quotowner', 'Quinn Owner');
  const ownerSession = await newSignedInPage(browser, owner);
  const created = await createRoomViaApi(ownerSession.page.request, 'Quota room', null);
  const roomId = created.room.id;
  const room = { id: roomId, code: created.room.code };
  const ownerPage = ownerSession.page;

  // Owner lowers the room quota to 200 KiB through the API (also editable in Edit room).
  const patched = await readData<{ id: string; storageQuotaBytes: number | null }>(
    await ownerPage.request.patch(`/api/rooms/${roomId}`, { data: { storageQuotaBytes: 200 * 1024 } }),
    200,
  );
  expect(patched.storageQuotaBytes).toBe(200 * 1024);
  const detail = await readData<{ storageQuotaBytes: number | null }>(await ownerPage.request.get(`/api/rooms/${roomId}`), 200);
  expect(detail.storageQuotaBytes).toBe(200 * 1024);

  const bob = makeUser('quotebob', 'Bob Member');
  const bobSession = await joinRoom(browser, bob, room);
  const bobPage = bobSession.page;
  const carol = makeUser('quotecarol', 'Carol Member');
  const carolSession = await joinRoom(browser, carol, room);
  const dave = makeUser('quotdave', 'Dave Member');
  const daveSession = await joinRoom(browser, dave, room);

  const fits = Buffer.alloc(150 * 1024, 1);
  const fitsFile = await apiUpload(bobPage.request, roomId, 'fits.bin', fits);
  expect(fitsFile.sizeBytes).toBe(150 * 1024);

  // ---- Room quota: a file that doesn't fit is rejected before any upload ------
  const tooBig = Buffer.alloc(100 * 1024, 2);
  const rejected = await bobPage.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'too-big.bin', sizeBytes: tooBig.length } });
  expect(rejected.status()).toBe(413);
  const rejectedErr = await apiError(rejected);
  expect(rejectedErr.code).toBe('QUOTA_EXCEEDED');
  expect(rejectedErr.details?.scope).toBe('room');
  expect(rejectedErr.message).toContain('room');

  let state = await readData<{
    files: ApiFile[];
    usage: { roomBytes: number; accountBytes: number; roomQuotaBytes: number; accountQuotaBytes: number };
  }>(await bobPage.request.get(`/api/rooms/${roomId}/files`), 200);
  expect(state.files.map((f) => f.name)).toEqual(['fits.bin']);
  expect(state.usage.roomBytes).toBe(150 * 1024);
  expect(state.usage.roomQuotaBytes).toBe(200 * 1024);
  expect(state.usage.accountBytes).toBe(150 * 1024);
  const dbCount = await dbQuery<{ count: string }>(`select count(*) from public.files where room_id = $1`, [roomId]);
  expect(Number(dbCount[0].count)).toBe(1);

  // Same rejection in the UI: clear error feedback, nothing added to the list.
  await openRoom(bobPage, roomId);
  await expect(sectionOf(bobPage).locator('[data-testid="storage-usage"]')).toContainText('150 KB of 200 KB');
  await sectionOf(bobPage).locator('[data-testid="file-input"]').setInputFiles([
    { name: 'too-big.bin', mimeType: 'application/octet-stream', buffer: tooBig },
  ]);
  const failedItem = sectionOf(bobPage).locator('[data-testid="upload-item"][data-file-name="too-big.bin"]');
  await expect(failedItem).toHaveAttribute('data-status', 'error', { timeout: 20_000 });
  await expect(bobPage.getByText('Not enough storage').first()).toBeVisible();
  await expect(failedItem).toContainText('enough storage left');
  expect(await listedNames(bobPage)).toEqual(['fits.bin']);
  // Clean the failed row out of the queue (Cancel → Remove).
  await failedItem.getByRole('button', { name: 'Cancel' }).click();
  await expect(failedItem).toHaveAttribute('data-status', 'canceled');
  await failedItem.getByRole('button', { name: 'Remove' }).click();
  await expect(failedItem).toHaveCount(0);

  // ---- Owner raises the quota back to the server default ----------------------
  const reset = await readData<{ storageQuotaBytes: number | null }>(await ownerPage.request.patch(`/api/rooms/${roomId}`, { data: { storageQuotaBytes: null } }), 200);
  expect(reset.storageQuotaBytes).toBeNull();

  // ---- Account quota override (Dave: 100 KiB) ---------------------------------
  await dbQuery(`update public.profiles p set storage_quota_bytes = $1 from auth.users u where u.id = p.id and u.email = $2`, [100 * 1024, dave.email]);
  const daveRejected = await daveSession.page.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'dave-big.bin', sizeBytes: 150 * 1024 } });
  expect(daveRejected.status()).toBe(413);
  const daveErr = await apiError(daveRejected);
  expect(daveErr.code).toBe('QUOTA_EXCEEDED');
  expect(daveErr.details?.scope).toBe('account');
  expect(daveErr.message).toContain('account');
  const daveFile = await apiUpload(daveSession.page.request, roomId, 'dave-note.txt', Buffer.from('dave note\n', 'utf8'));
  expect(daveFile.name).toBe('dave-note.txt');

  // ---- Declared-size limits and validation ------------------------------------
  const huge = await bobPage.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'huge.bin', sizeBytes: 100 * MB + 1 } });
  expect(huge.status()).toBe(413);
  const hugeErr = await apiError(huge);
  expect(hugeErr.code).toBe('FILE_TOO_LARGE');
  expect(hugeErr.details?.maxFileSizeBytes).toBe(100 * MB);
  const negative = await bobPage.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'neg.bin', sizeBytes: -1 } });
  expect(negative.status()).toBe(400);
  expect((await apiError(negative)).code).toBe('VALIDATION_ERROR');
  const blankName = await bobPage.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: '   ', sizeBytes: 10 } });
  expect(blankName.status()).toBe(201); // sanitized to "untitled" by the server
  const blankInit = await readData<InitResult>(blankName, 201);
  expect(blankInit.name).toBe('untitled');
  const abortBlank = await bobPage.request.delete(`/api/upload-sessions/${blankInit.sessionId}`);
  expect(abortBlank.status()).toBe(200);
  const blankRow = await dbQuery<{ count: string }>(`select count(*) from public.files where room_id = $1 and original_name = '   '`, [roomId]);
  expect(Number(blankRow[0].count)).toBe(0);
  expect(await objectExists(`rooms/${roomId}/${blankInit.fileId}`)).toBe(false);
  const afterAbort = await dbQuery<{ status: string }>(`select status from public.file_deletion_jobs where storage_key = $1`, [`rooms/${roomId}/${blankInit.fileId}`]);
  expect(afterAbort.every((job) => job.status === 'done')).toBe(true);

  // ---- Filenames are sanitized server-side --------------------------------------
  const nasty = '..\\..\\ev<il>:"|?*.txt';
  const safeInit = await readData<InitResult>(
    await bobPage.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: nasty, sizeBytes: 5 } }),
    201,
  );
  expect(safeInit.name.endsWith('.txt')).toBe(true);
  expect(safeInit.name).not.toMatch(/[\\/:*?"<>|]/);
  expect(safeInit.name).not.toContain('..');
  // Cancel it: session abort removes the uploading row and any object.
  const cancelRes = await bobPage.request.delete(`/api/upload-sessions/${safeInit.sessionId}`);
  expect(cancelRes.status()).toBe(200);
  expect(await objectExists(`rooms/${roomId}/${safeInit.fileId}`)).toBe(false);
  const cancelledRow = await dbQuery<{ count: string }>(`select count(*) from public.files where id = $1`, [safeInit.fileId]);
  expect(Number(cancelledRow[0].count)).toBe(0);

  // ---- Delete authorization ------------------------------------------------------
  const ownerDoc = await apiUpload(ownerPage.request, roomId, 'owner-doc.txt', Buffer.from('owner document\n', 'utf8'));
  const bobOwn = await apiUpload(bobPage.request, roomId, 'bob-own.txt', Buffer.from('bob document\n', 'utf8'));

  // A different regular member cannot delete.
  const carolDelete = await carolSession.page.request.delete(`/api/files/${ownerDoc.id}`);
  expect(carolDelete.status()).toBe(403);
  expect((await apiError(carolDelete)).code).toBe('DELETE_FORBIDDEN');
  // The member who is not the uploader cannot delete either.
  const bobDeleteOwnerDoc = await bobPage.request.delete(`/api/files/${ownerDoc.id}`);
  expect(bobDeleteOwnerDoc.status()).toBe(403);
  expect((await apiError(bobDeleteOwnerDoc)).code).toBe('DELETE_FORBIDDEN');
  expect(await objectExists(`rooms/${roomId}/${ownerDoc.id}`)).toBe(true);

  // The uploader deletes their own file: row soft-deleted, job done, object gone.
  const bobDeleteOwn = await readData<{ id: string; status: string }>(await bobPage.request.delete(`/api/files/${bobOwn.id}`), 200);
  expect(bobDeleteOwn).toEqual({ id: bobOwn.id, status: 'deleted' });
  const bobOwnRow = await dbQuery<{ status: string; deletion_reason: string; deleted_at: string | null; deleted_by: string | null }>(
    `select status, deletion_reason, deleted_at, deleted_by from public.files where id = $1`,
    [bobOwn.id],
  );
  expect(bobOwnRow[0].status).toBe('deleted');
  expect(bobOwnRow[0].deletion_reason).toBe('user_deleted');
  expect(bobOwnRow[0].deleted_at).not.toBeNull();
  const bobJobs = await dbQuery<{ status: string; attempts: number; completed_at: string | null; reason: string }>(
    `select status, attempts, completed_at, reason from public.file_deletion_jobs where storage_key = $1 order by id desc`,
    [`rooms/${roomId}/${bobOwn.id}`],
  );
  expect(bobJobs[0].status).toBe('done');
  expect(bobJobs[0].reason).toBe('user_deleted');
  expect(bobJobs[0].completed_at).not.toBeNull();
  expect(await objectExists(`rooms/${roomId}/${bobOwn.id}`)).toBe(false);
  const goneDownload = await bobPage.request.get(`/api/files/${bobOwn.id}/download`, { maxRedirects: 0 });
  expect(goneDownload.status()).toBe(404);
  expect((await apiError(goneDownload)).code).toBe('FILE_NOT_FOUND');
  expect((await readData<{ files: ApiFile[] }>(await bobPage.request.get(`/api/rooms/${roomId}/files`), 200)).files.some((f) => f.id === bobOwn.id)).toBe(false);

  // After deletion the same filename is free again (no "bob-own (1).txt").
  const bobAgain = await apiUpload(bobPage.request, roomId, 'bob-own.txt', Buffer.from('bob second document\n', 'utf8'));
  expect(bobAgain.name).toBe('bob-own.txt');
  expect(bobAgain.id).not.toBe(bobOwn.id);

  // The room owner deletes another member's file: allowed, recorded as owner_deleted.
  const ownerDelete = await readData<{ id: string; status: string }>(await ownerPage.request.delete(`/api/files/${bobAgain.id}`), 200);
  expect(ownerDelete).toEqual({ id: bobAgain.id, status: 'deleted' });
  const ownerDeletedRow = await dbQuery<{ status: string; deletion_reason: string; deleted_by: string | null }>(
    `select status, deletion_reason, deleted_by from public.files where id = $1`,
    [bobAgain.id],
  );
  expect(ownerDeletedRow[0].status).toBe('deleted');
  expect(ownerDeletedRow[0].deletion_reason).toBe('owner_deleted');
  expect(ownerDeletedRow[0].deleted_by).not.toBeNull();
  expect(await objectExists(`rooms/${roomId}/${bobAgain.id}`)).toBe(false);

  // The owner's own file is still intact and downloadable.
  const stillThere = await downloadBytes(ownerPage.request, ownerDoc.id);
  expect(stillThere.body.toString('utf8')).toBe('owner document\n');
  // The owner can delete their own file too.
  const ownerSelfDelete = await readData<{ status: string }>(await ownerPage.request.delete(`/api/files/${ownerDoc.id}`), 200);
  expect(ownerSelfDelete.status).toBe('deleted');
  expect(await objectExists(`rooms/${roomId}/${ownerDoc.id}`)).toBe(false);

  // Activity log records uploads and deletions with the file name.
  const activity = await dbQuery<{ type: string; detail: { name?: string }; actor_name: string }>(
    `select type, detail, actor_name from public.room_activity where room_id = $1 order by created_at asc`,
    [roomId],
  );
  const uploadEvents = activity.filter((a) => a.type === 'file_uploaded');
  const deleteEvents = activity.filter((a) => a.type === 'file_deleted');
  expect(uploadEvents.length).toBeGreaterThanOrEqual(4);
  expect(deleteEvents.map((e) => e.detail.name).sort()).toEqual(['bob-own.txt', 'bob-own.txt', 'owner-doc.txt']);
  expect(deleteEvents.find((e) => e.detail.name === 'owner-doc.txt')?.actor_name).toBe('Quinn Owner');

  // Room usage only counts files that still exist.
  const finalState = await readData<{ usage: { roomBytes: number } }>(await ownerPage.request.get(`/api/rooms/${roomId}/files`), 200);
  expect(finalState.usage.roomBytes).toBe(150 * 1024 + Buffer.byteLength('dave note\n'));

  await ownerSession.context.close();
  await bobSession.context.close();
  await carolSession.context.close();
  await daveSession.context.close();
});

// ===========================================================================
// 5. Expiry + abandoned multipart uploads → maintenance worker cleans DB + R2
// ===========================================================================

test('Maintenance pass expires old files and aborts abandoned uploads, cleaning both database and storage', async ({ browser }) => {
  test.setTimeout(150_000);
  const owner = makeUser('janitor', 'Jane Owner');
  const { context, page } = await newSignedInPage(browser, owner);
  const created = await createRoomViaApi(page.request, 'Janitor room', null);
  const roomId = created.room.id;

  const aliveBody = Buffer.from('alive and well\n', 'utf8');
  const expiredBody = Buffer.from('this one expires\n', 'utf8');
  const alive = await apiUpload(page.request, roomId, 'alive.txt', aliveBody);
  const expired = await apiUpload(page.request, roomId, 'expired.txt', expiredBody);

  // ---- Age the file past its expiry -------------------------------------------
  await dbQuery(`update public.files set expires_at = now() - interval '1 hour' where id = $1`, [expired.id]);
  const expiredDownload = await page.request.get(`/api/files/${expired.id}/download`, { maxRedirects: 0 });
  expect(expiredDownload.status()).toBe(410);
  expect((await apiError(expiredDownload)).code).toBe('FILE_EXPIRED');
  const listedBefore = await readData<{ files: ApiFile[] }>(await page.request.get(`/api/rooms/${roomId}/files`), 200);
  expect(listedBefore.files.map((f) => f.name)).toEqual(['alive.txt']);
  // The expired object still exists in storage until the maintenance worker runs.
  expect(await objectExists(`rooms/${roomId}/${expired.id}`)).toBe(true);

  // ---- Abandoned multipart upload (part 1 uploaded, then the client vanished) ---
  const abandonedBody = Buffer.alloc(10 * MB, 3); // > 8 MiB threshold → 2 parts
  const abandonedInit = await readData<InitResult>(
    await page.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'abandoned.bin', sizeBytes: abandonedBody.length } }),
    201,
  );
  expect(abandonedInit.mode).toBe('multipart');
  expect(abandonedInit.partCount).toBe(2);
  const partOne = await page.request.patch(abandonedInit.uploadUrl as string, {
    headers: { ...(abandonedInit.uploadHeaders ?? {}), 'upload-offset': '0', 'tus-resumable': '1.0.0.0' },
    data: abandonedBody.subarray(0, abandonedInit.partSizeBytes as number),
  });
  expect(partOne.status()).toBe(204);
  const abandonedKey = `rooms/${roomId}/${abandonedInit.fileId}`;
  const abandonedRow = await dbQuery<{ multipart_upload_id: string }>(`select multipart_upload_id from public.files where id = $1`, [abandonedInit.fileId]);
  const multipartUploadId = abandonedRow[0].multipart_upload_id;
  expect(multipartUploadId).toBeTruthy();

  // ---- Abandoned single-shot upload (authorized, nothing ever arrived) ---------
  const singleInit = await readData<InitResult>(
    await page.request.post(`/api/rooms/${roomId}/files/upload`, { data: { fileName: 'abandoned-small.txt', sizeBytes: 64 } }),
    201,
  );
  const singleKey = `rooms/${roomId}/${singleInit.fileId}`;

  // Storage confirms the multipart upload is in flight before cleanup.
  expect((await emulatorUploads()).some((u) => u.key === abandonedKey && u.uploadId === multipartUploadId)).toBe(true);

  // Neither upload is visible as a shared file, but both are offered for resuming.
  const listedBeforeExpiry = await readData<{ files: ApiFile[]; activeUploads: { sessionId: string }[]; usage: { roomBytes: number } }>(
    await page.request.get(`/api/rooms/${roomId}/files`),
    200,
  );
  expect(listedBeforeExpiry.files.map((f) => f.name)).toEqual(['alive.txt']);
  expect(listedBeforeExpiry.activeUploads.map((u) => u.sessionId).sort()).toEqual([abandonedInit.sessionId, singleInit.sessionId].sort());
  // Reservations count against quota until the maintenance pass releases them.
  // (The expired-but-not-yet-reaped file still holds its reservation until maintenance runs.)
  expect(listedBeforeExpiry.usage.roomBytes).toBe(aliveBody.length + expiredBody.length + abandonedBody.length + 64);

  // Simulate 24h+ passing: both sessions are past their expiry, so they can no longer be resumed.
  await dbQuery(`update public.upload_sessions set expires_at = now() - interval '1 hour' where id = any($1::uuid[])`, [
    [abandonedInit.sessionId, singleInit.sessionId],
  ]);
  const listedDuring = await readData<{ files: ApiFile[]; activeUploads: { sessionId: string }[] }>(await page.request.get(`/api/rooms/${roomId}/files`), 200);
  expect(listedDuring.files.map((f) => f.name)).toEqual(['alive.txt']);
  expect(listedDuring.activeUploads).toHaveLength(0);
  const resumeExpired = await page.request.get(`/api/upload-sessions/${abandonedInit.sessionId}`);
  expect(resumeExpired.status()).toBe(410);
  expect((await apiError(resumeExpired)).code).toBe('UPLOAD_SESSION_EXPIRED');

  // ---- The maintenance endpoint is protected -------------------------------------
  const noSecret = await page.request.post('/api/maintenance/process');
  expect(noSecret.status()).toBe(401);
  expect((await apiError(noSecret)).code).toBe('MAINTENANCE_UNAUTHORIZED');
  const wrongSecret = await page.request.post('/api/maintenance/process', { headers: { authorization: `Bearer ${'x'.repeat(48)}` } });
  expect(wrongSecret.status()).toBe(401);
  // A normal signed-in user's session cookies are not a substitute for the secret.
  const wrongHeader = await page.request.post('/api/maintenance/process', { headers: { 'x-maintenance-secret': 'not-the-secret' } });
  expect(wrongHeader.status()).toBe(401);

  // ---- Authorized maintenance pass ------------------------------------------------
  const summary = await readData<{
    expiredFiles: number;
    abandonedUploads: number;
    requeuedJobs: number;
    reconciledFiles: number;
    jobs: { done: number; pending: number; failed: number; skipped: number };
    finishedAt: string;
  }>(await page.request.post('/api/maintenance/process', { headers: { authorization: `Bearer ${MAINTENANCE_SECRET}` } }), 200);
  expect(summary.expiredFiles).toBe(1);
  expect(summary.abandonedUploads).toBe(2);
  expect(summary.jobs.failed).toBe(0);
  expect(summary.jobs.done).toBeGreaterThanOrEqual(3);
  expect(summary.finishedAt).toBeTruthy();

  // ---- Database state ---------------------------------------------------------------
  const expiredRow = await dbQuery<{ status: string; deletion_reason: string; deleted_at: string | null }>(
    `select status, deletion_reason, deleted_at from public.files where id = $1`,
    [expired.id],
  );
  expect(expiredRow[0].status).toBe('deleted');
  expect(expiredRow[0].deletion_reason).toBe('expired');
  expect(expiredRow[0].deleted_at).not.toBeNull();

  const abandonedRows = await dbQuery<{ id: string }>(`select id from public.files where id = any($1::uuid[])`, [[abandonedInit.fileId, singleInit.fileId]]);
  expect(abandonedRows).toHaveLength(0);
  const sessionsLeft = await dbQuery<{ id: string }>(`select id from public.upload_sessions where id = any($1::uuid[])`, [
    [abandonedInit.sessionId, singleInit.sessionId],
  ]);
  expect(sessionsLeft).toHaveLength(0);

  const jobs = await dbQuery<{ storage_key: string; reason: string; status: string; attempts: number; completed_at: string | null; last_error: string | null; r2_upload_id: string | null }>(
    `select storage_key, reason, status, attempts, completed_at, last_error, r2_upload_id from public.file_deletion_jobs where storage_key = any($1::text[])`,
    [[`rooms/${roomId}/${expired.id}`, abandonedKey, singleKey]],
  );
  expect(jobs).toHaveLength(3);
  for (const job of jobs) {
    expect(job.status, JSON.stringify(job)).toBe('done');
    expect(job.completed_at).not.toBeNull();
    expect(job.last_error).toBeNull();
    expect(job.attempts).toBeGreaterThanOrEqual(1);
  }
  const expiredJob = jobs.find((j) => j.storage_key === `rooms/${roomId}/${expired.id}`);
  expect(expiredJob?.reason).toBe('expired');
  const abandonedJob = jobs.find((j) => j.storage_key === abandonedKey);
  expect(abandonedJob?.reason).toBe('upload_aborted');
  expect(abandonedJob?.r2_upload_id).toBe(multipartUploadId);
  const abandonedSmallJob = jobs.find((j) => j.storage_key === singleKey);
  expect(abandonedSmallJob?.reason).toBe('upload_aborted');

  // ---- Storage state ------------------------------------------------------------------
  expect(await objectExists(`rooms/${roomId}/${expired.id}`)).toBe(false);
  expect(await objectExists(abandonedKey)).toBe(false);
  expect(await objectExists(singleKey)).toBe(false);
  const uploadsAfter = await emulatorUploads();
  expect(uploadsAfter.some((u) => u.key === abandonedKey)).toBe(false);
  expect(uploadsAfter.some((u) => u.key === singleKey)).toBe(false);

  // ---- API / UI state after cleanup ------------------------------------------------------
  const goneDownload = await page.request.get(`/api/files/${expired.id}/download`, { maxRedirects: 0 });
  expect(goneDownload.status()).toBe(404);
  expect((await apiError(goneDownload)).code).toBe('FILE_NOT_FOUND');
  const after = await readData<{
    files: ApiFile[];
    activeUploads: unknown[];
    usage: { roomBytes: number };
  }>(await page.request.get(`/api/rooms/${roomId}/files`), 200);
  expect(after.files.map((f) => f.name)).toEqual(['alive.txt']);
  expect(after.activeUploads).toHaveLength(0);
  expect(after.usage.roomBytes).toBe(aliveBody.length);
  expect(await objectExists(`rooms/${roomId}/${alive.id}`)).toBe(true);
  const aliveDownload = await downloadBytes(page.request, alive.id);
  expect(aliveDownload.body.equals(aliveBody)).toBe(true);

  // The UI shows only the surviving file — no stale unfinished uploads.
  await openRoom(page, roomId);
  await expect(sectionOf(page).locator('[data-testid="file-row"]')).toHaveCount(1);
  await expect(fileEntry(page, 'alive.txt')).toBeVisible();
  await expect(sectionOf(page).locator('[data-testid="active-uploads"]')).toHaveCount(0);

  // The maintenance pass is idempotent.
  const second = await readData<{ expiredFiles: number; abandonedUploads: number; jobs: { done: number; failed: number } }>(
    await page.request.get('/api/maintenance/process', { headers: { 'x-maintenance-secret': MAINTENANCE_SECRET } }),
    200,
  );
  expect(second.expiredFiles).toBe(0);
  expect(second.abandonedUploads).toBe(0);
  expect(second.jobs.done).toBe(0);
  expect(second.jobs.failed).toBe(0);

  await context.close();
});
