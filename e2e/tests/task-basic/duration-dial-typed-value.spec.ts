import type { Page } from '@playwright/test';
import type { Store } from '@ngrx/store';
import type { RootState } from '../../../src/app/root-store/root-state';
import { expect, test } from '../../fixtures/test.fixture';
import { flushPendingWrites } from '../../utils/waits';

const readTaskTime = (page: Page, field: 'timeSpent' | 'timeEstimate'): Promise<number> =>
  page.evaluate((name) => {
    const store = (window as Window & { __e2eTestHelpers: { store: Store<RootState> } })
      .__e2eTestHelpers.store;
    let state: RootState | undefined;
    store.subscribe((s) => (state = s)).unsubscribe();
    return Object.values(state!.tasks.entities)[0]![name];
  }, field);

for (const field of ['spent', 'estimate']) {
  test(`typing the previous ${field} value after moving the dial saves the typed value`, async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Dial input probe');
    await page.locator('task').focus();
    await page.keyboard.press('t');
    const dialog = page.locator('dialog-time-estimate');
    // The fields exist a moment before Angular first draws them, and drawing them
    // drops what was typed until then. The dialog takes the focus right after it.
    await expect(dialog.getByRole('textbox', { name: 'Estimate' })).toBeFocused();
    const slider = dialog.locator('input-duration-slider').nth(field === 'spent' ? 0 : 1);
    const input = slider.locator('input');
    await input.fill('1h');
    await input.press('Tab');
    await expect(input).toHaveValue('1h');
    // The real dial's three-o'clock position adds 15 minutes to this hour.
    const circle = slider.locator('.circle');
    const box = await circle.boundingBox();
    if (!box) throw new Error('Duration dial has no bounds');
    await circle.click({ position: { x: box.width - 4, y: box.height / 2 } });
    await expect(input).not.toHaveValue('1h');
    // Replace/paste the earlier value (a single native input event).
    await input.fill('1h');
    await dialog.locator('button[type=submit]').click();
    await expect(dialog).toBeHidden();
    const readValue = (): Promise<number> =>
      readTaskTime(page, field === 'spent' ? 'timeSpent' : 'timeEstimate');
    await expect.soft.poll(readValue, { timeout: 1000 }).toBe(3600000);
    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect.poll(readValue, { timeout: 1000 }).toBe(3600000);
  });
}

for (const view of ['task list', 'Planner']) {
  test(`T in the ${view} opens on the estimate, so that 30m and Enter save it`, async ({
    page,
    workViewPage,
    plannerPage,
  }) => {
    // Install before the app bootstraps so its timers use the fake clock;
    // the fixture already loaded the app, so leave it first.
    await page.goto('about:blank');
    await page.clock.install();
    await page.goto('/');
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Estimate by keyboard');
    if (view === 'Planner') await plannerPage.navigateToPlanner();
    await page.locator(view === 'Planner' ? 'planner-task' : 'task').focus();

    // Stop the clock before the opening animation (150ms) can end: what is typed
    // right after T must not get lost.
    const pageNow = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(pageNow + 1000);
    await page.keyboard.press('t');
    await page.clock.runFor(50);
    const dialog = page.locator('dialog-time-estimate');
    await expect(dialog.getByRole('textbox', { name: 'Estimate' })).toBeFocused();
    await page.keyboard.type('30m');
    await page.clock.resume();

    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect.poll(() => readTaskTime(page, 'timeEstimate')).toBe(1800000);
  });
}
