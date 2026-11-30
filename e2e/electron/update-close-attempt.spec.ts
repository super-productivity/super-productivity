import { expect, test } from '@playwright/test';
import {
  exportBackup,
  launchDurabilityApp,
  readyUpdate,
  servicesScript,
} from './durability.helpers';

test('canceled update A cannot release ordinary quit B while B writes are pending', async () => {
  const harness = await launchDurabilityApp();
  try {
    let page = await harness.launch();
    await readyUpdate(harness);
    // A's real sync-before-close finishes its storage drain, then its promise
    // continuation is delayed. B's subsequent real op-log writes are held at
    // the lock, not replaced with fake storage or an invented registration.
    await page.evaluate(
      servicesScript.replace(
        'return { get };',
        `
      let closeRequests = 0;
      window.ea.on('NOTIFY_ON_CLOSE', () => {
        localStorage.setItem('DURABILITY_CLOSE_REQUESTS', String(++closeRequests));
      });
      const flush = get('OperationWriteFlushService');
      const originalFlush = flush.flushPendingWrites.bind(flush);
      let first = true;
      flush.flushPendingWrites = async () => {
        await originalFlush();
        if (first) {
          first = false;
          localStorage.setItem('DURABILITY_A_DRAINED', 'true');
          await new Promise(resolve => window.releaseAttemptA = resolve);
        }
      };
      const lock = get('LockService');
      const originalRequest = lock.request.bind(lock);
      window.holdWritesB = false;
      const gate = new Promise(resolve => window.releaseWritesB = resolve);
      lock.request = (name, callback, ...args) => originalRequest(name, async () => {
        if (window.holdWritesB) {
          localStorage.setItem('DURABILITY_B_WRITE_WAITING', 'true');
          await gate;
        }
        return callback();
      }, ...args);
      return true;
    `,
      ),
    );
    await harness.invoke('DESKTOP_UPDATE_INSTALL');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('DURABILITY_A_DRAINED')))
      .toBe('true');
    await harness.invoke('DESKTOP_UPDATE_CANCEL');
    await page.evaluate('window.holdWritesB = true');
    const input = page.locator('add-task-bar.global .main-input');
    if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
    await input.fill('Write created after canceling update A');
    await page.locator('.e2e-add-task-submit').click();
    await page.keyboard.press('Escape');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('DURABILITY_B_WRITE_WAITING')))
      .toBe('true');
    const process = harness.current().process();
    await harness.current().evaluate(({ app }) => {
      setTimeout(() => app.quit(), 0);
    });
    await expect
      .poll(() =>
        page.evaluate(() => Number(localStorage.getItem('DURABILITY_CLOSE_REQUESTS'))),
      )
      .toBe(2);
    await page.evaluate('window.releaseAttemptA()');
    await expect
      .poll(() =>
        harness
          .current()
          .evaluate(
            ({ app }) =>
              (app as unknown as { durabilityAcks: unknown[] }).durabilityAcks.length,
          ),
      )
      .toBeGreaterThan(0);
    // Let the actual main-window handler consume A's delayed ACK. B must keep
    // its hold until its own write drain, even though the registration is shared.
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (process.exitCode !== null) {
      // On the broken app, prove the premature exit really loses B's new task,
      // not just that an acknowledgment has the wrong shape.
      await harness.releaseExited();
      page = await harness.launch();
      const lost = await exportBackup(harness.current(), page, harness.directory);
      expect(
        Object.values(lost.data.task.entities).map((task) => task.title),
        'stale A acknowledgment quit B before its new task reached storage',
      ).toContain('Write created after canceling update A');
    }
    expect(
      process.exitCode,
      'stale A acknowledgment released B with a real write still blocked',
    ).toBeNull();
    expect(page.isClosed()).toBe(false);
    await page.evaluate('window.holdWritesB = false; window.releaseWritesB()');
    await expect.poll(() => process.exitCode).not.toBeNull();
    await harness.releaseExited();
    page = await harness.launch();
    const backup = await exportBackup(harness.current(), page, harness.directory);
    expect(Object.values(backup.data.task.entities).map((task) => task.title)).toContain(
      'Write created after canceling update A',
    );
    expect((await page.evaluate(() => window.ea.getDesktopUpdateState())).status).toBe(
      'idle',
    );
  } finally {
    await harness.cleanup();
  }
});
