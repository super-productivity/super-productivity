import type { Page } from '@playwright/test';
import { uuidv7 } from 'uuidv7';
import { test, expect } from '../../fixtures/supersync.fixture';
import { getLocalOpIds } from '../../utils/audit-import-encryption-helpers';
import {
  archiveDoneTasks,
  markTaskDoneByKey,
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskElement,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  expectArchivedNotLive,
  getTaskIdByTitle,
} from '../../utils/audit-archive-helpers';
import { restoreFromArchive } from '../../utils/history-helpers';
import { installAndroidTimerBridge } from '../focus-mode/android-timer-bridge';

interface ReminderTap {
  id: string;
  taskId: string;
  requestId: string;
}

const installReminderQueue = (): void => {
  type Entry = { id: string; taskId: string };
  const read = (): Entry[] =>
    JSON.parse(sessionStorage.getItem('test-native-reminder-done') || '[]');
  const write = (queue: Entry[]): void =>
    sessionStorage.setItem('test-native-reminder-done', JSON.stringify(queue));
  const bridge = (window as unknown as { SUPAndroid: object }).SUPAndroid;
  Object.assign(bridge, {
    getReminderDoneQueue: () => {
      const entries = read();
      write([]);
      return JSON.stringify(entries.map((entry) => entry.taskId));
    },
    peekReminderDoneQueue: () => JSON.stringify(read()),
    acknowledgeReminderDone: (id: string) => {
      write(read().filter((entry) => entry.id !== id));
      return true;
    },
    finishReminderDoneDrain: (request: string) => {
      const key = 'test-completed-reminder-drains';
      const finished: string[] = JSON.parse(sessionStorage.getItem(key) || '[]');
      sessionStorage.setItem(key, JSON.stringify([...finished, request]));
    },
  });
};

const tapReminders = (page: Page, taps: ReminderTap[]): Promise<void> =>
  page.evaluate((entries) => {
    const { SUPAndroid } = window as unknown as {
      SUPAndroid: { onReminderDoneDrainRequest$?: { next: (request: string) => void } };
    };
    const key = 'test-native-reminder-done';
    for (const { id, taskId, requestId } of entries) {
      const queue: Pick<ReminderTap, 'id' | 'taskId'>[] = JSON.parse(
        sessionStorage.getItem(key) || '[]',
      );
      sessionStorage.setItem(key, JSON.stringify([...queue, { id, taskId }]));
      SUPAndroid.onReminderDoneDrainRequest$?.next(requestId);
    }
  }, taps);

