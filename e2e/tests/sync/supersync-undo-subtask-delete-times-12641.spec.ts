import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskElement,
  recordTaskTimeDelta,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import {
  deleteSubtaskAndUndo,
  readDay,
  readTaskTimes,
  setTaskEstimate,
  type TaskTimes,
} from '../../utils/undo-subtask-delete';
import { waitForAppReady } from '../../utils/waits';

const TRACKED = 60_000;
const ESTIMATE = 600_000;

// For the undoing device the subtask was the last one, so its time was copied to
// the parent. For the other device it was not, so its delete took the time off.
test.describe('@supersync Undo a subtask delete while another device adds one (#12641)', () => {
  for (const isUndoFirst of [true, false]) {
    test(`the main task's time and estimate match everywhere (${isUndoFirst ? 'undoing' : 'adding'} device first)`, async ({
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
        await b.workView.addSubTask(getTaskElement(b, parent).first(), other);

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
            await waitForTask(page, other);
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
