import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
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
  type SectionView,
} from '../../utils/section-sync';

/**
 * A Local REST API client replaces the task list of a section while another
 * device edits sections by hand. Written as one `updateSection` with the whole
 * `taskIds` array, this stopped sync with the whole-dataset "Keep local / Keep
 * remote" dialog. The route writes the ops of drag and drop, so both edits must
 * apply on every device in either sync order. syncAndWait() fails on the
 * conflict dialog. The WebDAV spec of the same name covers file-based providers.
 */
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

test.describe('@supersync Local REST API section tasks vs concurrent section edit', () => {
  for (const edit of EDITS) {
    for (const order of SYNC_ORDERS) {
      test(`PATCH taskIds vs ${edit}, ${order}`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(180000);
        const appUrl = baseURL || 'http://localhost:4242';
        const s1 = `s1-${testRunId}`;
        const s2 = `s2-${testRunId}`;
        const title = (name: string): string => `A-${testRunId}-${name}`;
        const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Loose'];
        const clients: SimulatedE2EClient[] = [];

        try {
          const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
          const join = async (name: string): Promise<SimulatedE2EClient> => {
            const client = await createSimulatedClient(browser, appUrl, name, testRunId);
            clients.push(client);
            await client.workView.waitForTaskList();
            await client.sync.setupSuperSync(syncConfig);
            return client;
          };

          const a = await join('A');
          const id: Record<string, string> = {};
          for (const name of names) {
            await a.workView.addTask(name);
            id[name] = await getTaskId(a.page, title(name));
          }
          await dispatch(a.page, addSection(s1, 'S1'));
          await dispatch(a.page, addSection(s2, 'S2'));
          await dispatch(a.page, moveTask(id.One, s1, null, null));
          await dispatch(a.page, moveTask(id.Two, s1, null, id.One));
          await dispatch(a.page, moveTask(id.Three, s1, null, id.Two));
          await dispatch(a.page, moveTask(id.Four, s2, null, null));
          await dispatch(a.page, moveTask(id.Five, s2, null, id.Four));
          await a.sync.syncAndWait();
          const b = await join('B');
          await b.sync.syncAndWait();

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
          await first.sync.syncAndWait();
          await second.sync.syncAndWait();
          await first.sync.syncAndWait();
          await second.sync.syncAndWait();

          interface State {
            sections: Record<string, SectionView | null>;
            order: string[];
          }
          const read = async (page: Page): Promise<State> => ({
            sections: await readSections(page, [s1, s2]),
            order: (
              await callLocalRestApi<{ id: string }[]>(page, 'GET', '/sections')
            ).map((section) => section.id),
          });
          const onA = await read(a.page);
          expect(await read(b.page)).toEqual(onA);
          expect(onA.order).toEqual(isDrag || isDragOut ? [s1, s2] : [s2, s1]);
          expect(onA.sections[s2]?.tasks).toEqual(isDrag ? [] : [title('Five')]);
          // "Five" and "Two" were both dropped at the top. Which one is first
          // depends on the sync order, the order the API client asked for stays.
          const s1Titles = onA.sections[s1]?.tasks ?? [];
          expect(s1Titles.includes(title('Five'))).toBe(isDrag);
          expect(s1Titles.filter((t) => t !== title('Five'))).toEqual(
            isDragOut ? [title('Four')] : apiTitles,
          );
          const sortedTitles = names.map(title).sort();
          expect(await readTaskTitles(a.page)).toEqual(sortedTitles);
          expect(await readTaskTitles(b.page)).toEqual(sortedTitles);

          // Persisted, and the same on a device that replays the history.
          await a.page.reload();
          await a.workView.waitForTaskList();
          expect(await read(a.page)).toEqual(onA);
          const c = await join('C');
          await c.sync.syncAndWait();
          expect(await read(c.page)).toEqual(onA);
          expect(await readTaskTitles(c.page)).toEqual(sortedTitles);
        } finally {
          for (const client of clients) {
            await closeClient(client);
          }
        }
      });
    }
  }
});
