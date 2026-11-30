import { expect, test } from '@playwright/test';
import {
  exportBackup,
  launchDurabilityApp,
  readyUpdate,
  servicesScript,
} from './durability.helpers';

test('canceling precommit preparation permits a fresh explicit restart without waiting on the old attempt', async () => {
  const harness = await launchDurabilityApp();
  try {
    let page = await harness.launch();
    const input = page.locator('add-task-bar.global .main-input');
    if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
    await input.fill('Canceled preparation task');
    await page.locator('.e2e-add-task-submit').click();
    await page.keyboard.press('Escape');
    await readyUpdate(harness);
    await page.evaluate(
      servicesScript.replace(
        'return { get };',
        `
      const flush = get('OperationWriteFlushService');
      const original = flush.flushThenRunExclusive.bind(flush);
      let first = true;
      flush.flushThenRunExclusive = async callback => {
        if (first) {
          first = false;
          localStorage.setItem('CANCELED_PREPARATION_WAITING', 'true');
          await new Promise(resolve => window.releaseCanceledPreparation = resolve);
        }
        return original(callback);
      };
      return true;
    `,
      ),
    );
    await harness.invoke('DESKTOP_UPDATE_INSTALL');
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem('CANCELED_PREPARATION_WAITING')),
      )
      .toBe('true');
    await harness.invoke('DESKTOP_UPDATE_CANCEL');
    expect((await page.evaluate(() => window.ea.getDesktopUpdateState())).status).toBe(
      'ready',
    );
    const process = harness.current().process();
    await harness.invoke('DESKTOP_UPDATE_INSTALL');
    await expect.poll(() => process.exitCode, { timeout: 5000 }).not.toBeNull();
    await harness.releaseExited();
    page = await harness.launch();
    const backup = await exportBackup(harness.current(), page, harness.directory);
    expect(Object.values(backup.data.task.entities).map((task) => task.title)).toContain(
      'Canceled preparation task',
    );
  } finally {
    await harness.cleanup();
  }
});
