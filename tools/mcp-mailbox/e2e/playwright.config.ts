// See README.md. Needs server.sh, the trial and a development build in .tmp/web.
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
  outputDir: '../../../.tmp/mailbox-e2e',
  webServer: {
    command: 'node tools/mcp-on-log/e2e/static.mjs',
    cwd: '../../..',
    url: 'http://127.0.0.1:4250/index.html',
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
