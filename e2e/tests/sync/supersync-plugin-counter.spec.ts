import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  callPluginApi,
  enablePluginWithVerification,
  waitForPluginAssets,
  waitForPluginManagementInit,
} from '../../helpers/plugin-test.helpers';
import {
  getStoreCounterByTitle,
  readStoreCounters,
} from '../../utils/audit-concurrency-helpers';
import { snapshot } from '../../utils/reorder-crossing';
import { flushPendingWrites } from '../../utils/waits';

/**
 * A plugin names its counter itself, so the same plugin on two devices creates
 * the same counter id twice when neither has seen the other's yet. Whole-entity
 * LWW then kept only the counts of the device that counted last. Both have to
 * end with the days of both, and with the higher count of a shared day.
 */
/* eslint-disable @typescript-eslint/naming-convention */
const COUNTER = 'daily-commits';
const DAYS_A = { '2026-01-05': 4, '2026-01-06': 7, '2026-01-07': 9 };
const DAYS_B = { '2026-01-07': 2, '2026-01-08': 3 };
const BOTH = { '2026-01-05': 4, '2026-01-06': 7, '2026-01-07': 9, '2026-01-08': 3 };

const enablePlugin = async ({ page }: SimulatedE2EClient): Promise<void> => {
  expect(await waitForPluginAssets(page)).toBe(true);
  expect(await waitForPluginManagementInit(page)).toBe(true);
  expect(await enablePluginWithVerification(page, 'API Test Plugin', 15000)).toBe(true);
};

const dispatchSaved = async (
  { page }: SimulatedE2EClient,
  action: Record<string, unknown>,
  meta: Record<string, unknown>,
): Promise<void> => {
  await page.evaluate(
    (a) =>
      (
        window as unknown as {
          __e2eTestHelpers: { store: { dispatch: (action: unknown) => void } };
        }
      ).__e2eTestHelpers.store.dispatch(a),
    { ...action, meta: { isPersistent: true, entityType: 'SIMPLE_COUNTER', ...meta } },
  );
  await flushPendingWrites(page);
};

/** Counts today through the plugin, then fills other days as the habits page does. */
const count = async (
  client: SimulatedE2EClient,
  today: number,
  otherDays: Record<string, number>,
): Promise<void> => {
  await callPluginApi(client.page, 'incrementCounter', COUNTER, today);
  for (const [date, newVal] of Object.entries(otherDays)) {
    await dispatchSaved(
      client,
      {
        type: '[Simple Counter] Set SimpleCounter Counter For Date',
        id: COUNTER,
        date,
        newVal,
      },
      { entityId: COUNTER, opType: 'UPD' },
    );
  }
  await flushPendingWrites(client.page);
};

/** The order a drag on the habits page saves. */
const moveCounterFirst = async (client: SimulatedE2EClient): Promise<void> => {
  const others = (await readStoreCounters(client))
    .map((c) => c.id)
    .filter((id) => id !== COUNTER);
  const ids = [COUNTER, ...others];
  await dispatchSaved(
    client,
    { type: '[SimpleCounter] Update SimpleCounter Order', ids },
    { entityId: ids[0], entityIds: ids, opType: 'MOV', isBulk: true },
  );
};

const expectCounts = async (
  clients: SimulatedE2EClient[],
  today: number,
  otherDays: Record<string, number>,
): Promise<void> => {
  for (const isRestarted of [false, true]) {
    for (const client of clients) {
      if (isRestarted) {
        await client.page.goto('/#/tag/TODAY/tasks');
        await client.page.reload();
        await client.workView.waitForTaskList();
      }
      const counts = (await getStoreCounterByTitle(client, COUNTER))?.countOnDay ?? {};
      const [todayStr] = Object.keys(counts).filter((day) => !(day in BOTH));
      expect(
        counts,
        `${client.clientName}${isRestarted ? ' after a restart' : ''}`,
      ).toEqual({ ...otherDays, [todayStr]: today });
    }
  }
};

const syncAll = async (clients: SimulatedE2EClient[]): Promise<void> => {
  for (const client of [...clients, ...clients]) await client.sync.syncAndWait();
};

test.describe('@supersync Plugin counter', () => {
  let clients: SimulatedE2EClient[] = [];

  test.beforeEach(() => {
    test.setTimeout(240000);
    clients = [];
  });

  test.afterEach(async () => {
    for (const client of clients) await closeClient(client);
  });

  for (const { name, isAFirst, today, daysB, isReordered } of [
    { name: 'A syncs first', isAFirst: true, today: 2, daysB: DAYS_B },
    { name: 'B syncs first', isAFirst: false, today: 2, daysB: DAYS_B },
    { name: 'A syncs first, B only created it', isAFirst: true, today: 9, daysB: {} },
    { name: 'B syncs first, B only created it', isAFirst: false, today: 9, daysB: {} },
    {
      name: 'A also sorted the habits and syncs first',
      isAFirst: true,
      today: 2,
      daysB: DAYS_B,
      isReordered: true,
    },
    {
      name: 'A also sorted the habits and syncs last',
      isAFirst: false,
      today: 2,
      daysB: DAYS_B,
      isReordered: true,
    },
  ] as const) {
    test(`keeps the days of both devices: ${name}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
      for (const clientName of ['A', 'B']) {
        const client = await createSimulatedClient(
          browser,
          baseURL!,
          clientName,
          testRunId,
        );
        clients.push(client);
        await client.sync.setupSuperSync(syncConfig);
        await enablePlugin(client);
        await client.sync.syncAndWait();
      }
      const [clientA, clientB] = clients;

      await count(clientA, 5, DAYS_A);
      if (isReordered) await moveCounterFirst(clientA);
      if (isAFirst) await clientA.sync.syncAndWait();
      // B counts later, so its writes are the newest.
      await count(clientB, today, daysB);
      await syncAll([clientB, clientA]);

      await expectCounts(
        clients,
        Math.max(5, today),
        '2026-01-08' in daysB ? BOTH : DAYS_A,
      );
      if (isReordered) {
        const ids = (await readStoreCounters(clientA)).map((c) => c.id);
        for (const { page } of clients) {
          expect((await snapshot(page, 'habits', ids)).order[0]).toBe(COUNTER);
        }
      }

      // Counting goes on from the shared value.
      const next = Math.max(5, today) + 1;
      expect(await callPluginApi(clientB.page, 'incrementCounter', COUNTER)).toBe(next);
      await flushPendingWrites(clientB.page);
      await syncAll([clientB, clientA]);
      expect(await callPluginApi(clientA.page, 'getCounter', COUNTER)).toBe(next);
    });
  }

  test('keeps the days of a third device that also created it', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
    for (const clientName of ['A', 'B', 'C']) {
      const client = await createSimulatedClient(
        browser,
        baseURL!,
        clientName,
        testRunId,
      );
      clients.push(client);
      await client.sync.setupSuperSync(syncConfig);
      await enablePlugin(client);
      await client.sync.syncAndWait();
    }
    const [clientA, clientB, clientC] = clients;

    await count(clientA, 5, { '2026-01-05': 4, '2026-01-06': 7 });
    await count(clientB, 2, { '2026-01-07': 9 });
    await count(clientC, 1, { '2026-01-08': 3 });
    // C meets A's create together with the merge that B already sent.
    await syncAll([clientA, clientB, clientC]);

    await expectCounts(clients, 5, BOTH);
  });
});
