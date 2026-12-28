// Needs server.sh and a development build in .tmp/web; see README.md.
import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

const CHROMIUM = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium';

export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  workers: Number(process.env.WORKERS ?? 2),
  retries: 0,
  timeout: 240_000,
  reporter: 'line',
  outputDir: '../../../.tmp/connector-e2e',
  webServer: {
    command: 'node tools/connector-trial/e2e/static.mjs',
    cwd: '../../..',
    url: 'http://127.0.0.1:4260/index.html',
    reuseExistingServer: true,
  },
  use: {
    ...devices['Desktop Chrome'],
    headless: true,
    locale: 'en-GB',
    timezoneId: 'Europe/Berlin',
    trace: 'off',
    launchOptions: {
      ...(existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    },
  },
});
