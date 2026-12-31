import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { TaskPage } from '../../pages/task.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { scheduleTaskViaDetailPanel } from '../../utils/schedule-task-helper';
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * #11184: the desktop completes a task; the phone, which has not seen that,
 * then plans the same task for a time. The schedule op carries the whole task
 * from before the edit, so sync read its old `isDone: false` as an edit: with
 * the phone syncing first, the done stayed on the desktop (and in the file's
 * snapshot), as reported; with the desktop first, it was undone everywhere.
 */
interface Client {
  page: Page;
  sync: SyncPage;
}

/** Later than now on every run, and still today. */
const TIME = '23:59';

test.describe('@webdav a done crossing "plan for a time" on another device (#11184)', () => {
  for (const first of ['phone', 'desktop'] as const) {
    test(`keeps both on every device (${first} syncs first)`, async ({
      browser,
      baseURL,
      request,
      webdavServerUp,
    }, testInfo) => {
      void webdavServerUp;
      test.setTimeout(240000);
      const contexts: BrowserContext[] = [];
      const folder = generateSyncFolderName('e2e-done-schedule');
      await createSyncFolder(request, folder);
      const name = `DoneVsSchedule-${testInfo.testId}`;
      const join = async (): Promise<Client> => {
        const { context, page } = await setupSyncClient(browser, baseURL);
        contexts.push(context);
        const sync = new SyncPage(page);
        await new WorkViewPage(page).waitForTaskList();
        await sync.setupWebdavSync({
          ...WEBDAV_CONFIG_TEMPLATE,
          syncFolderPath: `/${folder}`,
        });
        expect(await waitForSyncComplete(page, sync)).toBe('success');
        // From here on every sync is an explicit click, also after a reload.
        const block = (): void => {
          (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC = true;
        };
        await page.addInitScript(block);
        await page.evaluate(block);
        return { page, sync };
      };
      const syncOnce = async ({ page, sync }: Client): Promise<void> => {
        await sync.triggerSync();
        expect(await waitForSyncComplete(page, sync)).toBe('success');
      };
      const expectDoneAndPlanned = async ({ page }: Client): Promise<void> => {
        const task = page.locator('task', { hasText: name });
        await expect(task).toHaveClass(/isDone/);
        await expect(task).toContainText(TIME);
      };

      try {
        const desktop = await join();
        await new WorkViewPage(desktop.page).addTask(name);
        await expect(desktop.page.locator('task', { hasText: name })).toBeVisible();
        await syncOnce(desktop);
        const phone = await join();
        const phoneTask = phone.page.locator('task', { hasText: name });
        await expect(phoneTask).toBeVisible();

        await new TaskPage(desktop.page).markTaskAsDone(
          desktop.page.locator('task', { hasText: name }),
        );
        const time = new Date();
        time.setHours(23, 59, 0, 0);
        await scheduleTaskViaDetailPanel(phone.page, phoneTask, time);
        await expect(phoneTask).toContainText(TIME);

        const order = first === 'phone' ? [phone, desktop] : [desktop, phone];
        for (const client of [...order, ...order]) await syncOnce(client);
        const joined = await join();
        for (const client of [desktop, phone, joined]) await expectDoneAndPlanned(client);

        // Replay is status-blind: a restart must reproduce the live state.
        for (const client of [desktop, phone]) {
          await client.page.reload({ waitUntil: 'domcontentloaded' });
          await waitForAppReady(client.page);
          await expectDoneAndPlanned(client);
        }
      } finally {
        await closeContextsSafely(...contexts);
      }
    });
  }
});
