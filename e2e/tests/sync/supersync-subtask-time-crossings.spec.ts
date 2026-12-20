import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  expectExactTaskTime,
  getSubtaskElement,
  getSuperSyncConfig,
  getTaskElement,
  recordTaskTimeDelta,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { waitForAppReady } from '../../utils/waits';

const TRACKED = 60_000;
const ESTIMATE = 600_000;

type Task = {
  id: string;
  title: string;
  parentId?: string;
  timeSpent: number;
  timeEstimate: number;
};
type E2EStore = {
  subscribe: (cb: (state: { tasks: { entities: Record<string, Task> } }) => void) => {
    unsubscribe: () => void;
  };
  dispatch: (action: unknown) => void;
};
/** "Parent" or the subtask's short name -> "time spent / estimate" in ms. */
type Times = Record<string, string>;

/** The stored time and estimate of every task of this test. */
const readTimes = (page: Page, testRunId: string): Promise<Times> =>
  page.evaluate((runId) => {
    const { store } = (window as unknown as { __e2eTestHelpers: { store: E2EStore } })
      .__e2eTestHelpers;
    let entities: Record<string, Task> = {};
    store.subscribe((state) => (entities = state.tasks.entities)).unsubscribe();
    return Object.fromEntries(
      Object.values(entities)
        .filter((t) => t.title.includes(runId))
        .map((t): [string, string] => [
          t.parentId ? t.title.split('-')[0] : 'Parent',
          `${t.timeSpent} / ${t.timeEstimate}`,
        ])
        .sort(([x], [y]) => x.localeCompare(y)),
    );
  }, testRunId);

/** The action the estimate dialog dispatches. */
const setEstimate = (page: Page, name: string, timeEstimate: number): Promise<void> =>
  page.evaluate(
    ([title, estimate]) => {
      const { store } = (window as unknown as { __e2eTestHelpers: { store: E2EStore } })
        .__e2eTestHelpers;
      let entities: Record<string, Task> = {};
      store.subscribe((state) => (entities = state.tasks.entities)).unsubscribe();
      const { id } = Object.values(entities).find((t) =>
        t.title.includes(title as string),
      )!;
      store.dispatch({
        type: '[Task Shared] updateTask',
        task: { id, changes: { timeEstimate: estimate } },
        meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
      });
    },
    [name, timeEstimate] as const,
  );

const deleteSubtask = async (client: SimulatedE2EClient, name: string): Promise<void> => {
  const subtask = getSubtaskElement(client, name).first();
  await subtask.focus();
  await client.page.keyboard.press('Backspace');
  await client.page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(getSubtaskElement(client, name)).toHaveCount(0);
};

type Context = {
  client: SimulatedE2EClient;
  day: string;
  parent: string;
  old: string;
  own: string;
};
type Crossing = {
  name: string;
  hasOldSubtask: boolean;
  /** What device A does while device B adds a subtask to the same parent. */
  changeOnA: (ctx: Context) => Promise<void>;
};

const CROSSINGS: Crossing[] = [
  {
    name: 'tracking a task without subtasks',
    hasOldSubtask: false,
    changeOnA: ({ client, parent, day }) =>
      recordTaskTimeDelta(client, parent, day, TRACKED),
  },
  {
    name: 'replacing the last subtask',
    hasOldSubtask: true,
    changeOnA: async ({ client, parent, old, own }) => {
      await deleteSubtask(client, old);
      await client.workView.addSubTask(getTaskElement(client, parent).first(), own);
    },
  },
  {
    name: 'undoing the delete of the last subtask',
    hasOldSubtask: true,
    changeOnA: async ({ client, old }) => {
      await deleteSubtask(client, old);
      await client.page.locator('snack-custom button.action').click();
      await expect(getSubtaskElement(client, old)).toHaveCount(1);
    },
  },
];

// Adding the first subtask copies the parent's time and estimate to it, deleting
// the last one copies them back. Each device replays those copies against what it
// holds at that moment, so the devices can end up with different numbers.
test.describe('@supersync Subtask time while another device adds a subtask', () => {
  for (const { name, hasOldSubtask, changeOnA } of CROSSINGS) {
    for (const isAFirst of [true, false]) {
      test(`${name}: every device shows the same time (${isAFirst ? 'A' : 'B'} uploads first)`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(240000);
        const parent = `Parent-${testRunId}`;
        const old = `Old-${testRunId}`;
        const clients: SimulatedE2EClient[] = [];
        try {
          const config = getSuperSyncConfig(await createTestUser(testRunId));
          const join = async (clientName: string): Promise<SimulatedE2EClient> => {
            const client = await createSimulatedClient(
              browser,
              baseURL!,
              clientName,
              testRunId,
            );
            clients.push(client);
            await client.sync.setupSuperSync(config);
            // Only the explicit syncs below run.
            await client.page.evaluate(blockBackgroundSync);
            await client.page.addInitScript(blockBackgroundSync);
            return client;
          };
          const readAll = async (): Promise<Record<string, Times>> => {
            const all: Record<string, Times> = {};
            for (const { clientName, page } of clients) {
              all[clientName] = await readTimes(page, testRunId);
            }
            return all;
          };

          const a = await join('A');
          await a.workView.addTask(parent);
          const day = await a.page.evaluate(() => {
            const now = new Date();
            const pad = (n: number): string => `${n}`.padStart(2, '0');
            return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
          });
          if (hasOldSubtask) {
            await a.workView.addSubTask(getTaskElement(a, parent).first(), old);
            await setEstimate(a.page, old, ESTIMATE);
            await recordTaskTimeDelta(a, old, day, TRACKED);
          }
          await a.sync.syncAndWait();
          const b = await join('B');
          await b.sync.syncAndWait();
          await waitForTask(b.page, parent);
          await expectExactTaskTime(b, parent, hasOldSubtask ? TRACKED : 0);
          const before = await readAll();
          expect(before.B).toEqual(before.A);

          // Neither device has synced the other's change.
          await changeOnA({ client: a, day, parent, old, own: `Own-${testRunId}` });
          await b.workView.addSubTask(
            getTaskElement(b, parent).first(),
            `Other-${testRunId}`,
          );
          const offline = await readAll();

          const order = isAFirst ? [a, b] : [b, a];
          for (let round = 0; round < 3; round++) {
            for (const client of order) await client.sync.syncAndWait();
          }
          const fresh = await join('C');
          await fresh.sync.syncAndWait();
          for (const { page } of clients) await waitForTask(page, `Other-${testRunId}`);
          const synced = await readAll();

          // Replaying the stored log must neither cause nor hide a difference.
          for (const client of clients) {
            await client.page.reload();
            await waitForAppReady(client.page);
          }
          const reloaded = await readAll();

          // Adding a subtask recalculates the parent from its subtasks.
          await a.workView.addSubTask(
            getTaskElement(a, parent).first(),
            `Later-${testRunId}`,
          );
          for (const client of [a, b, fresh]) await client.sync.syncAndWait();
          const later = await readAll();

          console.log(
            `[subtask-time] ${name}, ${isAFirst ? 'A' : 'B'} first: ` +
              JSON.stringify({ before, offline, synced, reloaded, later }),
          );
          const same = (times: Record<string, Times>): Record<string, Times> => ({
            A: times.A,
            B: times.A,
            C: times.A,
          });
          expect({ synced, reloaded, later }).toEqual({
            synced: same(synced),
            reloaded: same(synced),
            later: same(later),
          });
        } finally {
          for (const client of clients) await closeClient(client);
        }
      });
    }
  }
});
