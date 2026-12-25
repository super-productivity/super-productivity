import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  addSection,
  callLocalRestApi,
  dispatch,
  getTaskId,
  moveTask,
  orderSections,
  readSections,
  readTaskTitles,
  removeTask,
} from '../../utils/section-sync';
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
 * A Local REST API client replaces the task list of a section while another
 * device edits sections by hand. Written as one `updateSection` with the whole
 * `taskIds` array, this stopped sync with the whole-dataset "Keep local / Keep
 * remote" dialog (`waitForSyncComplete` then returns 'conflict'). The route
 * writes the ops of drag and drop, so both edits must apply on every device in
 * either sync order.
 *
 * Not covered, because drags in the app end the same way on a file-based
 * provider: the order of two tasks dropped at the same place, and drags within
 * or out of a section that sync after another device's edit of that section.
 * That edit wins, and a task dragged in from another section at the same time
 * can end up in its section on one device only.
 */
interface Client {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

type Edit =
  | 'reorder of the sections'
  | 'drag between the sections'
  | 'drag out of the section';
type SyncOrder = 'API client syncs first' | 'other device syncs first';

const EDITS: Edit[] = [
  'reorder of the sections',
  'drag between the sections',
  'drag out of the section',
];
const SYNC_ORDERS: SyncOrder[] = ['API client syncs first', 'other device syncs first'];

test.describe('@webdav Local REST API section tasks vs concurrent section edit', () => {
  for (const edit of EDITS) {
    for (const order of SYNC_ORDERS) {
      if (edit === 'drag out of the section' && order === 'other device syncs first') {
        continue;
      }
      test(`PATCH taskIds vs ${edit}, ${order}`, async ({
        browser,
        baseURL,
        request,
        webdavServerUp,
      }, testInfo) => {
        void webdavServerUp;
        test.setTimeout(240000);
        const contexts: BrowserContext[] = [];
        const folder = generateSyncFolderName('e2e-rest-sections');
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
          const blockAutoSync = (): void => {
            (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC =
              true;
          };
          await page.addInitScript(blockAutoSync);
          await page.evaluate(blockAutoSync);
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
          const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Loose'];
          const sortedTitles = names.map(title).sort();

          const a = await join();
          const id: Record<string, string> = {};
          for (const name of names) {
            await a.work.addTask(title(name));
            id[name] = await getTaskId(a.page, title(name));
          }
          await dispatch(a.page, addSection(s1, 'S1'));
          await dispatch(a.page, addSection(s2, 'S2'));
          await dispatch(a.page, moveTask(id.One, s1, null, null));
          await dispatch(a.page, moveTask(id.Two, s1, null, id.One));
          await dispatch(a.page, moveTask(id.Three, s1, null, id.Two));
          await dispatch(a.page, moveTask(id.Four, s2, null, null));
          await dispatch(a.page, moveTask(id.Five, s2, null, id.Four));
          await sync(a);
          const b = await join();
          await sync(b);

          const isDrag = edit === 'drag between the sections';
          const isDragOut = edit === 'drag out of the section';
          // In one request, the API client takes "Four" over from S2 and either
          // moves "Two" to the top of S1 and adds "Loose", or takes "Two" and
          // "One" out. New tasks go to the top, so in Today those two come right
          // after "Three", which B drags out of S1.
          const apiNames = isDragOut
            ? ['Four', 'Three']
            : ['Two', 'One', 'Four', 'Three', 'Loose'];
          await callLocalRestApi(a.page, 'PATCH', `/sections/${s1}`, {
            taskIds: apiNames.map((name) => id[name]),
          });
          const apiTitles = apiNames.map(title);
          expect((await readSections(a.page, [s1]))[s1]?.tasks).toEqual(apiTitles);

          await dispatch(
            b.page,
            isDrag
              ? moveTask(id.Five, s1, s2, null)
              : isDragOut
                ? removeTask(id.Three, s1)
                : orderSections([s2, s1]),
          );

          const [first, second] = order === 'API client syncs first' ? [a, b] : [b, a];
          await sync(first);
          await sync(second);
          await sync(first);
          await sync(second);

          const expected = {
            order: isDrag || isDragOut ? [s1, s2] : [s2, s1],
            s1: isDragOut ? [title('Four')] : apiTitles,
            s2: isDrag ? [] : [title('Five')],
            isDraggedInS1: isDrag,
          };
          const read = async (page: Page): Promise<typeof expected> => {
            const sections = await readSections(page, [s1, s2]);
            const s1Titles = sections[s1]?.tasks ?? [];
            const all = await callLocalRestApi<{ id: string }[]>(
              page,
              'GET',
              '/sections',
            );
            return {
              order: all.map((section) => section.id),
              s1: s1Titles.filter((t) => !isDrag || t !== title('Five')),
              s2: sections[s2]?.tasks ?? [],
              isDraggedInS1: s1Titles.includes(title('Five')),
            };
          };
          expect({ a: await read(a.page), b: await read(b.page) }).toEqual({
            a: expected,
            b: expected,
          });
          expect(await readTaskTitles(a.page)).toEqual(sortedTitles);
          expect(await readTaskTitles(b.page)).toEqual(sortedTitles);

          // Persisted, and the same on a device that replays the history.
          await a.page.reload();
          await waitForAppReady(a.page, { ensureRoute: false });
          expect(await read(a.page)).toEqual(expected);
          const fresh = await join();
          expect(await read(fresh.page)).toEqual(expected);
          expect(await readTaskTitles(fresh.page)).toEqual(sortedTitles);
        } finally {
          await closeContextsSafely(...contexts);
        }
      });
    }
  }
});