test.describe('@supersync Android reminder Done', () => {
  test('a late Done tap for an archived task cannot undo a later restore', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const phone = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    let desktop: SimulatedE2EClient | undefined;
    try {
      await phone.page.addInitScript({
        content: `(${installAndroidTimerBridge.toString()})();(${installReminderQueue.toString()})();`,
      });
      await phone.page.reload();
      await phone.workView.waitForTaskList();
      await phone.sync.setupSuperSync(config);
      const name = `Archived-reminder-${testRunId}`;
      await phone.workView.addTask(name);
      const taskId = await getTaskIdByTitle(phone, name);
      await phone.sync.syncAndWait();
      desktop = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await desktop.sync.setupSuperSync(config);
      await desktop.sync.syncAndWait();
      await markTaskDoneByKey(desktop, name);
      await archiveDoneTasks(desktop);
      await desktop.sync.syncAndWait();
      await phone.sync.syncAndWait();
      await expectArchivedNotLive(phone, [taskId], 'phone');

      // Android can deliver the queued action after sync has archived its task.
      const tap = { id: uuidv7(), taskId, requestId: uuidv7() };
      await tapReminders(phone.page, [tap]);
      await expect
        .poll(() =>
          phone.page.evaluate(() =>
            sessionStorage.getItem('test-completed-reminder-drains'),
          ),
        )
        .toBe(JSON.stringify([tap.requestId]));

      await restoreFromArchive(desktop.page, name);
      await desktop.sync.syncAndWait();
      await phone.sync.syncAndWait();
      await phone.sync.syncAndWait();
      await expect(getTaskElement(phone, name)).toBeVisible();
      expect(await getLocalOpIds(phone.page)).not.toContain(tap.id);
      await expect(getTaskElement(phone, name)).not.toHaveClass(/isDone/);
      expect(
        await phone.page.evaluate(() =>
          sessionStorage.getItem('test-native-reminder-done'),
        ),
      ).toBe('[]');
    } finally {
      if (desktop) await closeClient(desktop);
      await closeClient(phone);
    }
  });

  test('syncs quick and spaced Done taps without resuming the app', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    let phone: SimulatedE2EClient | undefined;
    let desktop: SimulatedE2EClient | undefined;
    let downloadRequested = false;
    const download = Promise.withResolvers<void>();
    let holdLaterDownload = false;
    let laterDownloadRequested = false;
    const laterDownload = Promise.withResolvers<void>();
    try {
      const user = await createTestUser(testRunId);
      const config = getSuperSyncConfig(user);
      phone = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await phone.page.addInitScript({
        content: `(${installAndroidTimerBridge.toString()})();(${installReminderQueue.toString()})();`,
      });
      await phone.page.reload();
      await phone.workView.waitForTaskList();
      await phone.sync.setupSuperSync(config);

      desktop = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await desktop.sync.setupSuperSync(config);
      const taskNames = [1, 2, 3, 4].map((i) => `Reminder-Done-${testRunId}-${i}`);
      const taps: ReminderTap[] = [];
      for (const name of taskNames) {
        await phone.workView.addTask(name);
        const taskId = await getTaskElement(phone, name).getAttribute('data-task-id');
        expect(taskId).toBeTruthy();
        taps.push({ id: uuidv7(), taskId: taskId!, requestId: uuidv7() });
      }
      await phone.sync.syncAndWait();
      await desktop.sync.syncAndWait();
      const peerTasks = taskNames.map((name) =>
        getTaskElement(desktop!, name).and(
          desktop!.page.locator('task:not(.ng-animating)'),
        ),
      );
      for (const task of peerTasks) {
        await expect(task).toBeVisible();
        await expect(task).not.toHaveClass(/isDone/);
      }

      await phone.page.route('**/api/sync/ops?*', async (route) => {
        if (route.request().method() === 'GET') {
          downloadRequested = true;
          if (holdLaterDownload) {
            laterDownloadRequested = true;
            await laterDownload.promise;
          } else {
            await download.promise;
          }
        }
        await route.continue();
      });
      await phone.page.evaluate(() => {
        const { SUPAndroid } = window as unknown as {
          SUPAndroid: { onPause$: { next: () => void } };
        };
        delete (globalThis as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC;
        SUPAndroid.onPause$.next();
      });
      const firstTapsAt = Date.now();
      await tapReminders(phone.page, taps.slice(0, 2));

      await expect
        .poll(
          () =>
            phone!.page.evaluate(() =>
              sessionStorage.getItem('test-native-reminder-done'),
            ),
          {
            timeout: 15_000,
            message: 'both taps should be durable before the download returns',
          },
        )
        .toBe('[]');
      const localOpIds = await getLocalOpIds(phone.page);
      for (const { id } of taps.slice(0, 2)) {
        expect(localOpIds.filter((opId) => opId === id)).toHaveLength(1);
      }
      await expect.poll(() => downloadRequested).toBe(true);
      download.resolve();
      await expect(async () => {
        await desktop!.sync.syncAndWait();
        await expect(peerTasks[0]).toHaveClass(/isDone/, { timeout: 1_000 });
        await expect(peerTasks[1]).toHaveClass(/isDone/, { timeout: 1_000 });
      }).toPass({ timeout: 25_000 });

      // Keep the app in the background between the quick taps and the later tap.
      await phone.page.waitForTimeout(Math.max(0, 15_000 - (Date.now() - firstTapsAt)));
      holdLaterDownload = true;
      await tapReminders(phone.page, taps.slice(2, 3));
      await expect.poll(() => laterDownloadRequested).toBe(true);
      await tapReminders(phone.page, taps.slice(3));
      laterDownload.resolve();
      await expect(async () => {
        await desktop!.sync.syncAndWait();
        await expect(peerTasks[2]).toHaveClass(/isDone/, { timeout: 1_000 });
        await expect(peerTasks[3]).toHaveClass(/isDone/, { timeout: 1_000 });
      }).toPass({ timeout: 25_000 });
      await expect
        .poll(() =>
          phone!.page.evaluate(() =>
            sessionStorage.getItem('test-completed-reminder-drains'),
          ),
        )
        .toBe(JSON.stringify(taps.map(({ requestId }) => requestId)));
      const receivedOpIds = await getLocalOpIds(desktop.page);
      for (const { id } of taps) {
        expect(receivedOpIds.filter((opId) => opId === id)).toHaveLength(1);
      }

      const name = taskNames[0];
      const peerTask = peerTasks[0];
      const phoneTask = getTaskElement(phone, name).and(
        phone.page.locator('task:not(.ng-animating)'),
      );
      await peerTask.focus();
      await peerTask.press('d');
      await expect(peerTask).not.toHaveClass(/isDone/);
      await desktop.sync.syncAndWait();
      await phone.sync.syncAndWait();
      await expect(phoneTask).not.toHaveClass(/isDone/);

      // Recover a tap whose operation was committed before native acknowledgment.
      await phone.page.evaluate(
        (entries) => {
          sessionStorage.setItem('test-native-reminder-done', JSON.stringify(entries));
        },
        taps.slice(0, 1),
      );
      await phone.page.reload();
      await phone.workView.waitForTaskList();
      await expect
        .poll(() =>
          phone!.page.evaluate(() => sessionStorage.getItem('test-native-reminder-done')),
        )
        .toBe('[]');
      await expect(phoneTask).not.toHaveClass(/isDone/);
      await phone.sync.syncAndWait();
      await desktop.sync.syncAndWait();
      await expect(peerTask).not.toHaveClass(/isDone/);
    } finally {
      download.resolve();
      laterDownload.resolve();
      if (phone) await closeClient(phone);
      if (desktop) await closeClient(desktop);
    }
  });
});
