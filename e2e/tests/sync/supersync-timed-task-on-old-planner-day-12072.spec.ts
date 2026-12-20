import type { Page } from '@playwright/test';
import { cssSelectors } from '../../constants/selectors';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  getTaskElement,
  renameTask,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { fillTimeInput } from '../../utils/time-input-helper';
import { flushPendingWrites, waitForAppReady } from '../../utils/waits';

/**
 * #12072. A task planned for tomorrow is renamed on one offline device and later
 * given a time on another day on a second one. The renaming device takes over the
 * new time but keeps the task in the planner list of the old day. When that day
 * started, it planned the task again and erased its time and reminder everywhere.
 */

const PLANNED_DAY = '2026-06-16';
const APPOINTMENT = '2026-06-20T10:00:00';

interface TaskSchedule {
  dueDay: string | null;
  dueWithTime: number | null;
  remindAt: number | null;
}

const readSchedule = (
  { page }: SimulatedE2EClient,
  title: string,
): Promise<TaskSchedule> =>
  page.evaluate(
    (name) =>
      new Promise<TaskSchedule>((resolve, reject) => {
        type Task = { title: string } & Partial<TaskSchedule>;
        type Root = { tasks: { entities: Record<string, Task> } };
        type StoreLike = {
          subscribe: (next: (state: Root) => void) => { unsubscribe: () => void };
        };
        const { store } = (
          window as unknown as { __e2eTestHelpers: { store: StoreLike } }
        ).__e2eTestHelpers;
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
          });
        });
      }),
    title,
  );

/** The task context menu's "Tomorrow" button. */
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
  await expect
    .poll(async () => (await readSchedule(client, title)).dueDay)
    .toBe(PLANNED_DAY);
};

/** The schedule dialog, with its default reminder at the start time. */
const scheduleAppointment = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  const task = getTaskElement(client, title);
  await task.focus();
  await expect(task).toBeFocused();
  await client.page.keyboard.press('s');
  const dialog = client.page.locator(cssSelectors.DIALOG_SCHEDULE_TASK);
  await dialog
    .locator('.mat-calendar-body-cell:not(.mat-calendar-body-disabled)')
    .filter({ hasText: /^\s*20\s*$/ })
    .click();
  await fillTimeInput(client.page, new Date(APPOINTMENT));
  await dialog.locator('[data-test-id="schedule-submit-btn"]').click();
  await dialog.waitFor({ state: 'hidden' });
};

/**
 * Turns off reminder popups; the task keeps its reminder time. The reminder worker
 * ignores the page's fake clock, so the appointment would be overdue by the real
 * one and the popup would cover the sync button.
 */
const disableReminderPopups = (page: Page): Promise<void> =>
  page.evaluate(() => {
    type StoreLike = { dispatch: (action: unknown) => void };
    const { store } = (window as unknown as { __e2eTestHelpers: { store: StoreLike } })
      .__e2eTestHelpers;
    store.dispatch({
      type: '[Global Config] Update Global Config Section',
      sectionKey: 'reminder',
      sectionCfg: { disableReminders: true },
      isSkipSnack: true,
      meta: {
        isPersistent: true,
        entityType: 'GLOBAL_CONFIG',
        entityId: 'reminder',
        opType: 'UPD',
      },
    });
  });

/** Runs `start` and waits until the app has planned the tasks due on its new day. */
const startDay = async (page: Page, start: () => Promise<unknown>): Promise<void> => {
  const dueTasksPlanned = page.waitForEvent('console', {
    predicate: (message) =>
      message.text().includes('[AddTasksForTomorrow] addAllDueToday repeat configs'),
    timeout: 30000,
  });
  await start();
  await dueTasksPlanned;
  await flushPendingWrites(page);
};

test.describe('@supersync #12072 timed task on its old planner day', () => {
  for (const isRenameSyncedFirst of [true, false]) {
    test(`keeps its time and reminder when the old day starts and the rename syncs ${isRenameSyncedFirst ? 'first' : 'second'}`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(300000);
      const title = `OldPlannerDay-${Date.now()}`;
      const clients: SimulatedE2EClient[] = [];
      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const join = async (name: string, now: string): Promise<SimulatedE2EClient> => {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          // The clock keeps running: a frozen one wedges RxJS debounceTime.
          await client.page.clock.setSystemTime(new Date(now));
          await client.page.reload();
          await client.workView.waitForTaskList();
          await client.sync.setupSuperSync(syncConfig);
          await client.sync.syncAndWait();
          return client;
        };

        const scheduler = await join('A', '2026-06-15T15:00:00');
        // Synced, so the devices that join later get it too.
        await disableReminderPopups(scheduler.page);
        await scheduler.workView.gotoInbox();
        await scheduler.workView.addTask(title);
        await planForTomorrow(scheduler, title);
        await scheduler.sync.syncAndWait();
        const renamer = await join('B', '2026-06-15T15:10:00');
        await renamer.workView.gotoInbox();
        await waitForTask(renamer.page, title);
        const planned = { dueDay: PLANNED_DAY, dueWithTime: null, remindAt: null };
        expect(await readSchedule(renamer, title)).toEqual(planned);

        const devices = [renamer, scheduler];
        for (const { page } of devices) await page.evaluate(blockBackgroundSync);
        await renameTask(renamer, title, `${title}-renamed`);
        // Later than the rename, whatever the two clocks say.
        await scheduler.page.clock.setSystemTime(new Date('2026-06-15T15:30:00'));
        await scheduleAppointment(scheduler, title);
        const at = await scheduler.page.evaluate(
          (d) => new Date(d).getTime(),
          APPOINTMENT,
        );
        const timed: TaskSchedule = { dueDay: null, dueWithTime: at, remindAt: at };
        await expect.poll(() => readSchedule(scheduler, title)).toEqual(timed);
        expect(await readSchedule(renamer, title)).toEqual(planned);

        const syncAll = async (): Promise<void> => {
          const order = isRenameSyncedFirst ? devices : [...devices].reverse();
          for (let round = 0; round < 3; round++) {
            for (const device of order) await device.sync.syncAndWait();
          }
        };
        const schedules = async (): Promise<TaskSchedule[]> =>
          Promise.all(clients.map((client) => readSchedule(client, title)));
        await syncAll();
        expect(await schedules()).toEqual([timed, timed]);

        await startDay(renamer.page, async () => {
          await renamer.page.clock.setSystemTime(new Date(`${PLANNED_DAY}T08:00:00`));
          await renamer.page.evaluate(() => window.dispatchEvent(new Event('focus')));
        });
        await syncAll();
        expect(await schedules()).toEqual([timed, timed]);

        const reinstalled = await join('C', `${PLANNED_DAY}T09:00:00`);
        for (const { page } of [reinstalled, renamer]) {
          await startDay(page, async () => {
            await page.reload();
            await waitForAppReady(page, { ensureRoute: false });
          });
        }
        await syncAll();
        expect(await schedules()).toEqual([timed, timed, timed]);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
