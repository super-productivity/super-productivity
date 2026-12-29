/**
 * Accounts made with released versions of the app, and what becomes of them in field sync. The
 * move itself isn't built. So far they go the only way there is: a backup out of the old
 * version and into field sync, and back.
 *
 *   bash scripts/fetch-released-client-assets.sh <old> v18.14.0 v19.1.0 v20.4.0
 *   node tools/field-sync/own-test/accounts.mjs <accounts>       # the invented data
 *   tools/field-sync/server.sh start, and the webdav-e2e service of docker-compose.yaml
 *   OLD_DIR=<old> ACCOUNTS=<accounts> FIELD_URL=<field sync build> OUT=<results> \
 *     npx playwright test --config e2e/move/playwright.config.ts
 *
 * Every account leaves its backups in OUT, for tools/field-sync/own-test/compare-backup.mjs.
 */
import path from 'path';
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: __dirname,
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 1),
  retries: 0,
  timeout: 420_000,
  reporter: 'line',
  outputDir: path.join(__dirname, '../../.tmp/move'),
  use: {
    ...devices['Desktop Chrome'],
    headless: true,
    locale: 'en-GB',
    trace: 'off',
    launchOptions: {
      ...(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    },
  },
});
