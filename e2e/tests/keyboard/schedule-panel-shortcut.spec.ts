import { expect, test } from '../../fixtures/test.fixture';
import { waitForAngularStability, waitForStatePersistence } from '../../utils/waits';

test('assigns, persists and clears the schedule panel shortcut', async ({
  page,
  workViewPage,
  projectPage,
}) => {
  await workViewPage.waitForTaskList();
  await projectPage.createProject('Schedule shortcut');
  await page.goto('/#/config?section=keyboard');

  const shortcut = page.getByRole('textbox', {
    name: 'Show/hide schedule panel',
    exact: true,
  });
  await expect(shortcut).toHaveValue('');
  await shortcut.focus();
  await page.keyboard.press('Control+Shift+y');
  await expect(shortcut).toHaveValue('Ctrl+Shift+Y');
  await waitForStatePersistence(page);
  await page.reload();
  await expect(shortcut).toHaveValue('Ctrl+Shift+Y');

  await projectPage.navigateToProjectByName('Schedule shortcut');
  await workViewPage.waitForTaskList();
  const projectUrl = page.url();
  const panel = page.locator('schedule-day-panel');
  const toggle = page.locator('desktop-panel-buttons .e2e-toggle-schedule-day-panel');
  await expect(toggle).toBeVisible();
  await expect(panel).toHaveCount(0);
  await toggle.focus();
  await page.keyboard.press('Control+Shift+y');
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(projectUrl);
  await page.keyboard.press('Control+Shift+y');
  await expect(panel).toHaveCount(0);

  await expect(toggle).toHaveAccessibleDescription('Schedule [Ctrl+Shift+Y]');
  await page.keyboard.press('?');
  const help = page.getByRole('dialog');
  await expect(
    help.getByRole('row', { name: /Show\/hide schedule panel/ }),
  ).toContainText('Ctrl+Shift+Y');
  await page.keyboard.press('Control+Shift+y');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);

  await page.goto('/#/config?section=keyboard');
  await shortcut.focus();
  await page.keyboard.press('Backspace');
  await expect(shortcut).toHaveValue('');
  await waitForStatePersistence(page);
  await page.goto(projectUrl);
  await workViewPage.waitForTaskList();
  await toggle.focus();
  await page.keyboard.press('Control+Shift+y');
  await waitForAngularStability(page);
  await expect(panel).toHaveCount(0);
});
