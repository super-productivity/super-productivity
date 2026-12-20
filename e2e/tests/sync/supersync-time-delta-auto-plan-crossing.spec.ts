import type { Route } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  createProjectReliably,
  waitForTask,
  expectExactTaskTime,
  getTaskElement,
  getTaskTimeSpentFromState,
  getTaskTitleFromState,
  renameTask,
  startTimeTracking,
  stopTimeTracking,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { waitForAppReady } from '../../utils/waits';
import { serveReleasedClientAssets } from '../../utils/released-client-assets';

/**
 * #10378. Tracking time on an unscheduled task also plans it for today
 * (`planTasksForToday`, on by default via "auto-add worked-on tasks to Today").
 * That opaque op sat beside the `syncTimeSpent` delta, so two devices tracking
 * the same task concurrently fell to whole-entity LWW: the losing device's
 * delta was rejected and never uploaded (pending side lost), or its snapshot
 * overwrote the other device's delta (pending side won). Either way one
 * device's time was lost on every other device.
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
 * Fail on the dataset conflict dialog or an error instead of resolving it.
 * `whileSyncing` runs once the download has answered; with it, an upload
 * left pending by the cycle (rejected ops resolved for the next one) is also
 * accepted as settled.
 */
const sync = async (
  client: SimulatedE2EClient,
  whileSyncing?: () => Promise<void>,
): Promise<void> => {
  const downloaded = client.page.waitForResponse(
    (response) =>
      response.url().includes('/api/sync/ops') && response.request().method() === 'GET',
  );
  await client.sync.clickSyncBtn();
  expect((await downloaded).ok()).toBe(true);
  await whileSyncing?.();
  const outcome = async (): Promise<string> => {
    if (await client.sync.conflictDialog.isVisible()) return 'conflict-dialog';
    if (await client.sync.hasSyncError()) return 'error';
    const spinning = await client.sync.syncSpinner.isVisible();
    const checked = await client.sync.syncConfirmedIcon.isVisible();
    if (!spinning && whileSyncing) return 'in-sync';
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

/**
 * Syncs `client` with its first upload held at the network until `during`
 * has run, so `during` can upload a concurrent edit after this client's
 * download and before its upload reaches the server.
 */
const syncWithUploadHeld = async (
  client: SimulatedE2EClient,
  during: () => Promise<void>,
): Promise<void> => {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let markHeld = (): void => undefined;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  let isFirstUpload = true;
  const handler = async (route: Route): Promise<void> => {
    if (isFirstUpload && route.request().method() === 'POST') {
      isFirstUpload = false;
      markHeld();
      await released;
    }
    await route.continue();
  };
  await client.page.route('**/api/sync/ops*', handler);
  try {
    await sync(client, async () => {
      await held;
      await during();
      release();
    });
  } finally {
    release();
    await client.page.unroute('**/api/sync/ops*', handler);
  }
};

type TaskStep =
  | 'read'
  | 'unschedule'
  | 'start'
  | 'stop'
  | { moveTo: string }
  | { changes: { title?: string; isDone?: boolean; timeEstimate?: number } };

interface TaskView {
  id: string;
  dueDay: string | null;
  timeEstimate: number;
  /** The titles of the projects whose task lists contain the task. */
  listedIn: string[];
}

/**
 * Dispatches one real action through the store and returns the task's id,
 * `dueDay`, estimate and projects afterwards. 'start'/'stop' run the app's own
 * tracking: the timer ticks, the auto-plan effect and the delta flush all happen
 * as for a user. `moveTo` names the target project of `TaskService.moveToProject`.
 */
const onTask = async (
  client: SimulatedE2EClient,
  taskName: string,
  step: TaskStep,
): Promise<TaskView> =>
  client.page.evaluate(
    async ({ name, taskStep }) => {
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
      type Entity = Record<string, unknown>;
      const read = (): Promise<{ task: Entity; projects: Entity[] }> =>
        new Promise((resolve, reject) => {
          const ref: { current?: Subscription } = {};
          ref.current = store.subscribe((state) => {
            window.setTimeout(() => ref.current?.unsubscribe());
            const root = state as Record<string, { entities?: Record<string, unknown> }>;
            const entitiesOf = (slice?: {
              entities?: Record<string, unknown>;
            }): Entity[] =>
              Object.values(slice?.entities ?? {}).filter(
                (value): value is Entity => typeof value === 'object' && value !== null,
              );
            const task = entitiesOf(root.tasks ?? root.task).find((value) =>
              String(value.title).includes(name),
            );
            if (task) {
              resolve({ task, projects: entitiesOf(root.projects ?? root.project) });
            } else {
              reject(new Error(`Task not found: ${name}`));
            }
          });
        });
      const { task, projects } = await read();
      if (typeof taskStep === 'object' && 'moveTo' in taskStep) {
        const target = projects.find((project) => project.title === taskStep.moveTo);
        if (!target) {
          throw new Error(`Project not found: ${taskStep.moveTo}`);
        }
        store.dispatch({
          type: '[Task Shared] moveToOtherProject',
          task: { ...task, subTasks: [] },
          targetProjectId: target.id,
          meta: {
            isPersistent: true,
            entityType: 'TASK',
            entityId: task.id,
            opType: 'UPD',
          },
        });
      } else if (taskStep === 'unschedule') {
        store.dispatch({
          type: '[Task Shared] unscheduleTask',
          id: task.id,
          isSkipToast: true,
          meta: {
            isPersistent: true,
            entityType: 'TASK',
            entityId: task.id,
            opType: 'UPD',
          },
        });
      } else if (taskStep === 'start') {
        store.dispatch({ type: '[Task] SetCurrentTask', id: task.id });
      } else if (taskStep === 'stop') {
        store.dispatch({ type: '[Task] UnsetCurrentTask' });
      } else if (typeof taskStep === 'object') {
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: task.id, changes: taskStep.changes },
          meta: {
            isPersistent: true,
            entityType: 'TASK',
            entityId: task.id,
            opType: 'UPD',
          },
        });
      }
      const current = await read();
      return {
        id: String(current.task.id),
        dueDay: (current.task.dueDay as string | undefined) ?? null,
        timeEstimate: Number(current.task.timeEstimate),
        listedIn: current.projects
          .filter((project) =>
            [project.taskIds, project.backlogTaskIds].some(
              (ids) => Array.isArray(ids) && ids.includes(current.task.id),
            ),
          )
          .map((project) => String(project.title)),
      };
    },
    { name: taskName, taskStep: step },
  );

