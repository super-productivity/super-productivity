import { expect, test } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  addTask,
  createElectronSession,
  exportBackup,
  skipOnboardingAndReload,
  startTracking,
} from './electron-app';

test('resume before the next tracking tick preserves work recorded before sleep', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-electron-resume-'));
  const electron = createElectronSession(directory);

  try {
    let page = await electron.launch();
    // Installed before the reload, so every app timer runs on the controllable
    // clock. Time flows normally until the test pauses it.
    await skipOnboardingAndReload(page, () => page.clock.install());
    const id = await addTask(page, 'Synthetic resume regression');
    const backup = await exportBackup(electron.app, page, directory);
    expect(
      backup.data.task.entities[id],
      'the exported backup is missing that task',
    ).toBeDefined();
    const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
    const previousWork = 2 * 60 * 60 * 1000;
    backup.data.task.entities[id].timeSpent = previousWork;
    backup.data.task.entities[id].timeSpentOnDay = { [today]: previousWork };
    const seed = path.join(directory, 'seed.json');
    await writeFile(seed, JSON.stringify(backup));
    const imported = page.waitForEvent('console', {
      predicate: (message) => message.text().includes('Load(import) all data'),
    });
    await page.locator('file-imex input[type=file]').setInputFiles(seed);
    await imported;
    await expect(page.locator('.loading-full-page-wrapper')).not.toBeVisible();
    await page.evaluate(() => (location.hash = '/tag/TODAY/tasks'));
    await startTracking(page, id);
    // Let ordinary second ticks establish active tracking before the sleep gap.
    await page.waitForTimeout(1500);

    // Renderer timers don't run during a real sleep. Pause them, so no ordinary
    // tick can credit the gap before the resume IPC arrives, then move the
    // renderer's wall clock past the sleep without firing any timer.
    const sleepMs = 10 * 60 * 1000;
    const pausedAt = (await page.evaluate(() => Date.now())) + 1000;
    await page.clock.pauseAt(pausedAt);
    await page.clock.setSystemTime(pausedAt + sleepMs);

    // Exercise the real main-process power listeners and renderer IPC, not a
    // mocked idle service. Only this app's clocks move; the host never suspends.
    await electron.app.evaluate(({ powerMonitor }, gapMs) => {
      powerMonitor.emit('suspend');
      const originalNow = Date.now;
      Date.now = () => originalNow() + gapMs;
      try {
        powerMonitor.emit('resume');
      } finally {
        Date.now = originalNow;
      }
    }, sleepMs);
    // Idle entry subtracts the idle time and stops tracking before it opens the
    // dialog, so an attached dialog means the race has played out. Its opening
    // animation needs timers, so resume the clock before interacting with it.
    const idleDialog = page.locator('dialog-idle');
    await idleDialog.waitFor({ state: 'attached' });
    await page.clock.resume();
    await idleDialog.getByRole('button', { name: /Don.t track/i }).click();
    const afterResume = await exportBackup(electron.app, page, directory);
    const after = afterResume.data.task.entities[id].timeSpent;
    expect(after).toBeGreaterThanOrEqual(previousWork);
    expect(after).toBeLessThan(previousWork + 15_000);

    await electron.quit();
    page = await electron.launch();
    await page.locator('task-list').first().waitFor();
    const restarted = await exportBackup(electron.app, page, directory);
    expect(restarted.data.task.entities[id].timeSpent).toBe(after);
    await electron.quit();
  } finally {
    await electron.dispose();
  }
});
