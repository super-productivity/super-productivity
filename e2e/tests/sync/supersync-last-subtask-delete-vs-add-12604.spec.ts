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

type Times = {
  timeSpent: number;
  timeSpentOnDay: Record<string, number>;
  timeEstimate: number;
};
type Task = Times & { id: string; title: string };
type E2EStore = {
  subscribe: (cb: (state: { tasks: { entities: Record<string, Task> } }) => void) => {
    unsubscribe: () => void;
  };
  dispatch: (action: unknown) => void;
};

/** The stored time and estimate of the task whose title contains `name`. */
const readTimes = (page: Page, name: string): Promise<Times> =>
  page.evaluate((title) => {
    const { store } = (window as unknown as { __e2eTestHelpers: { store: E2EStore } })
      .__e2eTestHelpers;
    let entities: Record<string, Task> = {};
    store.subscribe((state) => (entities = state.tasks.entities)).unsubscribe();
    const task = Object.values(entities).find((t) => t.title.includes(title));
    if (!task) throw new Error(`Task not found: ${title}`);
    return {
      timeSpent: task.timeSpent,
      // A 0 ms day entry means the same as no entry.
      timeSpentOnDay: Object.fromEntries(
        Object.entries(task.timeSpentOnDay).filter(([, ms]) => ms !== 0),
      ),
      timeEstimate: task.timeEstimate,
    };
  }, name);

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

/** Uploads `late`'s changes after `early`'s, although `late` downloaded first. */
const syncWithUploadOvertaken = async (
  late: SimulatedE2EClient,
  early: SimulatedE2EClient,
): Promise<void> => {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let markHeld = (): void => undefined;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  await late.page.route('**/api/sync/ops*', async (route) => {
    if (route.request().method() === 'POST') {
      markHeld();
      await released;
    }
    await route.continue();
  });
  try {
    const lateSync = late.sync.syncAndWait();
    await held;
    await early.sync.syncAndWait();
    release();
    await lateSync;
  } finally {
    release();
    await late.page.unroute('**/api/sync/ops*');
  }
};

// Deleting the last subtask copies its time and estimate to the parent, and
// adding the first subtask copies the parent's to that subtask. Which of the two
// copies ran depended on the order each device saw the changes in.
test.describe('@supersync Last subtask deleted while another device adds one (#12604)', () => {
  for (const uploadOrder of [
    'deleting device first',
    'adding device first',
    'deleting device first, unseen by the adding one',
  ] as const) {
    test(`time and estimate match on every device (${uploadOrder})`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(240000);
      const parentName = `Parent-${testRunId}`;
      const oldName = `Old-${testRunId}`;
      const newName = `New-${testRunId}`;
      const clients: SimulatedE2EClient[] = [];
      try {
        const config = getSuperSyncConfig(await createTestUser(testRunId));
        const join = async (name: string): Promise<SimulatedE2EClient> => {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          await client.sync.setupSuperSync(config);
          // Only the explicit syncs below run.
          await client.page.evaluate(blockBackgroundSync);
          await client.page.addInitScript(blockBackgroundSync);
          return client;
        };

        const a = await join('A');
        await a.workView.addTask(parentName);
        await a.workView.addSubTask(getTaskElement(a, parentName).first(), oldName);
        const day = await a.page.evaluate(() => {
          const now = new Date();
          const pad = (n: number): string => `${n}`.padStart(2, '0');
          return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        });
        await setEstimate(a.page, oldName, ESTIMATE);
        await recordTaskTimeDelta(a, oldName, day, TRACKED);
        await a.sync.syncAndWait();
        const b = await join('B');
        await b.sync.syncAndWait();
        await waitForTask(b.page, oldName);
        for (const client of [a, b]) {
          await expectExactTaskTime(client, parentName, TRACKED);
          expect((await readTimes(client.page, oldName)).timeEstimate).toBe(ESTIMATE);
        }

        // Neither device has synced the other's change.
        await deleteSubtask(a, oldName);
        await b.workView.addSubTask(getTaskElement(b, parentName).first(), newName);

        if (uploadOrder === 'adding device first') {
          await b.sync.syncAndWait();
          await a.sync.syncAndWait();
        } else if (uploadOrder === 'deleting device first') {
          await a.sync.syncAndWait();
          await b.sync.syncAndWait();
        } else {
          await syncWithUploadOvertaken(b, a);
        }
        for (let round = 0; round < 2; round++) {
          for (const client of [a, b]) await client.sync.syncAndWait();
        }
        const fresh = await join('C');
        await fresh.sync.syncAndWait();

        const readAll = async (): Promise<Record<string, Record<string, Times>>> => {
          const all: Record<string, Record<string, Times>> = {};
          for (const client of clients) {
            await waitForTask(client.page, newName);
            await expect(getSubtaskElement(client, oldName)).toHaveCount(0);
            all[client.clientName] = {
              parent: await readTimes(client.page, parentName),
              added: await readTimes(client.page, newName),
            };
          }
          return all;
        };
        const live = await readAll();
        console.log(`[#12604] ${uploadOrder}: ${JSON.stringify(live)}`);
        expect(live).toEqual({ A: live.A, B: live.A, C: live.A });
        // The deleted subtask's time and estimate are dropped everywhere, and the
        // new subtask had none: agreeing on any other value is wrong too.
        const none: Times = { timeSpent: 0, timeSpentOnDay: {}, timeEstimate: 0 };
        expect(live.A).toEqual({ parent: none, added: none });

        // Replaying the stored log must not bring the difference back.
        for (const client of clients) {
          await client.page.reload();
          await waitForAppReady(client.page);
        }
        expect(await readAll()).toEqual(live);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
