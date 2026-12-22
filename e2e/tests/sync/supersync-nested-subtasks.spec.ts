import { expect, test } from '../../fixtures/supersync.fixture';
import { dropTaskDrag, startTaskDrag } from '../../utils/task-multi-drag';
import {
  addFamily,
  blockBackgroundSync,
  clickTaskMenuItem,
  deleteRow,
  dragRowInto,
  expectNoRepair,
  expectOutline,
  indent,
  renameRow,
  rowOf,
} from '../../utils/nested-subtask-sync';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * Nesting is one display-only link on the nested subtask. An edit that crosses
 * it on another device must never lose a task: a link whose middle task was
 * deleted or moved goes inert and the subtask shows as an ordinary one, the same
 * on every device and in both upload orders.
 */

type Edit = (client: SimulatedE2EClient, id: (name: string) => string) => Promise<void>;

interface Crossing {
  /** Top-level task → its stored subtasks. */
  families: Record<string, string[]>;
  prepare?: Edit;
  nest: Edit;
  crossing: Edit;
  expected: string[];
}

/** Adds a sub-subtask through the menu of its middle task. */
const addUnder = async (
  client: SimulatedE2EClient,
  middle: string,
  title: string,
): Promise<void> => {
  await clickTaskMenuItem(client, middle, 'Add subtask');
  const draft = client.page.locator('.e2e-add-subtask-input');
  await draft.fill(title);
  await draft.press('Enter');
  await client.page.keyboard.press('Escape');
  await expect(draft).toHaveCount(0);
  await expect(rowOf(client, title)).toHaveCount(1);
};

// The displayed outline alone cannot prove storage depth or parent totals.
interface StoredRow {
  id: string;
  title: string;
  parentId?: string;
  timeSpent: number;
  timeSpentOnDay: Record<string, number>;
  timeEstimate: number;
}

const readFamilies = (client: SimulatedE2EClient): Promise<StoredRow[]> =>
  client.page.evaluate(() => {
    type Root = { tasks: { entities: Record<string, StoredRow> } };
    type Store = { subscribe: (fn: (s: Root) => void) => { unsubscribe: () => void } };
    const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
      .__e2eTestHelpers;
    let tasks: StoredRow[] = [];
    store
      .subscribe((state) => (tasks = Object.values(state.tasks.entities)))
      .unsubscribe();
    return tasks;
  });

const CROSSINGS: Crossing[] = [
  {
    // Nest G under M vs delete M.
    families: { R1: ['M1', 'G1', 'X1'] },
    nest: (client, id) => indent(client, id('G1')),
    crossing: (client, id) => deleteRow(client, id('M1')),
    expected: ['R1', '  G1', '  X1'],
  },
  {
    // Add a sub-subtask to M vs delete M.
    families: { R2: ['M2', 'X2'] },
    nest: (client, id) => addUnder(client, id('M2'), id('N2')),
    crossing: (client, id) => deleteRow(client, id('M2')),
    expected: ['R2', '  X2', '  N2'],
  },
  {
    // Nest G under M vs a title edit of G: both edits survive.
    families: { R3: ['M3', 'G3'] },
    nest: (client, id) => indent(client, id('G3')),
    crossing: (client, id) => renameRow(client, id('G3'), id('T3')),
    expected: ['R3', '  M3', '    T3'],
  },
  {
    // Nest G under M vs nest M under X: three levels is the most, so G joins
    // the group M is in now.
    families: { R4: ['X4', 'M4', 'G4'] },
    nest: (client, id) => indent(client, id('G4')),
    crossing: (client, id) => indent(client, id('M4')),
    expected: ['R4', '  X4', '    M4', '    G4'],
  },
  {
    // Nest G under M vs move M to another task.
    families: { R5: ['M5', 'G5'], S5: ['Y5'] },
    nest: (client, id) => indent(client, id('G5')),
    crossing: (client, id) => dragRowInto(client, id('M5'), id('S5')),
    expected: ['R5', '  G5', 'S5', '  M5', '  Y5'],
  },
  {
    // Moving M used to empty R, allowing it to be dropped under Q while
    // another device added N to R. This left N three levels deep and hidden.
    families: { R6: ['M6', 'G6'], S6: ['Y6'], Q6: ['Z6'] },
    prepare: (client, id) => indent(client, id('G6')),
    nest: async (client, id) => {
      await dragRowInto(client, id('M6'), id('S6'));
      const { page } = client;
      await startTaskDrag(page, rowOf(client, id('R6')).locator('done-toggle').first());
      await dropTaskDrag(page, rowOf(client, id('Z6')));
      await expect(page.locator('.cdk-drag-placeholder')).toHaveCount(0);
    },
    crossing: (client, id) => addUnder(client, id('M6'), id('N6')),
    expected: ['R6', '  G6', '  N6', 'S6', '  M6', '  Y6', 'Q6', '  Z6'],
  },
  {
    // Deleting X while the whole group moved away left one device with
    // the deleted task's tracked time and estimate on the empty parent.
    families: { R7: ['M7', 'G7'], S7: ['Y7'] },
    prepare: async (client, id) => {
      await indent(client, id('G7'));
      await client.workView.addSubTask(rowOf(client, id('R7')), id('X7') + ' 1h/2h');
    },
    nest: (client, id) => dragRowInto(client, id('M7'), id('S7')),
    crossing: (client, id) => deleteRow(client, id('X7')),
    expected: ['R7', '  G7', 'S7', '  M7', '  Y7'],
  },
  {
    // G8 has a sibling when deleted, even if the move arrives first. Only
    // deleting the actual last child (X9) should leave its time on the parent.
    families: { R8: ['M8'], S8: ['Y8'], R9: [] },
    prepare: async (client, id) => {
      await client.workView.addSubTask(rowOf(client, id('R8')), id('G8') + ' 1h/2h');
      await indent(client, id('G8'));
      await client.workView.addSubTask(rowOf(client, id('R9')), id('X9') + ' 1h/2h');
    },
    nest: (client, id) => dragRowInto(client, id('M8'), id('S8')),
    crossing: async (client, id) => {
      await deleteRow(client, id('G8'));
      await deleteRow(client, id('X9'));
    },
    expected: ['R8', 'S8', '  M8', '  Y8', 'R9'],
  },
];

