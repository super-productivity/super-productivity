import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  addSection,
  deleteSection,
  dispatch,
  getTaskId,
  moveTask,
  readSections,
  readTaskTitles,
  readTodayOrder,
} from '../../utils/section-sync';
import { pending, rows } from '../../utils/reorder-crossing';
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
  type WebDavConfig,
} from '../../utils/sync-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * #11139 on a file-based provider. A cross-section move (S1 → S2) crossing a
 * concurrent delete of either section used to stop sync with the
 * whole-dataset dialog. When the mover syncs first, the deleter receives the
 * move beside its pending delete, which now commutes with it. When the deleter
 * syncs first, a file-based provider never rejects the mover's upload, so the
 * mover reissues its pending move at download time with a clock that dominates
 * the delete (the original is marked rejected and never uploads); receivers,
 * released ones included, apply the reissue, and the move's reducer skips the
 * deleted section. Same crossings and expectations as the SuperSync section
 * spec.
 */
interface Client {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

type DeletedSection = 'source section S1' | 'destination section S2';
type DeleteOrder = 'deleter syncs first' | 'mover syncs first';

const DELETED_SECTIONS: DeletedSection[] = [
  'source section S1',
  'destination section S2',
];
const DELETE_ORDERS: DeleteOrder[] = ['deleter syncs first', 'mover syncs first'];

test.describe('@webdav Cross-section task move vs concurrent section delete (#11139)', () => {
  for (const deleted of DELETED_SECTIONS) {
    for (const order of DELETE_ORDERS) {
      test(`move S1 → S2 vs delete of the ${deleted}, ${order}`, async ({
        browser,
        baseURL,
        request,
        webdavServerUp,
      }, testInfo) => {
        void webdavServerUp;
        test.setTimeout(240000);
        const contexts: BrowserContext[] = [];
        const folder = generateSyncFolderName('e2e-section-delete');
        await createSyncFolder(request, folder);
        const config: WebDavConfig = {
          ...WEBDAV_CONFIG_TEMPLATE,
          syncFolderPath: `/${folder}`,
        };
        const join = async (): Promise<Client> => {
          const { context, page } = await setupSyncClient(browser, baseURL);
          contexts.push(context);
          const client = {
            page,
            sync: new SyncPage(page),
            work: new WorkViewPage(page),
          };
          await client.work.waitForTaskList();
          await client.sync.setupWebdavSync(config);
          expect(await waitForSyncComplete(page, client.sync)).toBe('success');
          // From here on every sync is an explicit click, also after a reload.
          await page.addInitScript(() => {
            (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC =
              true;
          });
          await page.evaluate(() => {
            (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC =
              true;
          });
          return client;
        };
        const sync = async (client: Client): Promise<void> => {
          await client.sync.triggerSync();
          expect(await waitForSyncComplete(client.page, client.sync)).toBe('success');
        };

        try {
          const suffix = testInfo.testId;
          const s1 = `s1-${suffix}`;
          const s2 = `s2-${suffix}`;
          const title = (name: string): string => `${name}-${suffix}`;
          const names = ['Mover', 'Stay', 'Other', 'Loose'];
          const sortedTitles = names.map(title).sort();

          const a = await join();
          const id: Record<string, string> = {};
          for (const name of names) {
            await a.work.addTask(title(name));
            id[name] = await getTaskId(a.page, title(name));
          }
          await dispatch(a.page, addSection(s1, 'One'));
          await dispatch(a.page, addSection(s2, 'Two'));
          await dispatch(a.page, moveTask(id.Mover, s1, null, null));
          await dispatch(a.page, moveTask(id.Stay, s1, null, id.Mover));
          await dispatch(a.page, moveTask(id.Other, s2, null, null));
          await sync(a);
          const b = await join();
          await sync(b);

          const seeded = {
            [s1]: {
              title: 'One',
              isExpanded: true,
              tasks: [title('Mover'), title('Stay')],
            },
            [s2]: { title: 'Two', isExpanded: true, tasks: [title('Other')] },
          };
          expect(await readSections(a.page, [s1, s2])).toEqual(seeded);
          expect(await readSections(b.page, [s1, s2])).toEqual(seeded);

          // A drags "Mover" from S1 to the top of S2; B, concurrently, deletes
          // one of the two sections.
          await dispatch(a.page, moveTask(id.Mover, s2, s1, null));
          // 'S5' is the compact code of '[Section] Add Task to Section'.
          await expect
            .poll(async () => pending(await rows(a.page)).filter((r) => r.op.a === 'S5'))
            .toHaveLength(1);
          const localMove = pending(await rows(a.page)).find((r) => r.op.a === 'S5')!.op;
          const isSourceDelete = deleted === 'source section S1';
          await dispatch(b.page, deleteSection(isSourceDelete ? s1 : s2));

          const [first, second] = order === 'deleter syncs first' ? [b, a] : [a, b];
          await sync(first);
          await sync(second);
          if (order === 'deleter syncs first') {
            // The stale move never uploads: the mover reissues it at download
            // time with a clock that dominates the delete, which receivers
            // released before #11139 (they skip a concurrent move whose
            // section is gone) apply too.
            const entry = (await rows(a.page)).find((r) => r.op.id === localMove.id)!;
            expect(entry.rejectedAt).toBeDefined();
          }
          await sync(first);
          await sync(second);

          const expected = isSourceDelete
            ? {
                [s1]: null,
                [s2]: {
                  title: 'Two',
                  isExpanded: true,
                  tasks: [title('Mover'), title('Other')],
                },
              }
            : {
                [s1]: { title: 'One', isExpanded: true, tasks: [title('Stay')] },
                [s2]: null,
              };
          expect({
            a: await readSections(a.page, [s1, s2]),
            b: await readSections(b.page, [s1, s2]),
          }).toEqual({ a: expected, b: expected });
          // Content preservation: no task is lost on either device.
          expect(await readTaskTitles(a.page)).toEqual(sortedTitles);
          expect(await readTaskTitles(b.page)).toEqual(sortedTitles);
          const todayOrder = await readTodayOrder(a.page);
          expect([...todayOrder].sort()).toEqual(sortedTitles);
          expect(await readTodayOrder(b.page)).toEqual(todayOrder);

          // Persisted, not only in memory.
          for (const client of [a, b]) {
            await client.page.reload();
            await waitForAppReady(client.page, { ensureRoute: false });
            expect(await readSections(client.page, [s1, s2])).toEqual(expected);
            expect(await readTodayOrder(client.page)).toEqual(todayOrder);
          }

          // A fresh device replays the remote history to the same state.
          const fresh = await join();
          expect(await readSections(fresh.page, [s1, s2])).toEqual(expected);
          expect(await readTaskTitles(fresh.page)).toEqual(sortedTitles);
          expect(await readTodayOrder(fresh.page)).toEqual(todayOrder);
        } finally {
          await closeContextsSafely(...contexts);
        }
      });
    }
  }
});
