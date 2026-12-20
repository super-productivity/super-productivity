import { expect, test } from '../../fixtures/supersync.fixture';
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
 * deleted, moved or nested itself goes inert and the subtask shows as an
 * ordinary one, the same on every device and in both upload orders.
 */

type Edit = (client: SimulatedE2EClient, id: (name: string) => string) => Promise<void>;

interface Crossing {
  /** Top-level task → its subtasks, all ordinary before the crossing. */
  families: Record<string, string[]>;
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
    // Nest G under M vs nest M under X: M's own link wins, G's goes inert.
    families: { R4: ['X4', 'M4', 'G4'] },
    nest: (client, id) => indent(client, id('G4')),
    crossing: (client, id) => indent(client, id('M4')),
    expected: ['R4', '  X4', '    M4', '  G4'],
  },
  {
    // Nest G under M vs move M to another task.
    families: { R5: ['M5', 'G5'], S5: ['Y5'] },
    nest: (client, id) => indent(client, id('G5')),
    crossing: (client, id) => dragRowInto(client, id('M5'), id('S5')),
    expected: ['R5', '  G5', 'S5', '  M5', '  Y5'],
  },
  {
    // Drag M with its group to another task vs add a sub-subtask to M.
    families: { R6: ['M6', 'G6', 'H6'], S6: ['Y6'] },
    nest: async (client, id) => {
      await indent(client, id('G6'));
      await indent(client, id('H6'));
      await dragRowInto(client, id('M6'), id('S6'));
    },
    crossing: (client, id) => addUnder(client, id('M6'), id('N6')),
    expected: ['R6', '  N6', 'S6', '  M6', '    G6', '    H6', '  Y6'],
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
        for (const { families } of CROSSINGS) {
          for (const [root, subTasks] of Object.entries(families)) {
            await addFamily(nesting, id(root), subTasks.map(id));
          }
        }
        await nesting.sync.syncAndWait();
        const other = await join('B');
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
        for (const client of clients) {
          await expectOutline(client, testRunId, expected);
          await client.page.reload();
          await client.workView.waitForTaskList();
          await expectOutline(client, testRunId, expected);
        }
        await expectOutline(await join('C'), testRunId, expected);
        for (const client of clients) await expectNoRepair(client);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
