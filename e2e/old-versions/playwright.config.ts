/**
 * What unmodified released versions do when another device has switched the account to a
 * new format: do they stop, keep their unsent changes and leave the new files alone?
 * Scratch tests, not for the repository's own suites. They write one line per case to
 * $OUT/results.jsonl and only fail when a case could not be played to the end.
 *
 *   bash scripts/fetch-released-client-assets.sh <dir> v18.14.0 v19.0.1 v19.1.0 v20.4.0
 *   docker compose up -d --build webdav-e2e && npm run supersync:up
 *   mkdir -p <results> && OLD_DIR=<dir> OUT=<results> npx playwright test --config e2e/old-versions/playwright.config.ts
 *
 * SIGN_ENC=1    encrypts the stop sign of an encrypted account
 * SIGN_AGAIN=1  puts the sign up again after an upload that was under way during the switch
 * ONLY="v19.1.0 single;race"  plays only the cases whose name contains one of these
 * CHROMIUM=<path>  another browser than Playwright's own
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  workers: 4,
  retries: 0,
  timeout: 240_000,
  reporter: 'line',
  outputDir: '../../.tmp/old-versions',
  use: {
    ...devices['Desktop Chrome'],
    headless: true,
    locale: 'en-GB',
    trace: 'off',
    launchOptions: {
      ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    },
  },
});
