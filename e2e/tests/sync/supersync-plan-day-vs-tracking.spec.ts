import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  getTaskElement,
  renameTask,
  startTimeTracking,
  stopTimeTracking,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { scheduleTaskViaDetailPanel } from '../../utils/schedule-task-helper';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { waitForAppReady, waitForMenuSettled } from '../../utils/waits';

/**
 * Planning a task for another day is an op of the PLANNER entity although it
 * writes the task's `dueDay`. Tracking an unscheduled task plans it for today
 * with a TASK op, and so do setting a time and clearing the plan. Made offline on
 * two devices, the two never met as a conflict: each device applied the other's
 * op last and the plans stayed swapped.
 */

interface TaskPlan {
  dueDay: string | null;
  dueWithTime: number | null;
  remindAt: number | null;
  timeSpent: number;
  plannerDays: string[];
}

const NO_PLAN: TaskPlan = {
  dueDay: null,
  dueWithTime: null,
  remindAt: null,
  timeSpent: 0,
  plannerDays: [],
};

const readPlan = (client: SimulatedE2EClient, title: string): Promise<TaskPlan> =>
  client.page.evaluate(
    (name) =>
      new Promise<TaskPlan>((resolve, reject) => {
        type Task = { id: string; title: string } & Partial<TaskPlan>;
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
            dueWithTime: task.dueWithTime ?? null,
            remindAt: task.remindAt ?? null,
            timeSpent: task.timeSpent ?? 0,
            plannerDays: Object.entries(state.planner.days)
              .filter(([, ids]) => ids.includes(task.id))
              .map(([day]) => day),
          });
        });
      }),
    title,
  );

/** A button in the date row of the task context menu, as a user plans a task. */
const pickDate = async (
  client: SimulatedE2EClient,
  title: string,
  button: 'Today' | 'Tomorrow' | 'Clear',
): Promise<void> => {
  const { dueDay } = await readPlan(client, title);
  const task = getTaskElement(client, title);
  // The Today list still shows the task while the Inbox opens.
  await expect(task).toHaveCount(1);
  await task.click({ button: 'right' });
  await waitForMenuSettled(client.page);
  await client.page
    .locator('.mat-mdc-menu-panel')
    .first()
    .getByRole('group', { name: 'Date' })
    .getByRole('button', { name: button, exact: true })
    .click();
  await expect.poll(async () => (await readPlan(client, title)).dueDay).not.toBe(dueDay);
};

/** Today at 23:58: an appointment with a reminder that does not fire meanwhile. */
const setTime = async (client: SimulatedE2EClient, title: string): Promise<void> => {
  const time = new Date().setHours(23, 58, 0, 0);
  await scheduleTaskViaDetailPanel(client.page, getTaskElement(client, title), time);
  await expect
    .poll(async () => (await readPlan(client, title)).dueWithTime)
    .not.toBeNull();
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

/** Signs a new device in to the account and syncs it. */
type Join = (name: string) => Promise<SimulatedE2EClient>;

/**
 * Two devices that both have the task and only sync when told to. `isPlanned`
 * puts the task in Today first; it has no day otherwise.
 */
const setUpDevices = async (
  join: Join,
  title: string,
  isPlanned: boolean,
): Promise<[SimulatedE2EClient, SimulatedE2EClient]> => {
  const planner = await join('A');
  // Added from the Inbox, so the task has no due day.
  await planner.workView.gotoInbox();
  await planner.workView.addTask(title);
  if (isPlanned) await pickDate(planner, title, 'Today');
  await planner.sync.syncAndWait();
  const other = await join('B');
  await other.workView.gotoInbox();
  await waitForTask(other.page, title);
  const before = await readPlan(planner, title);
  expect(before).toEqual({ ...NO_PLAN, dueDay: isPlanned ? before.dueDay : null });
  expect(await readPlan(other, title)).toEqual(before);
  for (const device of [planner, other]) {
    await device.page.evaluate(blockBackgroundSync);
  }
  return [planner, other];
};

/** Syncs in the given order until settled; all agree, also after a reload. */
const expectPlanEverywhere = async (
  devices: SimulatedE2EClient[],
  join: Join,
  title: string,
  expected: TaskPlan,
): Promise<void> => {
  for (let round = 0; round < 3; round++) {
    for (const device of devices) {
      await device.sync.syncAndWait();
    }
  }
  const all = [...devices, await join('C')];
  const plans = (): Promise<TaskPlan[]> =>
    Promise.all(all.map((device) => readPlan(device, title)));
  expect(await plans()).toEqual(all.map(() => expected));

  for (const device of devices) {
    await device.page.reload();
    await waitForAppReady(device.page, { ensureRoute: false });
  }
  expect(await plans()).toEqual(all.map(() => expected));
};

test.describe('@supersync a task planned for another day while another device', () => {
  const clients: SimulatedE2EClient[] = [];
  let join: Join;
  let title: string;

  test.beforeEach(async ({ browser, baseURL, testRunId }) => {
    test.setTimeout(300000);
    title = `PlanCrossing-${Date.now()}`;
    const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
    join = async (name) => {
      const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
      clients.push(client);
      await client.sync.setupSuperSync(syncConfig);
      await client.sync.syncAndWait();
      return client;
    };
  });

  test.afterEach(async () => {
    for (const client of clients.splice(0)) await closeClient(client);
  });

  const crossings = [
    { name: 'tracks it', cross: track },
    { name: 'sets a time', cross: setTime },
    {
      name: 'clears its plan',
      cross: (client: SimulatedE2EClient, name: string) =>
        pickDate(client, name, 'Clear'),
      isPlanned: true,
    },
  ];
  for (const { name, cross, isPlanned = false } of crossings) {
    for (const isPlanNewer of [true, false]) {
      for (const isPlanSyncedFirst of [true, false]) {
        test(`${name}: keeps the newest when the plan is ${isPlanNewer ? 'newer' : 'older'} and syncs ${isPlanSyncedFirst ? 'first' : 'second'}`, async () => {
          const [planner, other] = await setUpDevices(join, title, isPlanned);
          const acts = [
            (): Promise<void> => cross(other, title),
            (): Promise<void> => pickDate(planner, title, 'Tomorrow'),
          ];
          for (const act of isPlanNewer ? acts : acts.reverse()) {
            await act();
          }
          const planned = await readPlan(planner, title);
          const crossed = await readPlan(other, title);
          expect(planned.dueDay).not.toBe(crossed.dueDay);

          await expectPlanEverywhere(
            isPlanSyncedFirst ? [planner, other] : [other, planner],
            join,
            title,
            {
              ...(isPlanNewer ? planned : crossed),
              // Tracked on one of the two devices only, and kept in any order.
              timeSpent: crossed.timeSpent,
            },
          );
        });
      }
    }
  }

  // The rename makes the second op a conflict winner, which is stored on its own.
  // The plan before it must not be applied on top of it.
  for (const { name, change } of [
    {
      name: 'clears it again',
      change: (): Promise<void> => pickDate(clients[0], title, 'Clear'),
    },
    { name: 'sets a time', change: (): Promise<void> => setTime(clients[0], title) },
  ]) {
    test(`renames it: keeps the last change when the planning device ${name}`, async () => {
      const [planner, other] = await setUpDevices(join, title, false);
      await renameTask(other, title, `${title}-renamed`);
      await pickDate(planner, title, 'Tomorrow');
      await change();
      const changed = await readPlan(planner, title);
      expect(changed.dueDay).toBeNull();

      await expectPlanEverywhere([planner, other], join, title, changed);
    });
  }
});
