import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
  type WebDavConfig,
} from '../../utils/sync-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * #11883 on a file-based provider: the desktop completes a task, the phone
 * adds the same task to Today, neither has synced, and the desktop syncs
 * first. Done older: the phone's Today plan won whole-entity and its snapshot
 * undid the done on every device. Done newer: the plan lost and stayed on the
 * phone only. Both edits must reach every device in both orders, also after a
 * restart. #12050: also when the task has a reminder, whose done also
 * dismisses it as its own op (TaskReminderEffects.unscheduleDoneTask$), and
 * when the phone renames the task after adding it to Today, or starts the
 * timer on it instead, which adds it to Today beside its tracked time.
 */
interface Client {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

interface TaskView {
  isDone: boolean;
  dueDay: string | null;
  hasReminder: boolean;
  isRenamed: boolean;
  timeSpent: number;
}

type StoreLike = {
  subscribe: (next: (state: unknown) => void) => { unsubscribe: () => void };
  dispatch: (action: unknown) => void;
};

type Reminder = 'none' | 'remindAt' | 'deadlineRemindAt';

type Step =
  | 'read'
  | 'unschedule'
  | 'done'
  | 'planForToday'
  | 'rename'
  | 'track'
  | Reminder;

/** What the phone does to the unscheduled task while the desktop marks it done. */
type PhoneSide = 'plan' | 'planThenRename' | 'track';

const RENAMED = 'renamed on phone';
const TRACKED_MS = 3000;

/**
 * Optionally dispatches the action the app dispatches for `step` (unschedule,
 * mark done, add to Today, rename, track time, set a reminder two days ahead),
 * then returns the task's done flag, day, reminder, rename and time spent.
 */
const onTask = async (page: Page, id: string, step: Step): Promise<TaskView> =>
  page.evaluate(
    async ({ taskId, taskStep, renamed, trackedMs }) => {
      const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
        .__e2eTestHelpers?.store;
      if (!store) throw new Error('E2E store helper is unavailable');
      const meta = { isPersistent: true, entityType: 'TASK', opType: 'UPD' };
      const now = new Date();
      const dayStr = (d: Date): string =>
        [
          d.getFullYear(),
          String(d.getMonth() + 1).padStart(2, '0'),
          String(d.getDate()).padStart(2, '0'),
        ].join('-');
      const today = dayStr(now);
      const readTask = (): Promise<Record<string, unknown>> =>
        new Promise((resolve, reject) => {
          const ref: { current?: { unsubscribe: () => void } } = {};
          ref.current = store.subscribe((state) => {
            window.setTimeout(() => ref.current?.unsubscribe());
            const root = state as Record<string, { entities?: Record<string, unknown> }>;
            const found = (root.tasks ?? root.task)?.entities?.[taskId];
            if (found) resolve(found as Record<string, unknown>);
            else reject(new Error(`Task not found: ${taskId}`));
          });
        });
      const twoDaysMs = 2 * 24 * 60 * 60 * 1000;
      const inTwoDays = now.getTime() + twoDaysMs;
      if (taskStep === 'remindAt') {
        // The schedule dialog with a reminder
        store.dispatch({
          type: '[Task Shared] scheduleTaskWithTime',
          task: await readTask(),
          dueWithTime: inTwoDays,
          remindAt: inTwoDays,
          isMoveToBacklog: false,
          meta: { ...meta, entityId: taskId },
        });
      } else if (taskStep === 'deadlineRemindAt') {
        // The deadline dialog with a reminder
        store.dispatch({
          type: '[Task Shared] setDeadline',
          taskId,
          deadlineDay: dayStr(new Date(inTwoDays)),
          deadlineRemindAt: inTwoDays,
          meta: { ...meta, entityId: taskId },
        });
      } else if (taskStep === 'unschedule') {
        store.dispatch({
          type: '[Task Shared] unscheduleTask',
          id: taskId,
          isSkipToast: true,
          meta: { ...meta, entityId: taskId },
        });
      } else if (taskStep === 'done') {
        // TaskService.setDone
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: taskId, changes: { isDone: true } },
          meta: { ...meta, entityId: taskId },
        });
      } else if (taskStep === 'track') {
        // TaskService's tick: the local add, whose effect plans an unscheduled
        // task for today (autoAddTodayTagOnTracking), then the flushed delta.
        store.dispatch({
          type: '[TimeTracking] Add time spent',
          task: await readTask(),
          date: today,
          duration: trackedMs,
          isFromTrackingReminder: false,
        });
        store.dispatch({
          type: '[TimeTracking] Sync time spent',
          taskId,
          date: today,
          duration: trackedMs,
          meta: { ...meta, entityId: taskId },
        });
      } else if (taskStep === 'rename') {
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: taskId, changes: { title: renamed } },
          meta: { ...meta, entityId: taskId },
        });
      } else if (taskStep === 'planForToday') {
        // TaskService.addToToday
        store.dispatch({
          type: '[Task Shared] planTasksForToday',
          taskIds: [taskId],
          today,
          startOfNextDayDiffMs: 0,
          meta: { ...meta, entityIds: [taskId], isBulk: true },
        });
      }
      const task = await readTask();
      return {
        isDone: task.isDone === true,
        dueDay: typeof task.dueDay === 'string' ? task.dueDay : null,
        hasReminder: task.remindAt != null || task.deadlineRemindAt != null,
        isRenamed: task.title === renamed,
        timeSpent: typeof task.timeSpent === 'number' ? task.timeSpent : 0,
      };
    },
    { taskId: id, taskStep: step, renamed: RENAMED, trackedMs: TRACKED_MS },
  );