/** Tracks the task for a few timer ticks and returns the time it added. */
const track = async (client: SimulatedE2EClient, taskName: string): Promise<number> => {
  const before = (await getTaskTimeSpentFromState(client, taskName)) ?? 0;
  await onTask(client, taskName, 'start');
  await expect
    .poll(
      async () => ((await getTaskTimeSpentFromState(client, taskName)) ?? 0) - before,
      {
        timeout: 15000,
      },
    )
    .toBeGreaterThanOrEqual(2000);
  await onTask(client, taskName, 'stop');
  // Auto-add to Today (the default) planned the unscheduled task.
  await expect
    .poll(async () => (await onTask(client, taskName, 'read')).dueDay)
    .not.toBeNull();
  const added = ((await getTaskTimeSpentFromState(client, taskName)) ?? 0) - before;
  expect(added).toBeGreaterThan(0);
  return added;
};

test.describe('@supersync time tracked concurrently on an unscheduled task (#10378)', () => {
  // 'pending loses': B tracks first, A later and uploads first, so on B the
  // remote side wins and B's own delta must still upload.
  // 'pending wins': A tracks first and uploads first, B tracks later, so on B
  // the local side wins and its snapshot must still count A's delta.
  // 'no-pending crossing': B tracks first and downloads, A tracks later and
  // uploads before B's upload arrives. The server accepts B's delta beside
  // A's ops, so A meets it with its own auto-plan and delta already synced.
  // There A's later side won whole-task LWW and its snapshot dropped B's time.
  for (const direction of [
    'pending loses',
    'pending wins',
    'no-pending crossing',
  ] as const) {
    test(`both devices' time survives when the ${direction}, also after a restart`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);

      const taskName = `AutoPlanTracking-${direction.replaceAll(' ', '-')}-${Date.now()}`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(clientA);
        await clientA.sync.setupSuperSync(syncConfig);
        await clientA.workView.addTask(taskName);
        await waitForTask(clientA.page, taskName);
        await onTask(clientA, taskName, 'unschedule');
        await expect
          .poll(async () => (await onTask(clientA, taskName, 'read')).dueDay)
          .toBeNull();
        await clientA.sync.syncAndWait();

        const clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
        clients.push(clientB);
        const clientC = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
        clients.push(clientC);
        for (const client of [clientB, clientC]) {
          await client.sync.setupSuperSync(syncConfig);
          await client.sync.syncAndWait();
          await expect
            .poll(async () => (await onTask(client, taskName, 'read')).dueDay)
            .toBeNull();
          await expectExactTaskTime(client, taskName, 0);
        }
        for (const client of clients) {
          await blockBackgroundSync(client);
        }

        let trackedA = 0;
        let trackedB: number;
        if (direction === 'pending loses') {
          trackedB = await track(clientB, taskName);
          trackedA = await track(clientA, taskName);
        } else if (direction === 'pending wins') {
          trackedA = await track(clientA, taskName);
          trackedB = await track(clientB, taskName);
        } else {
          trackedB = await track(clientB, taskName);
          await syncWithUploadHeld(clientB, async () => {
            trackedA = await track(clientA, taskName);
            await sync(clientA);
          });
        }
        if (direction !== 'no-pending crossing') {
          await sync(clientA);
          await sync(clientB);
        }
        for (let round = 0; round < 2; round++) {
          for (const client of clients) {
            await sync(client);
          }
        }

        // Exactly the sum: a lost delta shows less, a double count more.
        const expected = trackedA + trackedB;
        const expectConverged = async (): Promise<void> => {
          for (const client of clients) {
            await expectExactTaskTime(client, taskName, expected);
          }
          const dueDays = await Promise.all(
            clients.map(
              async (client) => (await onTask(client, taskName, 'read')).dueDay,
            ),
          );
          expect(new Set(dueDays).size).toBe(1);
          expect(dueDays[0]).not.toBeNull();
        };
        await expectConverged();

        // Replay from the persisted op log must reach the same state, and
        // nothing may upload again: a re-sent copy would count time twice.
        for (const client of clients) {
          await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
          await waitForAppReady(client.page);
          await waitForTask(client.page, taskName);
          await blockBackgroundSync(client);
        }
        await expectConverged();
        for (const client of clients) {
          await sync(client);
        }
        await expectConverged();

        const clientD = await createSimulatedClient(browser, baseURL!, 'D', testRunId);
        clients.push(clientD);
        await clientD.sync.setupSuperSync(syncConfig);
        await clientD.sync.syncAndWait();
        await waitForTask(clientD.page, taskName);
        await expectConverged();
      } finally {
        for (const client of clients) {
          await closeClient(client);
        }
      }
    });
  }
});

