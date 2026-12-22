import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSubtaskElement,
  getSuperSyncConfig,
  getTaskElement,
  recordTaskTimeDelta,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import {
  deleteSubtask,
  deleteSubtaskAndUndo,
  readDay,
  readTaskTimes,
  setTaskEstimate,
  type TaskTimes,
} from '../../utils/undo-subtask-delete';
import { waitForAppReady } from '../../utils/waits';

const TRACKED = 60_000;
const ESTIMATE = 600_000;

// The devices disagree on whether the undone subtask was the only one.
// - adds: it was for the undoing device, so its time was copied to the parent. It
//   was not for the other device, so there the delete took the time off.
// - deletes: it was not for the undoing device, so the delete copies no time. The
//   other device has no subtask left when the undo arrives.
const CASES = (['adds', 'deletes'] as const).flatMap((change) =>
  [true, false].map((isUndoFirst) => ({ change, isUndoFirst })),
);
test.describe('@supersync Undo a subtask delete while another device changes the siblings (#12641)', () => {
  for (const { change, isUndoFirst } of CASES) {
    test(`the main task's time and estimate match everywhere (other device ${change} one, ${isUndoFirst ? 'undoing' : 'other'} device first)`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(240000);
      const parent = `Parent-${testRunId}`;
      const old = `Old-${testRunId}`;
      const other = `Other-${testRunId}`;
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
        await a.workView.addTask(parent);
        await a.workView.addSubTask(getTaskElement(a, parent).first(), old);
        const day = await readDay(a.page);
        await recordTaskTimeDelta(a, old, day, TRACKED);
        await setTaskEstimate(a.page, old, ESTIMATE);
        if (change === 'deletes') {
          await a.workView.addSubTask(getTaskElement(a, parent).first(), other);
        }
        await a.sync.syncAndWait();
        const b = await join('B');
        await b.sync.syncAndWait();
        await waitForTask(b.page, parent);

        const expected: TaskTimes = {
          timeSpent: TRACKED,
          timeSpentOnDay: { [day]: TRACKED },
          timeEstimate: ESTIMATE - TRACKED,
        };
        for (const { page } of clients) {
          expect(await readTaskTimes(page, parent)).toEqual(expected);
        }

        // Neither device has synced the other's change.
        await deleteSubtaskAndUndo(a, old);
        if (change === 'adds') {
          await b.workView.addSubTask(getTaskElement(b, parent).first(), other);
        } else {
          await deleteSubtask(b, other);
        }

        for (let round = 0; round < 2; round++) {
          for (const client of isUndoFirst ? [a, b] : [b, a]) {
            await client.sync.syncAndWait();
          }
        }
        const c = await join('C');
        await c.sync.syncAndWait();

        for (const isReloaded of [false, true]) {
          for (const { clientName, page } of clients) {
            if (isReloaded) {
              await page.reload();
              await waitForAppReady(page);
            }
            await waitForTask(page, old);
            await expect(getSubtaskElement({ page }, other)).toHaveCount(
              change === 'adds' ? 1 : 0,
            );
            expect(
              await readTaskTimes(page, parent),
              `${clientName}, reloaded: ${isReloaded}`,
            ).toEqual(expected);
          }
        }
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
