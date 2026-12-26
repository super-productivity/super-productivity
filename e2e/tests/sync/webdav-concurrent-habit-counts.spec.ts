import type { BrowserContext } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  expectHabitCountsToAddUp,
  HABIT_SCENARIOS,
  habitScenarioName,
  type CrossingClient,
} from '../../utils/habit-count-crossing';
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';

test.describe('@webdav two devices count the same habit, both counts add up', () => {
  for (const scenario of HABIT_SCENARIOS) {
    test(
      habitScenarioName(scenario),
      async ({ browser, baseURL, request, webdavServerUp }) => {
        void webdavServerUp;
        test.setTimeout(300000);
        const contexts: BrowserContext[] = [];
        const folder = generateSyncFolderName('e2e-habit-counts');
        await createSyncFolder(request, folder);
        try {
          const join = async (_name: string): Promise<CrossingClient> => {
            const { context, page } = await setupSyncClient(browser, baseURL);
            contexts.push(context);
            await new WorkViewPage(page).waitForTaskList();
            const syncPage = new SyncPage(page);
            await syncPage.setupWebdavSync({
              ...WEBDAV_CONFIG_TEMPLATE,
              syncFolderPath: `/${folder}`,
            });
            expect(await waitForSyncComplete(page, syncPage)).toBe('success');
            // From here on every sync is an explicit one.
            await page.addInitScript(blockBackgroundSync);
            await page.evaluate(blockBackgroundSync);
            return {
              page,
              sync: async () => {
                await syncPage.triggerSync();
                expect(
                  await waitForSyncComplete(page, syncPage, 60_000, {
                    allowResponseOnlyCompletion: true,
                  }),
                ).toBe('success');
              },
            };
          };
          await expectHabitCountsToAddUp(scenario, folder, join);
        } finally {
          await closeContextsSafely(...contexts);
        }
      },
    );
  }
});
