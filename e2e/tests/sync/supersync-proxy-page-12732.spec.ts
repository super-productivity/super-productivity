import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  installDomRecorder,
  readDomRecord,
  SNACK_SELECTOR,
} from '../../utils/audit-error-paths-helpers';

const BLOCK_PAGE =
  '<!DOCTYPE html><html><body><h1>Access blocked by your organisation</h1></body></html>';

/** One more than the rejected sign-ins after which the app removes the token. */
const SYNCS_BEHIND_PROXY = 4;

/**
 * #12732: a company proxy or firewall can answer for the SuperSync server with
 * a page of its own. The app took its 403 for a rejected sign-in and removed
 * the token at the third sync, so the device stayed signed out after the proxy
 * let it through again. A page with status 200 showed a raw parser error.
 */
test.describe('@supersync Proxy page instead of the server (#12732)', () => {
  for (const status of [403, 401, 200]) {
    test(`stays signed in behind a page with status ${status}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(180000);
      const appUrl = baseURL || 'http://localhost:4242';
      const syncRoute = '**/api/sync/**';
      let clientA: SimulatedE2EClient | null = null;
      let clientB: SimulatedE2EClient | null = null;

      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
        const { page, sync, workView } = clientA;
        await sync.setupSuperSync(syncConfig);

        let blockedDownloads = 0;
        await page.route(syncRoute, async (route) => {
          const request = route.request();
          if (request.method() === 'GET' && request.url().includes('/api/sync/ops')) {
            blockedDownloads++;
          }
          await route.fulfill({ status, contentType: 'text/html', body: BLOCK_PAGE });
        });
        const taskName = `Task-${testRunId}-behind-proxy`;
        await workView.addTask(taskName);
        await waitForTask(page, taskName);
        await installDomRecorder(page, 'snacks', SNACK_SELECTOR);

        for (let i = 0; i < SYNCS_BEHIND_PROXY; i++) {
          const before = blockedDownloads;
          await sync.clickSyncBtn();
          await expect.poll(() => blockedDownloads).toBeGreaterThan(before);
          await expect(sync.syncSpinner).toBeHidden();
          await expect(sync.syncErrorIcon).toBeVisible();
        }
        await expect
          .poll(async () => (await readDomRecord(page, 'snacks')).texts.join('\n'))
          .toContain('web page instead of your sync data');
        const shown = (await readDomRecord(page, 'snacks')).texts.join('\n');
        expect(shown).not.toContain("rejected this device's sign-in");
        expect(shown).not.toContain('Unexpected token');

        // The proxy lets the app through: no new sign-in, and the edit arrives.
        await page.unroute(syncRoute);
        await sync.syncAndWait();
        clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId);
        await clientB.sync.setupSuperSync(syncConfig);
        await clientB.sync.syncAndWait();
        await waitForTask(clientB.page, taskName);
      } finally {
        if (clientA) await closeClient(clientA);
        if (clientB) await closeClient(clientB);
      }
    });
  }
});