/**
 * #12609. One of the two trackers also renames the task. Both auto-plans write
 * the due day, so the devices conflict. When the renamer's side lost, its
 * rename stayed on that device: every other device kept the old title for good.
 */
test.describe('@supersync rename beside time tracked concurrently on an unscheduled task (#12609)', () => {
  for (const [isRenamerNewer, isRenamerFirst] of [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const order = `renamer tracks ${isRenamerNewer ? 'last' : 'first'} and syncs ${isRenamerFirst ? 'first' : 'last'}`;
    test(`the new title and both times reach every device when the ${order}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);

      const taskName = `RenameBesideTrackers-${Date.now()}`;
      const renamed = `${taskName}-renamed`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const renamer = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(renamer);
        await renamer.sync.setupSuperSync(syncConfig);
        await renamer.workView.addTask(taskName);
        await waitForTask(renamer.page, taskName);
        await onTask(renamer, taskName, 'unschedule');
        await expect
          .poll(async () => (await onTask(renamer, taskName, 'read')).dueDay)
          .toBeNull();
        await renamer.sync.syncAndWait();

        const tracker = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
        clients.push(tracker);
        await tracker.sync.setupSuperSync(syncConfig);
        await tracker.sync.syncAndWait();
        await expect
          .poll(async () => (await onTask(tracker, taskName, 'read')).dueDay)
          .toBeNull();
        for (const client of clients) {
          await blockBackgroundSync(client);
        }

        // The unscheduled task is listed in the Inbox project.
        await renamer.page.goto('/#/project/INBOX_PROJECT/tasks');
        await waitForTask(renamer.page, taskName);
        let expectedTime = isRenamerNewer ? await track(tracker, taskName) : 0;
        await renameTask(renamer, taskName, renamed);
        expectedTime += await track(renamer, taskName);
        if (!isRenamerNewer) expectedTime += await track(tracker, taskName);

        for (const client of isRenamerFirst ? [renamer, tracker] : [tracker, renamer]) {
          await sync(client);
        }
        for (let round = 0; round < 2; round++) {
          for (const client of clients) {
            await sync(client);
          }
        }

        const expectConverged = async (): Promise<void> => {
          for (const client of clients) {
            await expectExactTaskTime(client, taskName, expectedTime);
            expect(await getTaskTitleFromState(client, taskName)).toBe(renamed);
            expect((await onTask(client, taskName, 'read')).dueDay).not.toBeNull();
          }
        };
        await expectConverged();

        for (const client of clients) {
          await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
          await waitForAppReady(client.page, { ensureRoute: false });
          await waitForTask(client.page, taskName);
          await blockBackgroundSync(client);
          await sync(client);
        }
        const fresh = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
        clients.push(fresh);
        await fresh.sync.setupSuperSync(syncConfig);
        await fresh.sync.syncAndWait();
        await waitForTask(fresh.page, taskName);
        await expectConverged();
      } finally {
        for (const client of clients) {
          await closeClient(client);
        }
      }
    });
  }
});

/**
 * One device moves an unscheduled task to another project while the other starts
 * the timer on it, which also plans it for today. The plan and the move write
 * different fields, but met in whole-entity LWW: a later move dropped the due
 * day, for good, and a later plan undid the move on every device.
 */
test.describe('@supersync project move beside time tracked on an unscheduled task', () => {
  for (const [isMoveNewer, isMoverFirst] of [
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const order = `move is ${isMoveNewer ? 'newer' : 'older'} and the mover syncs ${isMoverFirst ? 'first' : 'last'}`;
    test(`the project, the due day and the time reach every device when the ${order}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);

      const taskName = `MoveBesideTracker-${Date.now()}`;
      const target = `Target-${taskName}`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const mover = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(mover);
        await mover.sync.setupSuperSync(syncConfig);
        await mover.workView.addTask(taskName);
        await waitForTask(mover.page, taskName);
        await createProjectReliably(mover.page, target);
        await onTask(mover, taskName, 'unschedule');
        await expect
          .poll(async () => (await onTask(mover, taskName, 'read')).dueDay)
          .toBeNull();
        await mover.sync.syncAndWait();

        const tracker = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
        clients.push(tracker);
        await tracker.sync.setupSuperSync(syncConfig);
        await tracker.sync.syncAndWait();
        const start = await onTask(mover, taskName, 'read');
        expect(start.listedIn).toHaveLength(1);
        expect(start.listedIn).not.toEqual([target]);
        await expect.poll(() => onTask(tracker, taskName, 'read')).toEqual(start);
        for (const client of clients) {
          await blockBackgroundSync(client);
        }

        if (!isMoveNewer) await onTask(mover, taskName, { moveTo: target });
        const expectedTime = await track(tracker, taskName);
        const { dueDay } = await onTask(tracker, taskName, 'read');
        if (isMoveNewer) await onTask(mover, taskName, { moveTo: target });
        const moved = { ...start, listedIn: [target] };
        expect(await onTask(mover, taskName, 'read')).toEqual(moved);

        for (const client of isMoverFirst ? [mover, tracker] : [tracker, mover]) {
          await sync(client);
        }
        for (let round = 0; round < 2; round++) {
          for (const client of clients) {
            await sync(client);
          }
        }

        const expectConverged = async (): Promise<void> => {
          const views = (): Promise<TaskView[]> =>
            Promise.all(clients.map((client) => onTask(client, taskName, 'read')));
          // All devices in one assertion, so a failure shows the divergence.
          await expect
            .poll(views, { timeout: 30000 })
            .toEqual(clients.map(() => ({ ...moved, dueDay })));
          for (const client of clients) {
            await expectExactTaskTime(client, taskName, expectedTime);
          }
        };
        await expectConverged();

        // A restart replays each device's own log.
        for (const client of clients) {
          await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
          await waitForAppReady(client.page, { ensureRoute: false });
          await blockBackgroundSync(client);
          await sync(client);
        }
        const fresh = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
        clients.push(fresh);
        await fresh.sync.setupSuperSync(syncConfig);
        await fresh.sync.syncAndWait();
        await expectConverged();
      } finally {
        for (const client of clients) {
          await closeClient(client);
        }
      }
    });
  }
});

