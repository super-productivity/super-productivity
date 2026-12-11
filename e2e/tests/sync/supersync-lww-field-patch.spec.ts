import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  markTaskDone,
  recordTaskTimeDelta,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { flushPendingWrites, waitForAppReady } from '../../utils/waits';

/**
 * #10379 / #10260: two devices edit one task offline and both rename it, so
 * the titles collide and the conflict used to fall back to whole-entity LWW.
 * - When the device that resolves the conflict won, it uploaded a
 *   replace-mode snapshot of its own task, which erased the other device's
 *   done toggle (or tracked time) everywhere (#10379).
 * - When it lost, it rejected every pending op of the task and kept its done
 *   toggle (or tracked time) on its own device only (#10260).
 *
 * The resolution is now a field patch built from both sides' ops: the title
 * takes the LWW winner's value, and every field only one side wrote survives.
 * A tracked-time delta stays out of the patch and uploads once (checked after
 * a restart, since replay is status-blind).
 *
 * #12367: when the other device's rename falls between a device's done toggle
 * and its later rename, the device that resolves meets two remote ops whose
 * LWW winners differ. It resolves the task as one plan, so the done toggle
 * survives.
 */

/** Only explicit syncs run, so every crossing happens in the stated order. */
const blockBackgroundSync = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.evaluate(() => {
    const flags = globalThis as typeof globalThis & Record<string, boolean>;
    flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
    flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
    flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
  });
};

/**
 * Waits until every op the device dispatched is written. An op takes its
 * timestamp when its queued write starts (`writeOperation`), not at dispatch:
 * without this, a lagging write queue can stamp an op after the other
 * device's next edit and run the crossing in another order (#12367).
 */
const flushWrites = (client: SimulatedE2EClient): Promise<void> =>
  flushPendingWrites(client.page);

/** Fail on the dataset conflict dialog or an error instead of resolving it. */
const sync = async (client: SimulatedE2EClient): Promise<void> => {
  const downloaded = client.page.waitForResponse(
    (response) =>
      response.url().includes('/api/sync/ops') && response.request().method() === 'GET',
  );
  await client.sync.clickSyncBtn();
  expect((await downloaded).ok()).toBe(true);
  const outcome = async (): Promise<string> => {
    if (await client.sync.conflictDialog.isVisible()) return 'conflict-dialog';
    if (await client.sync.hasSyncError()) return 'error';
    const spinning = await client.sync.syncSpinner.isVisible();
    const checked = await client.sync.syncConfirmedIcon.isVisible();
    return !spinning && checked ? 'in-sync' : 'pending';
  };
  let observed = 'pending';
  await expect
    .poll(
      async () => {
        observed = await outcome();
        return observed;
      },
      { timeout: 30000 },
    )
    .not.toBe('pending');
  expect(observed).toBe('in-sync');
};

interface TaskView {
  title: string;
  isDone: boolean;
  timeSpent: number;
}

/**
 * Renames the task through the store with the action the title editor
 * dispatches (`TaskService.update`), or only reads; returns what the device
 * holds afterwards. The task is found by the stable prefix of its title.
 */
const onTask = async (
  client: SimulatedE2EClient,
  prefix: string,
  newTitle?: string,
): Promise<TaskView> =>
  client.page.evaluate(
    async ({ name, title }) => {
      type Subscription = { unsubscribe: () => void };
      type StoreLike = {
        subscribe: (next: (state: unknown) => void) => Subscription;
        dispatch: (action: unknown) => void;
      };
      const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
        .__e2eTestHelpers?.store;
      if (!store) {
        throw new Error('E2E store helper is unavailable');
      }
      const readTask = (): Promise<Record<string, unknown>> =>
        new Promise((resolve, reject) => {
          const ref: { current?: Subscription } = {};
          ref.current = store.subscribe((state) => {
            window.setTimeout(() => ref.current?.unsubscribe());
            const root = state as Record<string, { entities?: Record<string, unknown> }>;
            const entities = (root.tasks ?? root.task)?.entities ?? {};
            const task = Object.values(entities).find(
              (value) =>
                typeof value === 'object' &&
                value !== null &&
                String((value as Record<string, unknown>).title).includes(name),
            );
            if (task) {
              resolve(task as Record<string, unknown>);
            } else {
              reject(new Error(`Task not found: ${name}`));
            }
          });
        });
      if (title !== undefined) {
        const task = await readTask();
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: task.id, changes: { title } },
          meta: {
            isPersistent: true,
            entityType: 'TASK',
            entityId: task.id,
            opType: 'UPD',
          },
        });
      }
      const current = await readTask();
      return {
        title: String(current.title),
        isDone: current.isDone === true,
        timeSpent: typeof current.timeSpent === 'number' ? current.timeSpent : 0,
      };
    },
    { name: prefix, title: newTitle },
  );