test.describe('@supersync nested subtasks', () => {
  for (const isNestFirst of [true, false]) {
    test(`a nesting edit uploaded ${isNestFirst ? 'before' : 'after'} a crossing edit keeps every task`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      const appUrl = baseURL || 'http://localhost:4242';
      const id = (name: string): string => `${name}-${testRunId}`;
      const clients: SimulatedE2EClient[] = [];
      const join = async (name: string): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(browser, appUrl, name, testRunId);
        clients.push(client);
        await client.sync.setupSuperSync(config);
        await client.sync.syncAndWait();
        return client;
      };
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      try {
        const nesting = await join('A');
        for (const { families, prepare } of CROSSINGS) {
          for (const [root, subTasks] of Object.entries(families)) {
            await addFamily(nesting, id(root), subTasks.map(id));
          }
          await prepare?.(nesting, id);
        }
        await nesting.sync.syncAndWait();
        const other = await join('B');
        const before = await readFamilies(other);
        for (const name of ['X7', 'G8', 'X9']) {
          expect(before.find((task) => task.title === id(name))).toMatchObject({
            timeSpent: 3600000,
            timeEstimate: 7200000,
          });
        }
        for (const client of clients) await blockBackgroundSync(client);

        const editAll = async (edit: 'nest' | 'crossing'): Promise<void> => {
          for (const c of CROSSINGS) {
            await c[edit](edit === 'nest' ? nesting : other, id);
          }
        };
        const [first, second] = isNestFirst ? [nesting, other] : [other, nesting];
        await editAll(isNestFirst ? 'nest' : 'crossing');
        await first.sync.syncAndWait();
        await editAll(isNestFirst ? 'crossing' : 'nest');
        await second.sync.syncAndWait();
        await first.sync.syncAndWait();
        await second.sync.syncAndWait();

        const expected = CROSSINGS.flatMap((c) => c.expected);
        const checkResult = async (client: SimulatedE2EClient): Promise<void> => {
          await expectOutline(client, testRunId, expected);
          const state = await readFamilies(client);
          for (const name of ['R7', 'R8']) {
            const root = state.find((task) => task.title.endsWith(id(name)));
            expect(root).toMatchObject({ timeSpent: 0, timeEstimate: 0 });
            expect(root?.timeSpentOnDay).toEqual({});
          }
          expect(state.find((task) => task.title.endsWith(id('R9')))).toMatchObject({
            timeSpent: 3600000,
            timeSpentOnDay: before.find((task) => task.title === id('X9'))
              ?.timeSpentOnDay,
            timeEstimate: 7200000,
          });
          const children = new Set(state.filter((t) => t.parentId).map((t) => t.id));
          expect(state.some((t) => t.parentId && children.has(t.parentId))).toBe(false);
        };
        for (const client of clients) {
          await checkResult(client);
          await client.page.reload();
          await client.workView.waitForTaskList();
          await checkResult(client);
        }
        await checkResult(await join('C'));
        for (const client of clients) await expectNoRepair(client);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
