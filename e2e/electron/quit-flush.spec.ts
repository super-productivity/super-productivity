import { expect, test, ElectronApplication, Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  addTask,
  createElectronSession,
  exportBackup,
  skipOnboardingAndReload,
  startTracking,
} from './electron-app';

// Reproduces #12349: quitting while a sync cycle is still running lost the time
// tracked just before the quit. The quit's own sync() returns at once in that
// case, and the quit then went ahead without waiting for the tracked time to
// be written to IndexedDB. The slow write is injected by this test (it holds a
// transaction on the op-log store open); the app itself is unmodified.

interface StallCounter {
  spStalledSyncLoads?: number;
}

/**
 * Sets up LocalFile sync into `folder` through the sync settings dialog, with
 * automatic sync, and waits until the first sync cycle has written the folder.
 */
const setUpLocalFileSync = async (
  app: ElectronApplication,
  page: Page,
  folder: string,
): Promise<void> => {
  // The native folder picker cannot be driven from the page; answer it.
  await app.evaluate(({ dialog }, picked) => {
    Object.assign(dialog, {
      showOpenDialog: async () => ({ canceled: false, filePaths: [picked] }),
    });
  }, folder);
  const syncButton = page.locator('button.sync-btn');
  await syncButton.click();
  const signIn = page.locator('dialog-sync-setup');
  const settings = page.locator('dialog-sync-cfg');
  await expect(signIn.or(settings)).toBeVisible();
  if (await signIn.isVisible()) {
    await signIn.locator('.e2e-other-sync-options').click();
  }
  await settings.locator('formly-field-mat-select mat-select').first().click();
  await page.locator('mat-option').filter({ hasText: 'LocalFile' }).click();
  await settings.getByRole('button', { name: 'Sync folder path' }).click();
  await settings.locator('mat-dialog-actions button[mat-flat-button]').click();
  // File-based setup offers encryption before the first upload.
  await page.locator('.e2e-setup-encrypt-skip').click();
  await expect(settings).toBeHidden();
  // Ready: the header button no longer shows "sync off".
  await expect(syncButton.locator('mat-icon[data-mat-icon-name="sync_off"]')).toHaveCount(
    0,
  );
  // The first cycle writes the sync file, then stops spinning.
  await expect
    .poll(async () => (await readdir(folder)).filter((name) => !name.startsWith('.')), {
      message: 'the first sync cycle wrote nothing to the sync folder',
    })
    .not.toEqual([]);
  await expect(syncButton).not.toHaveClass(/is-in-progress/);
};

/**
 * Starts a sync cycle that never finishes: every LocalFile read in the main
 * process from now on hangs. Waits until a cycle is stuck in such a read.
 */
const stallSyncCycle = async (app: ElectronApplication, page: Page): Promise<void> => {
  await app.evaluate(({ ipcMain }) => {
    const counter = globalThis as StallCounter;
    counter.spStalledSyncLoads = 0;
    ipcMain.removeHandler('FILE_SYNC_LOAD');
    ipcMain.handle('FILE_SYNC_LOAD', () => {
      counter.spStalledSyncLoads = (counter.spStalledSyncLoads ?? 0) + 1;
      return new Promise<never>(() => {});
    });
  });
  const syncButton = page.locator('button.sync-btn');
  await syncButton.click();
  await expect(syncButton).toHaveClass(/is-in-progress/);
  await expect
    .poll(
      () => app.evaluate(() => (globalThis as StallCounter).spStalledSyncLoads ?? 0),
      { message: 'no sync cycle reached the stalled LocalFile read' },
    )
    .toBeGreaterThan(0);
};

/**
 * Holds a readwrite transaction on the op-log store for `ms`, so every op the
 * app writes meanwhile waits for it. Resolves once the transaction holds the
 * store; the hold continues after that.
 */
const holdOpLogStore = (page: Page, ms: number): Promise<void> =>
  page.evaluate(
    (holdMs) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('SUP_OPS');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const store = db.transaction('ops', 'readwrite').objectStore('ops');
          const until = Date.now() + holdMs;
          // A transaction commits once no request is left, so keep one in flight.
          const keepBusy = (): void => {
            const read = store.get(0);
            read.onerror = () => reject(read.error);
            read.onsuccess = () => {
              resolve();
              if (Date.now() < until) {
                keepBusy();
              } else {
                db.close();
              }
            };
          };
          keepBusy();
        };
      }),
    ms,
  );

test('quit during a running sync cycle keeps the time tracked just before it', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-electron-quit-flush-'));
  const syncFolder = path.join(directory, 'sync');
  await mkdir(syncFolder);
  const electron = createElectronSession(directory);

  try {
    let page = await electron.launch();
    await skipOnboardingAndReload(page);
    await setUpLocalFileSync(electron.app, page, syncFolder);
    const id = await addTask(page, 'Quit flush regression');
    await startTracking(page, id);
    // Real tracked time: it stays in memory until tracking stops or the quit.
    await page.waitForTimeout(5000);
    const tracked = (await exportBackup(electron.app, page, directory)).data.task
      .entities[id].timeSpent;
    expect(tracked, 'tracking did not record the seconds waited').toBeGreaterThanOrEqual(
      4000,
    );

    // The quit's own sync() now returns at once: a cycle is already running.
    await stallSyncCycle(electron.app, page);
    // Outlasts the quit by far unless the quit waits for the write.
    await holdOpLogStore(page, 3000);
    await electron.quit();

    page = await electron.launch();
    await page.locator('task-list').first().waitFor();
    const restarted = await exportBackup(electron.app, page, directory);
    expect(
      restarted.data.task.entities[id].timeSpent,
      'time tracked before the quit was lost',
    ).toBeGreaterThanOrEqual(tracked);
    await electron.quit();
  } finally {
    await electron.dispose();
  }
});
