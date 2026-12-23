import { expect, test } from '../../fixtures/supersync.fixture';
import {
  blockBackgroundSync,
  clickTaskMenuItem,
  expectNoRepair,
  openInbox,
  rowOf,
} from '../../utils/nested-subtask-sync';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  recordTaskTimeDelta,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * One device converts a subtask to a parent task, the other renames it,
 * finishes it or tracks time on it, both before they sync. The payload of
 * `convertToMainTask` holds the whole subtask from before: read as a write of
 * all its fields, one whole task won, and the promotion or the other edit was
 * lost, or stayed on one device only.
 */

const TRACKED = 60000;
const EDITS = ['done', 'time', 'title'] as const;
type Edit = (typeof EDITS)[number];

interface FamilyView {
  title: string;
  isPromoted: boolean;
  isDone: boolean;
  isPlanned: boolean;
  timeSpent: number;
  parentTimeSpent: number;
  parentHoldsIt: boolean;
  isListedInProject: boolean;
}

/** The subtask of each case and what its former parent and project hold. */
const readFamilies = (client: SimulatedE2EClient): Promise<Record<string, FamilyView>> =>
  client.page.evaluate((edits) => {
    type Task = {
      id: string;
      title: string;
      parentId?: string | null;
      isDone: boolean;
      dueDay?: string | null;
      timeSpent: number;
      subTaskIds: string[];
    };
    type State = {
      tasks: { entities: Record<string, Task> };
      projects: { entities: Record<string, { taskIds: string[] }> };
    };
    type Store = {
      subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
    };
    const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
      .__e2eTestHelpers;
    const views: Record<string, FamilyView> = {};
    store
      .subscribe((state) => {
        const tasks = Object.values(state.tasks.entities);
        for (const edit of edits) {
          const sub = tasks.find((task) => task.title.includes(`${edit}Sub-`));
          const parent = tasks.find((task) => task.title.includes(`${edit}Root-`));
          if (!sub || !parent) continue;
          views[edit] = {
            title: sub.title,
            isPromoted: !sub.parentId,
            isDone: sub.isDone,
            isPlanned: !!sub.dueDay,
            timeSpent: sub.timeSpent,
            parentTimeSpent: parent.timeSpent,
            parentHoldsIt: parent.subTaskIds.includes(sub.id),
            isListedInProject: state.projects.entities['INBOX_PROJECT'].taskIds.includes(
              sub.id,
            ),
          };
        }
      })
      .unsubscribe();
    return views;
  }, EDITS);

test.describe('@supersync a promoted subtask crossing an edit on another device', () => {
  for (const promoterSyncsFirst of [true, false]) {
    for (const isPromotedLast of [true, false]) {
      test(`keeps both, promoted ${isPromotedLast ? 'last' : 'first'} on the device that syncs ${promoterSyncsFirst ? 'first' : 'last'}`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(240000);
        const clients: SimulatedE2EClient[] = [];
        const subOf = (edit: Edit): string => `${edit}Sub-${testRunId}`;
        const renamed = `new-titleSub-${testRunId}`;
        try {
          const config = getSuperSyncConfig(await createTestUser(testRunId));
          const join = async (name: string): Promise<SimulatedE2EClient> => {
            const client = await createSimulatedClient(
              browser,
              baseURL!,
              name,
              testRunId,
            );
            clients.push(client);
            await client.sync.setupSuperSync(config);
            await client.sync.syncAndWait();
            return client;
          };
          const promoter = await join('A');
          await openInbox(promoter);
          for (const edit of EDITS) {
            const root = `${edit}Root-${testRunId}`;
            await promoter.workView.addTask(root);
            await promoter.workView.addSubTask(rowOf(promoter, root), subOf(edit));
          }
          await promoter.sync.syncAndWait();
          const editor = await join('B');
          for (const client of [promoter, editor]) {
            await blockBackgroundSync(client);
            await openInbox(client);
          }

          const promote = async (): Promise<void> => {
            for (const edit of EDITS) {
              await clickTaskMenuItem(promoter, subOf(edit), 'Convert to parent task');
              await expect
                .poll(async () => (await readFamilies(promoter))[edit].isPromoted)
                .toBe(true);
            }
          };
          const change = async (): Promise<void> => {
            await rowOf(editor, subOf('done')).locator('done-toggle').first().click();
            await recordTaskTimeDelta(editor, subOf('time'), '2026-07-13', TRACKED);
            await rowOf(editor, subOf('title')).locator('task-title').first().click();
            const input = editor.page.locator('task-title textarea').first();
            await input.fill(renamed);
            await input.press('Enter');
            await expect
              .poll(async () => {
                const { done, time, title } = await readFamilies(editor);
                return [done.isDone, time.timeSpent, title.title];
              })
              .toEqual([true, TRACKED, renamed]);
          };
          for (const step of isPromotedLast ? [change, promote] : [promote, change]) {
            await step();
          }

          const both: FamilyView = {
            title: '',
            isPromoted: true,
            isDone: false,
            isPlanned: false,
            timeSpent: 0,
            parentTimeSpent: 0,
            parentHoldsIt: false,
            isListedInProject: true,
          };
          const expected: Record<Edit, FamilyView> = {
            done: { ...both, title: subOf('done'), isDone: true },
            // tracking an unplanned task also plans it for today
            time: { ...both, title: subOf('time'), timeSpent: TRACKED, isPlanned: true },
            title: { ...both, title: renamed },
          };

          const [first, second] = promoterSyncsFirst
            ? [promoter, editor]
            : [editor, promoter];
          for (const client of [first, second, first, second, first]) {
            await client.sync.syncAndWait();
          }
          const fresh = await join('C');
          const expectBothKept = async (
            devices: Record<string, SimulatedE2EClient>,
          ): Promise<void> => {
            for (const [device, client] of Object.entries(devices)) {
              await expect
                .poll(() => readFamilies(client), `device ${device}`)
                .toEqual(expected);
            }
          };
          await expectBothKept({ promoter, editor, fresh });

          // a restart replays each device's own log
          for (const client of [promoter, editor]) {
            await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
            await waitForAppReady(client.page);
          }
          await expectBothKept({ promoter, editor });
          for (const client of clients) {
            await expectNoRepair(client);
          }
        } finally {
          for (const client of clients) {
            await closeClient(client);
          }
        }
      });
    }
  }
});
