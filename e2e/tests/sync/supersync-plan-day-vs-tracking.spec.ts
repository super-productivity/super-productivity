import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  getTaskElement,
  startTimeTracking,
  stopTimeTracking,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * Planning a task for another day is an op of the PLANNER entity although it
 * writes the task's `dueDay`. Tracking an unscheduled task plans it for today
 * with a TASK op. Made offline on two devices, the two never met as a conflict:
 * each device applied the other's op last and the days stayed swapped.
 */

interface TaskPlan {
  dueDay: string | null;
  timeSpent: number;
  plannerDays: string[];
}

const readPlan = (client: SimulatedE2EClient, title: string): Promise<TaskPlan> =>
  client.page.evaluate(
    (name) =>
      new Promise<TaskPlan>((resolve, reject) => {
        type Task = { id: string; title: string; dueDay?: string; timeSpent?: number };
        type Root = {
          tasks: { entities: Record<string, Task> };
          planner: { days: Record<string, string[]> };
        };
        type StoreLike = {
          subscribe: (next: (state: Root) => void) => { unsubscribe: () => void };
        };
        const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
          .__e2eTestHelpers?.store;
        if (!store) {
          reject(new Error('E2E store helper is unavailable'));
          return;
        }
        const subscription = store.subscribe((state) => {
          window.setTimeout(() => subscription.unsubscribe());
          const task = Object.values(state.tasks.entities).find((t) =>
            t.title.includes(name),
          );
          if (!task) {
            reject(new Error('Task not found'));
            return;
          }
          resolve({
            dueDay: task.dueDay ?? null,
            timeSpent: task.timeSpent ?? 0,
            plannerDays: Object.entries(state.planner.days)
              .filter(([, ids]) => ids.includes(task.id))
              .map(([day]) => day),
          });
        });
      }),
    title,
  );

/** The task context menu's "Tomorrow" button, as a user plans a task. */
const planForTomorrow = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  await getTaskElement(client, title).click({ button: 'right' });
  await client.page
    .locator('.mat-mdc-menu-panel')
    .first()
    .getByRole('group', { name: 'Date' })
    .getByRole('button', { name: 'Tomorrow', exact: true })
    .click();
  await expect.poll(async () => (await readPlan(client, title)).dueDay).not.toBeNull();
};

/** The play button; "auto-add worked-on tasks to Today" (the default) plans it. */
const track = async (client: SimulatedE2EClient, title: string): Promise<void> => {
  await startTimeTracking(client, title);
  await expect
    .poll(async () => (await readPlan(client, title)).timeSpent, { timeout: 15000 })
    .toBeGreaterThanOrEqual(2000);
  await stopTimeTracking(client, title);
  await expect.poll(async () => (await readPlan(client, title)).dueDay).not.toBeNull();
};

test.describe('@supersync a task planned for another day while another device tracks it', () => {
  for (const isPlanNewer of [true, false]) {
    for (const isPlanSyncedFirst of [true, false]) {
      test(`agrees on the day when the plan is ${isPlanNewer ? 'newer' : 'older'} and syncs ${isPlanSyncedFirst ? 'first' : 'second'}`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(300000);
        const title = `PlanVsTrack-${Date.now()}`;
        const clients: SimulatedE2EClient[] = [];
        try {
          const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
          const join = async (name: string): Promise<SimulatedE2EClient> => {
            const client = await createSimulatedClient(
              browser,
              baseURL!,
              name,
              testRunId,
            );
            clients.push(client);
            await client.sync.setupSuperSync(syncConfig);
            return client;
          };

          const planner = await join('A');
          // Added from the Inbox, so the task has no due day.
          await planner.workView.gotoInbox();
          await planner.workView.addTask(title);
          await planner.sync.syncAndWait();
          const tracker = await join('B');
          await tracker.sync.syncAndWait();
          await tracker.workView.gotoInbox();
          await waitForTask(tracker.page, title);
          const devices = [planner, tracker];
          for (const device of devices) {
            expect(await readPlan(device, title)).toEqual({
              dueDay: null,
              timeSpent: 0,
              plannerDays: [],
            });
            await device.page.evaluate(blockBackgroundSync);
          }

          const acts = [
            (): Promise<void> => track(tracker, title),
            (): Promise<void> => planForTomorrow(planner, title),
          ];
          for (const act of isPlanNewer ? acts : acts.reverse()) {
            await act();
          }
          const planned = await readPlan(planner, title);
          const tracked = await readPlan(tracker, title);
          expect(planned.dueDay).not.toBe(tracked.dueDay);
          expect(planned.timeSpent).toBe(0);

          const order = isPlanSyncedFirst ? devices : [...devices].reverse();
          for (let round = 0; round < 3; round++) {
            for (const device of order) {
              await device.sync.syncAndWait();
            }
          }

          const fresh = await join('C');
          await fresh.sync.syncAndWait();
          const plans = async (): Promise<Record<string, TaskPlan>> => ({
            planner: await readPlan(planner, title),
            tracker: await readPlan(tracker, title),
            fresh: await readPlan(fresh, title),
          });
          const newest = isPlanNewer ? planned : tracked;
          const expected: TaskPlan = { ...newest, timeSpent: tracked.timeSpent };
          const everyone = { planner: expected, tracker: expected, fresh: expected };
          expect(await plans()).toEqual(everyone);

          for (const device of devices) {
            await device.page.reload();
            await waitForAppReady(device.page, { ensureRoute: false });
          }
          expect(await plans()).toEqual(everyone);
        } finally {
          for (const client of clients) {
            await closeClient(client);
          }
        }
      });
    }
  }
});