interface Fixtures {
  browser: Parameters<typeof createSimulatedClient>[0];
  baseURL?: string;
  testRunId: string;
}

/**
 * Devices A and B, both holding the task `prefix` and syncing only when told
 * to. They are pushed to `clients` as they open, so the caller can close them.
 */
const setUpBothDevices = async (
  { browser, baseURL, testRunId }: Fixtures,
  prefix: string,
  clients: SimulatedE2EClient[],
): Promise<[SimulatedE2EClient, SimulatedE2EClient]> => {
  const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
  const clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
  clients.push(clientA);
  await clientA.sync.setupSuperSync(syncConfig);
  await clientA.workView.addTask(prefix);
  await waitForTask(clientA.page, prefix);
  await clientA.sync.syncAndWait();

  const clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
  clients.push(clientB);
  await clientB.sync.setupSuperSync(syncConfig);
  await clientB.sync.syncAndWait();
  await waitForTask(clientB.page, prefix);

  for (const client of clients) {
    await blockBackgroundSync(client);
  }
  return [clientA, clientB];
};

/**
 * Both devices hold `expected`, and still do after a restart: replay is
 * status-blind, so a rejected delta plus a re-sent copy would count tracked
 * time twice, and a rejected op must not come back.
 */
const expectConverged = async (
  clients: SimulatedE2EClient[],
  prefix: string,
  expected: TaskView,
): Promise<void> => {
  const [clientA, clientB] = clients;
  const expectBoth = async (): Promise<void> => {
    // Both devices in one assertion, so a failure shows the divergence.
    await expect
      .poll(
        async () => ({
          A: await onTask(clientA, prefix),
          B: await onTask(clientB, prefix),
        }),
        { timeout: 30000 },
      )
      .toEqual({ A: expected, B: expected });
  };
  await expectBoth();
  for (const client of clients) {
    await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForAppReady(client.page);
    await waitForTask(client.page, prefix);
  }
  await expectBoth();
};

