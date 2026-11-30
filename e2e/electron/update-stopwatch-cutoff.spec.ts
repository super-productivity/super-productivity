import { expect, test } from '@playwright/test';
import {
  exportBackup,
  launchDurabilityApp,
  readyUpdate,
  servicesScript,
} from './durability.helpers';

test('update cutoff persists a real stopwatch tick arriving after the initial drain', async () => {
  const harness = await launchDurabilityApp();
  try {
    let page = await harness.launch();
    await page.evaluate(
      servicesScript.replace(
        'return { get };',
        `
      get('GlobalConfigService').updateSection('appFeatures', { isHabitsEnabled: true });
      return true;
    `,
      ),
    );
    await page.evaluate(() => {
      location.hash = '/habits';
    });
    await page.locator('.add-habit-btn').click();
    const dialog = page.locator('dialog-simple-counter-edit-settings');
    await dialog.locator('formly-form input').first().fill('Cutoff stopwatch');
    await dialog.locator('mat-select').first().click();
    await page.locator('mat-option').filter({ hasText: 'Stopwatch' }).click();
    await dialog.getByRole('switch', { name: 'Track streaks', exact: true }).click();
    await dialog.locator('button[type=submit]').click();
    await expect(dialog).not.toBeVisible();
    await page.evaluate(() => {
      location.hash = '/tag/TODAY/tasks';
    });
    await page.locator('simple-counter-button .stopwatch').waitFor();
    await readyUpdate(harness);
    expect((await page.evaluate(() => window.ea.getDesktopUpdateState())).status).toBe(
      'ready',
    );
    // Schedule the real tick at the final cutoff, not a mocked capture count.
    // Ordinary close turns stopwatches off; a user/plugin can restart one while
    // the asynchronous preparation drains. Inject that legal interleaving once.
    await page.evaluate(
      `${servicesScript.replace(
        'return { get };',
        `
      const shutdown = get('DesktopUpdateShutdownService');
      const counters = get('SimpleCounterService');
      const tracking = get('GlobalTrackingIntervalService');
      const flush = shutdown._flush;
      const original = flush.flushThenRunExclusive.bind(flush);
      let injected = false;
      flush.flushThenRunExclusive = (callback) => {
        const counter = Object.values(counters._counterEntities()).find(c => c.title === 'Cutoff stopwatch');
        if (!injected) counters.toggleCounter(counter.id);
        return original(async () => {
        if (!injected) {
          injected = true;
          await new Promise(resolve => setTimeout(resolve, 1100));
          tracking.triggerWakeUpTick();
          const live = counters._counterEntities()[counter.id];
          localStorage.setItem('DURABILITY_EXPECTED_COUNTER', JSON.stringify({ id: counter.id, countOnDay: live.countOnDay }));
        }
        return callback();
        });
      };
      return true;
    `,
      )}`,
    );
    const process = harness.current().process();
    await harness.invoke('DESKTOP_UPDATE_INSTALL');
    await expect.poll(() => process.exitCode).not.toBeNull();
    await harness.releaseExited();
    page = await harness.launch();
    const expected = (await page.evaluate(() =>
      JSON.parse(localStorage.getItem('DURABILITY_EXPECTED_COUNTER')!),
    )) as { id: string; countOnDay: Record<string, number> };
    expect(
      Object.values(expected.countOnDay).reduce((sum, value) => sum + value, 0),
    ).toBeGreaterThan(0);
    const backup = await exportBackup(harness.current(), page, harness.directory);
    expect(backup.data.simpleCounter.entities[expected.id].countOnDay).toEqual(
      expected.countOnDay,
    );
  } finally {
    await harness.cleanup();
  }
});