/** The id of the task whose title contains `name`. */
const taskIdOf = async (page: Page, name: string): Promise<string> =>
  page.evaluate((title) => {
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    return new Promise<string>((resolve, reject) => {
      const ref: { current?: { unsubscribe: () => void } } = {};
      ref.current = store?.subscribe((state) => {
        window.setTimeout(() => ref.current?.unsubscribe());
        const root = state as Record<string, { entities?: Record<string, unknown> }>;
        const task = Object.values((root.tasks ?? root.task)?.entities ?? {}).find(
          (value) =>
            String((value as Record<string, unknown> | undefined)?.title).includes(title),
        ) as Record<string, unknown> | undefined;
        if (task) resolve(String(task.id));
        else reject(new Error(`Task not found: ${title}`));
      });
    });
  }, name);

test.describe('@webdav a done that syncs before another device adds it to Today (#11883)', () => {
  const cases: [Reminder, PhoneSide][] = [
    ['none', 'plan'],
    ['remindAt', 'plan'],
    ['deadlineRemindAt', 'plan'],
    ['none', 'planThenRename'],
    ['none', 'track'],
  ];
  for (const [reminder, phoneSide] of cases) {
    for (const doneIsNewer of [false, true]) {
      const order = doneIsNewer ? 'done is newer' : 'done is older';
      test(`keeps the done and the phone's ${phoneSide} on both devices (reminder: ${reminder}, ${order})`, async ({
        browser,
        baseURL,
        request,
        webdavServerUp,
      }, testInfo) => {
        void webdavServerUp;
        test.setTimeout(300000);
        const contexts: BrowserContext[] = [];
        const folder = generateSyncFolderName('e2e-done-first-today');
        await createSyncFolder(request, folder);
        const config: WebDavConfig = {
          ...WEBDAV_CONFIG_TEMPLATE,
          syncFolderPath: `/${folder}`,
        };
        const name = `DoneFirstToday-${testInfo.testId}`;
        const join = async (): Promise<Client> => {
          const { context, page } = await setupSyncClient(browser, baseURL);
          contexts.push(context);
          const client = { page, sync: new SyncPage(page), work: new WorkViewPage(page) };
          await client.work.waitForTaskList();
          await client.sync.setupWebdavSync(config);
          expect(await waitForSyncComplete(page, client.sync)).toBe('success');
          // From here on every sync is an explicit click, also after a reload.
          await page.addInitScript(() => {
            (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC =
              true;
          });
          await page.evaluate(() => {
            (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC =
              true;
          });
          return client;
        };
        const sync = async (client: Client): Promise<void> => {
          await client.sync.triggerSync();
          expect(await waitForSyncComplete(client.page, client.sync)).toBe('success');
        };
        try {
          const desktop = await join();
          await desktop.work.addTask(name);
          await expect(desktop.page.locator('task', { hasText: name })).toBeVisible();
          const id = await taskIdOf(desktop.page, name);
          expect((await onTask(desktop.page, id, 'unschedule')).dueDay).toBeNull();
          if (reminder !== 'none') {
            expect((await onTask(desktop.page, id, reminder)).hasReminder).toBe(true);
          }
          await sync(desktop);
          const phone = await join();
          await sync(phone);
          expect(await onTask(phone.page, id, 'read')).toEqual({
            isDone: false,
            dueDay: null,
            hasReminder: reminder !== 'none',
            isRenamed: false,
            timeSpent: 0,
          });
          // The phone's side (#12050): add to Today, maybe then rename; or
          // start the timer, whose effect adds the task to Today.
          const onPhone = async (): Promise<string | null> => {
            if (phoneSide === 'track') {
              await onTask(phone.page, id, 'track');
              await expect
                .poll(async () => (await onTask(phone.page, id, 'read')).dueDay)
                .not.toBeNull();
              return (await onTask(phone.page, id, 'read')).dueDay;
            }
            const { dueDay } = await onTask(phone.page, id, 'planForToday');
            if (phoneSide === 'planThenRename') {
              await phone.page.waitForTimeout(50);
              expect((await onTask(phone.page, id, 'rename')).isRenamed).toBe(true);
            }
            return dueDay;
          };

          let today: string | null;
          if (doneIsNewer) {
            today = await onPhone();
            await phone.page.waitForTimeout(50);
            expect((await onTask(desktop.page, id, 'done')).isDone).toBe(true);
          } else {
            expect((await onTask(desktop.page, id, 'done')).isDone).toBe(true);
            await desktop.page.waitForTimeout(50);
            today = await onPhone();
          }
          expect(today).not.toBeNull();
          // The done's reminder clear comes from an async effect; wait for it,
          // so the crossing holds both of the desktop's ops.
          await expect
            .poll(async () => (await onTask(desktop.page, id, 'read')).hasReminder)
            .toBe(false);
          // The desktop syncs first.
          await sync(desktop);
          await sync(phone);
          for (const client of [desktop, phone, desktop]) {
            await sync(client);
          }

          const expected = {
            isDone: true,
            dueDay: today,
            hasReminder: false,
            isRenamed: phoneSide === 'planThenRename',
            timeSpent: phoneSide === 'track' ? TRACKED_MS : 0,
          };
          const expectConverged = async (): Promise<void> => {
            await expect
              .poll(
                async () => ({
                  desktop: await onTask(desktop.page, id, 'read'),
                  phone: await onTask(phone.page, id, 'read'),
                }),
                { timeout: 30000 },
              )
              .toEqual({ desktop: expected, phone: expected });
          };
          await expectConverged();

          // Replay is status-blind: a restart must reproduce live state.
          for (const client of [desktop, phone]) {
            await client.page.reload({ waitUntil: 'domcontentloaded' });
            await waitForAppReady(client.page);
          }
          await expectConverged();
        } finally {
          await closeContextsSafely(...contexts);
        }
      });
    }
  }
});
