import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const root = path.dirname(fileURLToPath(import.meta.url));
try {
  // Load .env so tests and the dev server share the same local configuration.
  process.loadEnvFile(path.join(root, '.env'));
} catch {
  /* .env is optional when variables are provided by the environment */
}

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:4321';

export default defineConfig({
  testDir: './tests/e2e',
  // Keep transient artifacts out of the (possibly synced) repo folder: file
  // sync tools on Windows can lock screenshots while Playwright cleans up.
  outputDir: path.join(os.tmpdir(), 'opencode', 'together-e2e', 'artifacts'),
  timeout: 75_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { outputFolder: 'test-results/html', open: 'never' }]],
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