test.describe('@supersync field patch for a task both devices renamed', () => {
  /**
   * Both devices rename the task; the device whose rename is earlier also
   * marks it done or tracks time on it. A uploads first, so B resolves the
   * conflict. `bWins` decides whose rename is later:
   * - B's: B wins locally, and A's done toggle or time must survive B's
   *   resolution (#10379);
   * - A's: B loses, and its own done toggle or time must still reach A
   *   (#10260).
   */
  const runCrossing = async (
    { browser, baseURL, testRunId }: Fixtures,
    field: 'done' | 'time',
    bWins: boolean,
  ): Promise<void> => {
    const prefix = `FieldPatch-${field}-${bWins ? 'b' : 'a'}-${Date.now()}`;
    const tracked = 60000;
    const clients: SimulatedE2EClient[] = [];

    try {
      const [clientA, clientB] = await setUpBothDevices(
        { browser, baseURL, testRunId },
        prefix,
        clients,
      );

      // The loser of the title edits the other field, then renames; the
      // winner renames afterwards. Each op is written before the next one is
      // dispatched, so the timestamps follow that order.
      const [loser, winner] = bWins ? [clientA, clientB] : [clientB, clientA];
      if (field === 'done') {
        await markTaskDone(loser, prefix);
      } else {
        await recordTaskTimeDelta(loser, prefix, '2026-07-13', tracked);
      }
      await flushWrites(loser);
      await onTask(loser, prefix, `${prefix} renamed on ${loser.clientName}`);
      await flushWrites(loser);
      await onTask(winner, prefix, `${prefix} renamed on ${winner.clientName}`);
      await flushWrites(winner);
      expect(await onTask(loser, prefix)).toEqual({
        title: `${prefix} renamed on ${loser.clientName}`,
        isDone: field === 'done',
        timeSpent: field === 'time' ? tracked : 0,
      });

      await sync(clientA);
      await sync(clientB);
      await sync(clientA);
      await sync(clientB);

      await expectConverged(clients, prefix, {
        title: `${prefix} renamed on ${winner.clientName}`,
        isDone: field === 'done',
        timeSpent: field === 'time' ? tracked : 0,
      });
    } finally {
      for (const client of clients) {
        await closeClient(client);
      }
    }
  };

  test('a done toggle on the other device survives a local win', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    await runCrossing({ browser, baseURL, testRunId }, 'done', true);
  });

  test('a done toggle on the resolving device survives a remote win', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    await runCrossing({ browser, baseURL, testRunId }, 'done', false);
  });

  test('time tracked on the other device survives a local win', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    await runCrossing({ browser, baseURL, testRunId }, 'time', true);
  });

  test('time tracked on the resolving device survives a remote win', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    await runCrossing({ browser, baseURL, testRunId }, 'time', false);
  });
});

test.describe('@supersync field patch when a rename falls between two edits (#12367)', () => {
  /**
   * A marks the task done, then B renames it, then A renames it again. A's
   * rename is the latest, so it wins the title, and A is the only device that
   * wrote `isDone`: both devices must end with A's title and the task done.
   *
   * The device that syncs second resolves the conflict:
   * - B meets A's two ops, one conflict each. Its rename beats the older done
   *   toggle but loses to A's rename, and it used to resolve each conflict
   *   alone: the first re-sent B's whole task, still undone, which then
   *   replaced A's done toggle on both devices (#12367).
   * - A meets B's rename, which both of its ops beat on their fields.
   */
  const runInterleaved = async (
    fixtures: Fixtures,
    firstToSync: 'A' | 'B',
  ): Promise<void> => {
    const prefix = `FieldPatch-between-${firstToSync}-${Date.now()}`;
    const clients: SimulatedE2EClient[] = [];

    try {
      const [clientA, clientB] = await setUpBothDevices(fixtures, prefix, clients);

      // Each op is written before the next one is dispatched, so the
      // timestamps follow this order.
      await markTaskDone(clientA, prefix);
      await flushWrites(clientA);
      await onTask(clientB, prefix, `${prefix} renamed on B`);
      await flushWrites(clientB);
      await onTask(clientA, prefix, `${prefix} renamed on A`);
      await flushWrites(clientA);
      expect(await onTask(clientA, prefix)).toEqual({
        title: `${prefix} renamed on A`,
        isDone: true,
        timeSpent: 0,
      });
      expect(await onTask(clientB, prefix)).toEqual({
        title: `${prefix} renamed on B`,
        isDone: false,
        timeSpent: 0,
      });

      const [first, second] =
        firstToSync === 'A' ? [clientA, clientB] : [clientB, clientA];
      await sync(first);
      await sync(second);
      await sync(first);
      await sync(second);

      await expectConverged(clients, prefix, {
        title: `${prefix} renamed on A`,
        isDone: true,
        timeSpent: 0,
      });
    } finally {
      for (const client of clients) {
        await closeClient(client);
      }
    }
  };

  test('a done toggle survives when the other device resolves the crossing', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    await runInterleaved({ browser, baseURL, testRunId }, 'A');
  });

  test('a done toggle survives when its own device resolves the crossing', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    await runInterleaved({ browser, baseURL, testRunId }, 'B');
  });
});
