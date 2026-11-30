import { defineConfig } from '@playwright/test';

/**
 * The extension end to end, in Chromium (e2e/). One worker: every test shares the stand-in server's
 * port and a browser with the extension loaded. Run with `pnpm --filter @awaitful/browser e2e`.
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: /.*\.e2e\.ts$/,
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
});
