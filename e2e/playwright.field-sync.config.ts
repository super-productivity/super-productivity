import path from 'path';
import base from './playwright.config';

/**
 * Tests of the field sync trial, and the SuperSync tests on either engine:
 *
 *   npm run field-sync:e2e                                               the trial's own tests
 *   FIELD_SYNC_E2E_ALL=true npm run field-sync:e2e supersync-archive     SuperSync tests by name
 *
 * E2E_BASE_URL says which build is tested. BROWSER_BIN uses an installed Chromium.
 */
const isAll = process.env.FIELD_SYNC_E2E_ALL === 'true';
export default {
  ...base,
  testDir: path.join(__dirname, isAll ? 'tests/sync' : 'field-sync'),
  maxFailures: undefined,
  projects: base.projects?.slice(0, 1).map((project) => ({
    ...project,
    use: {
      ...project.use,
      ...(isAll ? { video: 'off' as const } : {}),
      launchOptions: {
        ...project.use?.launchOptions,
        executablePath: process.env.BROWSER_BIN,
      },
    },
  })),
};
