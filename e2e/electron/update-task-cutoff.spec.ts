import { expect, test } from '@playwright/test';
import {
  readBackup,
  launchDurabilityApp,
  readyUpdate,
  servicesScript,
} from './durability.helpers';

test('update cutoff persists task tracking restarted after the initial pause and drain', async () => {
  const harness = await launchDurabilityApp();
  try {
    let page = await harness.launch();
    const input = page.locator('add-task-bar.global .main-input');
    if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
    await input.fill('Task restarted during preparation');
    await page.locator('.e2e-add-task-submit').click();
    await page.keyboard.press('Escape');
    const id = await page
      .locator('task')
      .filter({ hasText: 'Task restarted during preparation' })
      .getAttribute('data-task-id');
    expect(id).not.toBeNull();
    await readyUpdate(harness);
    await page.evaluate(
      servicesScript.replace(
        'return { get };',
        `
      const tasks = get('TaskService');
      const tracking = get('GlobalTrackingIntervalService');
      const flush = get('OperationWriteFlushService');
      const original = flush.flushThenRunExclusive.bind(flush);
      let injected = false;
      flush.flushThenRunExclusive = callback => {
        if (!injected) tasks.setCurrentId(${JSON.stringify(id)});
        return original(async () => {
          if (!injected) {
            injected = true;
            await new Promise(resolve => setTimeout(resolve, 1100));
            tracking.triggerWakeUpTick();
            tasks.getByIdOnce$(${JSON.stringify(id)}).subscribe(task => {
              localStorage.setItem('LATE_TASK_EXPECTED_TIME', String(task.timeSpent));
            });
          }
          return callback();
        });
      };
      return true;
    `,
      ),
    );
    const process = harness.current().process();
    await harness.invoke('DESKTOP_UPDATE_INSTALL');
    await expect.poll(() => process.exitCode).not.toBeNull();
    await harness.releaseExited();
    page = await harness.launch();
    const expected = await page.evaluate(() =>
      Number(localStorage.getItem('LATE_TASK_EXPECTED_TIME')),
    );
    expect(expected).toBeGreaterThan(0);
    const backup = await readBackup(page);
    expect(backup.data.task.entities[id!].timeSpent).toBe(expected);
  } finally {
    await harness.cleanup();
  }
});
