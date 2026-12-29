import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

// Playwright's own may be missing where another one is installed.
const installed = '/opt/pw-browsers/chromium';
const chromium = existsSync(installed) ? installed : undefined;

/**
 * The move from today's sync to field sync, with released versions beside the new one.
 * How to run it: tools/field-sync/README.md.
 */
export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  workers: 2,
  retries: 0,
  timeout: 240_000,
  reporter: 'line',
  outputDir: '../../../.tmp/move-tests',
  use: {
    ...devices['Desktop Chrome'],
    headless: true,
    locale: 'en-GB',
    trace: 'off',
    actionTimeout: 10_000,
    launchOptions: { executablePath: process.env.BROWSER_BIN ?? chromium },
  },
});
