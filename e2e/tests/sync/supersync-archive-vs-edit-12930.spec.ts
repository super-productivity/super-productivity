import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import { TaskPage } from '../../pages/task.page';
import { fillMarkdownEditor, openNotesEditor } from '../../utils/markdown-editor';
import { serveReleasedClientAssets } from '../../utils/released-client-assets';
import {
  crossDayWithControlSeries,
  getRepeatSeriesView,
  openRecurDialog,
  saveRecurDialog,
} from '../../utils/recurring-task-helpers';
import { expectArchivedNotLive } from '../../utils/audit-archive-helpers';
import {
  archiveDoneTasks,
  archiveTask,
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskElement,
  markTaskDoneByKey,
  startTimeTracking,
  stopTimeTracking,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * #12930: device B tracks time on a task and writes a note while device A,
 * unaware, archives it. The task stays archived everywhere, with B's changes. A
 * third device and one that joins later agree. The third one also runs as an
 * unmodified release (COMPAT_OLD_ASSETS), which must not bring the task back.
 */

const NOTE = 'call the supplier back';

/** Only explicit syncs run, so the two changes meet in the stated order. */
const blockBackgroundSync = (client: SimulatedE2EClient): Promise<void> =>
  client.page.evaluate(() => {
    const flags = globalThis as typeof globalThis & Record<string, boolean>;
    flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
    flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
    flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
  });

type Archived = { notes?: string; timeSpent?: number };

/** From IndexedDB: a released bundle has no store handle. */
const readArchived = (page: Page, taskId: string): Promise<Archived | null> =>
  page.evaluate(async (id) => {
    const result = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const db = await result(indexedDB.open('SUP_OPS'));
    const store = db.transaction('archive_young').objectStore('archive_young');
    const entry = await result(store.get('current'));
    db.close();
    return entry?.data?.task?.entities?.[id] ?? null;
  }, taskId);

const defineTests = (getBystanderUrl: () => string | undefined): void => {
  for (const order of ['change', 'archiving'] as const) {
    test(`a tracked and annotated task keeps both when archived elsewhere (${order} syncs first)`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const clients: SimulatedE2EClient[] = [];
      const join = async (name: string, url = baseURL!): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(browser, url, name, testRunId, {
          serviceWorkers: 'block',
        });
        clients.push(client);
        await client.sync.setupSuperSync(config);
        await client.sync.syncAndWait();
        return client;
      };
      try {
        const title = `ArchiveVsEdit-${testRunId}`;
        const a = await join('A');
        await a.workView.addTask(title);
        await a.sync.syncAndWait();
        const b = await join('B');
        const c = await join('C', getBystanderUrl());
        await expect(getTaskElement(c, title)).toHaveCount(1);
        const taskOnB = getTaskElement(b, title).first();
        const id = (await taskOnB.getAttribute('data-task-id'))!;
        for (const client of clients) await blockBackgroundSync(client);

        await startTimeTracking(b, title);
        await b.page.waitForTimeout(3000); // real tracked time
        await stopTimeTracking(b, title);
        await new TaskPage(b.page).openTaskDetail(taskOnB);
        const panel = b.page.locator('task-detail-panel').first();
        await fillMarkdownEditor(await openNotesEditor(panel), NOTE);
        await b.page.keyboard.press('Escape');

        if (order === 'change') await b.sync.syncAndWait();
        await archiveTask(a, title);
        for (const client of [a, c, b, a, c, b, a, c]) await client.sync.syncAndWait();
        await join('Late');

        for (const client of clients) {
          await expect
            .poll(() => readArchived(client.page, id), {
              message: `${client.clientName}: the archived task`,
              timeout: 30000,
            })
            .toMatchObject({ notes: expect.stringContaining(NOTE) });
          const archived = await readArchived(client.page, id);
          expect(archived?.timeSpent, client.clientName).toBeGreaterThan(0);
          await expect(getTaskElement(client, title)).toHaveCount(0);
          // Nothing was discarded, so nothing is reported as discarded.
          await expect(
            client.page.locator('banner', { hasText: /may have been discarded/ }),
          ).toHaveCount(0);
        }
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
};

test.describe('@supersync change to a concurrently archived task (#12930)', () => {
  defineTests(() => undefined);

  // The archive of ONE task reads as writes of the fields its snapshot has, so a
  // first note looked compatible with it beside the archiving device's own time.
  test('a first note is kept when the archiving device has unsent tracked time', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const clients: SimulatedE2EClient[] = [];
    const join = async (name: string): Promise<SimulatedE2EClient> => {
      const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
      clients.push(client);
      await client.sync.setupSuperSync(config);
      await client.sync.syncAndWait();
      return client;
    };
    try {
      const title = `FirstNote-${testRunId}`;
      const a = await join('A');
      await a.workView.addTask(title);
      await a.sync.syncAndWait();
      const b = await join('B');
      const taskOnB = getTaskElement(b, title).first();
      const id = (await taskOnB.getAttribute('data-task-id'))!;
      for (const client of clients) await blockBackgroundSync(client);

      await startTimeTracking(a, title);
      await a.page.waitForTimeout(3000); // real tracked time
      await stopTimeTracking(a, title);
      await new TaskPage(b.page).openTaskDetail(taskOnB);
      const panel = b.page.locator('task-detail-panel').first();
      await fillMarkdownEditor(await openNotesEditor(panel), NOTE);
      await b.page.keyboard.press('Escape');

      await b.sync.syncAndWait();
      await archiveTask(a, title);
      for (const client of [a, b, a, b]) await client.sync.syncAndWait();
      await join('Late');

      for (const client of clients) {
        await expectArchivedNotLive(client, [id], client.clientName);
        const archived = await readArchived(client.page, id);
        expect(archived?.notes ?? '', client.clientName).toContain(NOTE);
        expect(archived?.timeSpent, client.clientName).toBeGreaterThan(0);
      }
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });

  // Each remote op of the copies conflicts, so the archive must still apply
  // after the creation of both, or the second copy comes back on B.
  test('repeat copies both devices created stay archived when one archives them together', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const clients: SimulatedE2EClient[] = [];
    try {
      const titles = [`RepeatOne-${testRunId}`, `RepeatTwo-${testRunId}`];
      for (const name of ['A', 'B']) {
        const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
        clients.push(client);
        await client.page.clock.setSystemTime(new Date('2026-06-15T09:00:00'));
        await client.page.reload();
        await client.workView.waitForTaskList();
        await client.sync.setupSuperSync(config);
      }
      const [a, b] = clients;
      for (const title of titles) {
        await a.workView.addTask(title);
        await new TaskPage(a.page).openTaskDetail(getTaskElement(a, title).first());
        await openRecurDialog(a.page);
        await saveRecurDialog(a.page);
        await a.page.keyboard.press('Escape');
      }
      await a.sync.syncAndWait();
      await b.sync.syncAndWait();
      for (const client of clients) await blockBackgroundSync(client);

      for (const { page } of clients) {
        for (const title of titles) {
          await crossDayWithControlSeries(page, title, '2026-06-16T09:00:00');
        }
      }
      const copyIds = async ({ page }: SimulatedE2EClient): Promise<string[]> =>
        (await Promise.all(titles.map((title) => getRepeatSeriesView(page, title))))
          .flatMap(({ tasks }) => tasks.map(({ id }) => id))
          .filter((id) => id.startsWith('rpt_'));
      const ids = await copyIds(a);
      expect(ids).toHaveLength(2);
      expect(await copyIds(b)).toEqual(ids);

      for (const title of titles) await markTaskDoneByKey(a, title);
      await archiveDoneTasks(a);
      for (const client of [a, b, a, b]) await client.sync.syncAndWait();

      for (const client of clients) {
        await expectArchivedNotLive(client, ids, client.clientName);
      }
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });
});

test.describe('@supersync released device beside a change to a concurrently archived task (#12930)', () => {
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    // A free port: other released suites may serve their bundle concurrently.
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  defineTests(() => assets.url);
});
