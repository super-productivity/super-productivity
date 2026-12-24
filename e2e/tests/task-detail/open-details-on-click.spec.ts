import { expect, test } from '../../fixtures/test.fixture';
import type { Page } from '@playwright/test';
import { cssSelectors } from '../../constants/selectors';

const { DETAIL_PANEL } = cssSelectors;

/**
 * Setting "Clicking a task in a list opens its details instead of editing its
 * title": a click on the title opens the details where the details button
 * would, instead of starting the inline rename. Only the button (X) closes
 * them. Enter still renames. The unit specs stub the row's template, so this
 * pins the real click path through `task-title`.
 *
 * Run: npm run e2e:file e2e/tests/task-detail/open-details-on-click.spec.ts -- --retries=0
 */

const turnOnOpenDetailsOnClick = async (page: Page): Promise<void> => {
  // Tab 1 is "Tasks"; the section class comes from the form cfg key.
  await page.goto('/#/config?tab=1');
  await page.waitForURL(/config/);

  const section = page.locator('.section-tasks collapsible').first();
  await section.waitFor({ state: 'visible', timeout: 10000 });
  await section.scrollIntoViewIfNeeded();
  const isExpanded = await section.evaluate((el: Element) =>
    el.classList.contains('isExpanded'),
  );
  if (!isExpanded) {
    await section.locator('.collapsible-header').click();
    await section
      .locator('.collapsible-panel')
      .waitFor({ state: 'visible', timeout: 5000 });
  }

  const toggle = section
    .locator('mat-checkbox, mat-slide-toggle')
    .filter({ hasText: 'Clicking a task in a list opens its details' })
    .first();
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).not.toHaveClass(/checked/, { timeout: 5000 });
  await toggle.click();
  await expect(toggle).toHaveClass(/checked/, { timeout: 5000 });
};

test.describe('Open details on click', () => {
  test('a click on the title opens the details; Enter still renames', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    await turnOnOpenDetailsOnClick(page);

    await page.goto('/#/tag/TODAY/tasks');
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-click me`;
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title).first();
    const rowTitle = task.locator('task-title').first();
    await expect(rowTitle).toHaveCSS('cursor', 'pointer');

    await rowTitle.click();

    await expect(page.locator(DETAIL_PANEL)).toBeVisible();
    await expect(task).toHaveClass(/isSelected/);
    await expect(rowTitle.locator('textarea')).toHaveCount(0);

    // Clicking the row again keeps it open; only the details button (X) closes it.
    await rowTitle.click();
    // The row's selection changes at once; the panel only leaves after its animation.
    await expect(task).toHaveClass(/isSelected/);
    await expect(page.locator(DETAIL_PANEL)).toBeVisible();
    await task.hover();
    await task.locator('.show-additional-info-btn').first().click();
    await expect(page.locator(DETAIL_PANEL)).toHaveCount(0);

    await task.focus();
    await task.press('Enter');
    await expect(rowTitle.locator('textarea')).toBeFocused();
  });
});