/**
 * Last case of #12609: the task is a subtask. The auto-plans conflict, and the
 * winning side may upload the subtask as an LWW row with both times or its done
 * state. Receivers wrote the subtask but not its parent's stored totals, so the
 * parent showed the full time only on the device that had won.
 */
test.describe('@supersync parent totals of a subtask tracked on two devices (#12609)', () => {
  const ESTIMATE = 20 * 60 * 1000;
  const orders = [
    { other: 'tracks it last', isRenamerFirst: true },
    { other: 'tracks it last', isRenamerFirst: false },
    { other: 'tracks it first', isRenamerFirst: true },
    { other: 'tracks it first', isRenamerFirst: false },
    { other: 'completes it last', isRenamerFirst: true },
    { other: 'completes it last', isRenamerFirst: false },
  ];
  for (const { other, isRenamerFirst } of orders) {
    test(`every device has the same parent totals when one tracks and renames a subtask, the other ${other} and syncs ${isRenamerFirst ? 'last' : 'first'}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);

      const parentName = `ParentTotals-${Date.now()}`;
      const subTaskName = `TrackedSub-${Date.now()}`;
      const siblingName = `SiblingSub-${Date.now()}`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const renamer = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(renamer);
        await renamer.sync.setupSuperSync(syncConfig);
        await renamer.workView.addTask(parentName);
        await waitForTask(renamer.page, parentName);
        await onTask(renamer, parentName, 'unschedule');
        await expect
          .poll(async () => (await onTask(renamer, parentName, 'read')).dueDay)
          .toBeNull();
        // The unscheduled parent is listed in the Inbox project.
        await renamer.page.goto('/#/project/INBOX_PROJECT/tasks');
        await waitForTask(renamer.page, parentName);
        for (const name of [subTaskName, siblingName]) {
          await renamer.workView.addSubTask(
            getTaskElement(renamer, parentName).first(),
            name,
          );
          await waitForTask(renamer.page, name);
          await onTask(renamer, name, { changes: { timeEstimate: ESTIMATE } });
          expect((await onTask(renamer, name, 'read')).dueDay).toBeNull();
        }
        await renamer.sync.syncAndWait();

        const second = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
        clients.push(second);
        await second.sync.setupSuperSync(syncConfig);
        await second.sync.syncAndWait();
        await expectExactTaskTime(second, subTaskName, 0);
        for (const client of clients) {
          await blockBackgroundSync(client);
        }

        const isCompleted = other === 'completes it last';
        let expectedTime =
          other === 'tracks it first' ? await track(second, subTaskName) : 0;
        expectedTime += await track(renamer, subTaskName);
        await onTask(renamer, subTaskName, {
          changes: { title: `${subTaskName}-renamed` },
        });
        if (other === 'tracks it last') expectedTime += await track(second, subTaskName);
        if (isCompleted) {
          await onTask(second, subTaskName, { changes: { isDone: true } });
        }

        for (const client of isRenamerFirst ? [renamer, second] : [second, renamer]) {
          await sync(client);
        }
        for (let round = 0; round < 2; round++) {
          for (const client of clients) {
            await sync(client);
          }
        }

        const expectConverged = async (): Promise<void> => {
          for (const client of clients) {
            await expectExactTaskTime(client, subTaskName, expectedTime);
            await expectExactTaskTime(client, parentName, expectedTime);
            if (isCompleted) {
              // A completed subtask has no time left, so only its sibling counts.
              const { timeEstimate } = await onTask(client, parentName, 'read');
              expect(timeEstimate).toBe(ESTIMATE);
            }
          }
        };
        await expectConverged();

        // Replaying the op log, here and on a fresh device, reaches the same totals.
        for (const client of clients) {
          await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
          await waitForAppReady(client.page, { ensureRoute: false });
          await blockBackgroundSync(client);
        }
        const fresh = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
        clients.push(fresh);
        await fresh.sync.setupSuperSync(syncConfig);
        await fresh.sync.syncAndWait();
        await expectConverged();
      } finally {
        for (const client of clients) {
          await closeClient(client);
        }
      }
    });
  }
});

/**
 * The time a released device's own `syncTimeSpent` ops booked on the task,
 * read from its op log: v19.1.0 exposes no store helper.
 */
const ownTrackedTime = async (
  client: SimulatedE2EClient,
  taskId: string,
): Promise<number> =>
  client.page.evaluate(
    (id) =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('SUP_OPS');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const all = request.result
            .transaction('ops', 'readonly')
            .objectStore('ops')
            .getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            let sum = 0;
            for (const entry of all.result as {
              source?: string;
              op?: { a?: string; d?: string; p?: Record<string, unknown> };
            }[]) {
              const { op } = entry;
              if (entry.source !== 'local' || op?.a !== 'KT' || op.d !== id) continue;
              const args = (op.p?.actionPayload ?? op.p) as { duration?: unknown };
              sum += typeof args.duration === 'number' ? args.duration : 0;
            }
            resolve(sum);
          };
        };
      }),
    taskId,
  );

/**
 * A released (v19.1.0) device tracks the same task through its real UI and
 * uploads first; the current device resolves in either direction. Receivers
 * see only `syncTimeSpent` deltas and an LWW snapshot, shapes v19.1.0 applies.
 */
test.describe('@supersync released time tracked concurrently on an unscheduled task (#10378)', () => {
  test.describe.configure({ mode: 'serial' });
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    // A free port: other released suites may serve their bundle concurrently.
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  for (const direction of ['pending loses', 'pending wins'] as const) {
    test(`a released tracker's and the current device's time both survive when the current ${direction}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);

      const taskName = `ReleasedAutoPlan-${direction.replace(' ', '-')}-${Date.now()}`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const current = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(current);
        await current.sync.setupSuperSync(syncConfig);
        await current.workView.addTask(taskName);
        await waitForTask(current.page, taskName);
        const { id: taskId } = await onTask(current, taskName, 'unschedule');
        await expect
          .poll(async () => (await onTask(current, taskName, 'read')).dueDay)
          .toBeNull();
        await current.sync.syncAndWait();

        const released = await createSimulatedClient(
          browser,
          assets.url,
          'Released',
          testRunId,
          { serviceWorkers: 'block' },
        );
        clients.push(released);
        await released.sync.setupSuperSync(syncConfig);
        await released.sync.syncAndWait();
        for (const client of clients) {
          await blockBackgroundSync(client);
        }
        // The unscheduled task is listed in the Inbox project.
        await released.page.goto(`${assets.url}/#/project/INBOX_PROJECT/tasks`);
        await waitForTask(released.page, taskName);
        const trackReleased = async (): Promise<void> => {
          await startTimeTracking(released, taskName);
          // Tracking needs elapsed time; the delta op is written when it stops.
          await released.page.waitForTimeout(2500);
          await stopTimeTracking(released, taskName);
          await expect
            .poll(() => ownTrackedTime(released, taskId), { timeout: 15000 })
            .toBeGreaterThan(0);
        };

        let trackedCurrent: number;
        if (direction === 'pending loses') {
          // The released device tracks later, so its side wins on the current one.
          trackedCurrent = await track(current, taskName);
          await trackReleased();
          await sync(released);
          await sync(current);
        } else {
          await trackReleased();
          await sync(released);
          trackedCurrent = await track(current, taskName);
          await sync(current);
        }
        for (let round = 0; round < 2; round++) {
          for (const client of clients) {
            await sync(client);
          }
        }
        const expected = trackedCurrent + (await ownTrackedTime(released, taskId));

        await expectExactTaskTime(current, taskName, expected);
        await current.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await waitForAppReady(current.page);
        await waitForTask(current.page, taskName);
        await expectExactTaskTime(current, taskName, expected);

        // What the released device received: a fresh device reads the same
        // server stream, and the released device's own replay reaches it too.
        const fresh = await createSimulatedClient(browser, baseURL!, 'D', testRunId);
        clients.push(fresh);
        await fresh.sync.setupSuperSync(syncConfig);
        await fresh.sync.syncAndWait();
        await waitForTask(fresh.page, taskName);
        await expectExactTaskTime(fresh, taskName, expected);
        await released.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await waitForAppReady(released.page, { ensureRoute: false });
        await waitForTask(released.page, taskName);
        await expectExactTaskTime(released, taskName, expected);
      } finally {
        for (const client of clients) {
          await closeClient(client);
        }
      }
    });
  }
});
