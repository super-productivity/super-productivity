import { expect, test } from '../../fixtures/test.fixture';

/**
 * The tab that opens a project's backlog. On touch, every tap used to toggle it
 * twice (once for the touch, once for the mouse events the browser sends after
 * it), so nothing happened.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('opens and closes the backlog with a tap', async ({ page, workViewPage }) => {
  await workViewPage.waitForTaskList();
  await page.evaluate(() => {
    const store = (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (a: unknown) => void } };
      }
    ).__e2eTestHelpers.store;
    store.dispatch({
      type: '[Project] Update Project',
      project: { id: 'INBOX_PROJECT', changes: { isEnableBacklog: true } },
    });
  });
  await page.goto('/#/project/INBOX_PROJECT/tasks');

  const tab = page.getByRole('button', { name: 'Backlog' });
  const backlog = page.locator('backlog');
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await expect(backlog).toHaveCount(0);

  await tab.tap();
  await expect(tab).toHaveAttribute('aria-expanded', 'true');
  await expect(backlog).toBeVisible();

  await tab.tap();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await expect(backlog).toHaveCount(0);
});
