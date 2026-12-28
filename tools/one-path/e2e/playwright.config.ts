// Needs server.sh and a development build in .tmp/web; see README.md.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Started from anywhere: all paths of the trial are relative to the repository.
process.chdir(path.resolve(__dirname, '../../..'));

// The shared helpers read it; workers get it from here.
// LANE_SERVERS=1: each worker has a server of its own, whose clock it can move (server.sh lanes).
const lane = process.env.LANE_SERVERS
  ? Number(process.env.LANE_BASE ?? 1920) + Number(process.env.TEST_PARALLEL_INDEX ?? 0)
  : 1911;
process.env.SUPERSYNC_E2E_URL = `http://localhost:${lane}`;
process.env.SYNC_URL = `http://127.0.0.1:${lane}`;

const CHROMIUM = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium';

export default defineConfig({
  testDir: '.',
  fullyParallel: true,
  workers: Number(process.env.WORKERS ?? 2),
  retries: 0,
  timeout: 240_000,
  reporter: 'line',
  outputDir: '../../../.tmp/one-path-e2e',
  webServer: {
    command: 'node tools/one-path/e2e/static.mjs',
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
