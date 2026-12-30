import { test, expect } from '../../fixtures/supersync.fixture';
import {
  blockBackgroundSync,
  deleteRow,
  renameRow,
  rowOf,
} from '../../utils/nested-subtask-sync';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  expectExactTaskTime,
  getSuperSyncConfig,
  getTaskElement,
  recordTaskTimeDelta,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { waitForAppReady } from '../../utils/waits';

const LAST_TIME = 60_000;
const MIDDLE_TIME = 30_000;
const FIRST_TIME = 7_000;

// Deleting a parent's last subtask copies its time to the parent. The deleting
// device sent two deletes that had won a conflict again in the order of the
// other device's edits, so there another subtask was the last one.
test.describe('@supersync Subtasks deleted in a row beside edits of two of them (#12668)', () => {
  test("the parent keeps the last subtask's time (editing device first)", async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    const parentName = `Parent-${testRunId}`;
    const lastName = `Last-${testRunId}`;
    const middleName = `Middle-${testRunId}`;
    const firstName = `First-${testRunId}`;
    const renamedLast = `RenamedL-${testRunId}`;
    const renamedMiddle = `RenamedM-${testRunId}`;
    const clients: SimulatedE2EClient[] = [];
    try {
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const join = async (name: string): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
        clients.push(client);
        await client.sync.setupSuperSync(config);
        await blockBackgroundSync(client);
        return client;
      };

      const a = await join('A');
      await a.workView.addTask(parentName);
      for (const name of [lastName, middleName, firstName]) {
        await a.workView.addSubTask(getTaskElement(a, parentName).first(), name);
      }
      const day = await a.page.evaluate(() => {
        const now = new Date();
        const pad = (n: number): string => `${n}`.padStart(2, '0');
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      });
      await recordTaskTimeDelta(a, lastName, day, LAST_TIME);
      await recordTaskTimeDelta(a, middleName, day, MIDDLE_TIME);
      await recordTaskTimeDelta(a, firstName, day, FIRST_TIME);
      await a.sync.syncAndWait();
      const b = await join('B');
      await b.sync.syncAndWait();
      await waitForTask(b.page, lastName);
      await expectExactTaskTime(b, parentName, LAST_TIME + MIDDLE_TIME + FIRST_TIME);

      // Neither device has synced the other's change. B edits the subtasks in
      // the opposite order of A's deletes.
      await renameRow(b, lastName, renamedLast);
      await renameRow(b, middleName, renamedMiddle);
      for (const name of [firstName, middleName, lastName]) await deleteRow(a, name);
      await expectExactTaskTime(a, parentName, LAST_TIME);

      for (let round = 0; round < 3; round++) {
        for (const client of [b, a]) await client.sync.syncAndWait();
      }
      const fresh = await join('C');
      await fresh.sync.syncAndWait();

      const expectSame = async (): Promise<void> => {
        for (const client of clients) {
          await waitForTask(client.page, parentName);
          for (const name of [
            lastName,
            middleName,
            firstName,
            renamedLast,
            renamedMiddle,
          ]) {
            await expect(rowOf(client, name)).toHaveCount(0);
          }
          await expectExactTaskTime(client, parentName, LAST_TIME);
        }
      };
      await expectSame();
      // Replaying the stored log must not bring the difference back.
      for (const client of clients) {
        await client.page.reload();
        await waitForAppReady(client.page);
      }
      await expectSame();
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });
});
