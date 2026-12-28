import { expect, test } from '../../fixtures/test.fixture';
import { waitForStatePersistence } from '../../utils/waits';

const DAY = 24 * 60 * 60 * 1000;
const WARNING = "Your browser may clear this app's data";

test('asks to keep the data after the first task and warns once, on a later visit', async ({
  isolatedContext,
}) => {
  // Headless Chromium says no by itself; the stub only counts the questions.
  await isolatedContext.addInitScript(() => {
    navigator.storage.persisted = () => Promise.resolve(false);
    navigator.storage.persist = () => {
      const nr = Number(localStorage.getItem('E2E_PERSIST_CALLS')) + 1;
      localStorage.setItem('E2E_PERSIST_CALLS', String(nr));
      return Promise.resolve(false);
    };
  });
  const start = Date.now();
  const page = await isolatedContext.newPage();
  const persistCalls = (): Promise<string | null> =>
    page.evaluate(() => localStorage.getItem('E2E_PERSIST_CALLS'));
  const warning = page.locator('snack-custom').filter({ hasText: WARNING });
  const visitAt = async (time: number): Promise<void> => {
    await page.clock.setFixedTime(time);
    await page.goto('/');
    await expect(page.locator('.tour-addBtn')).toBeVisible();
  };

  await page.goto('/');
  // The tips task is seeded by the app and is nothing to keep.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('SUP_EXAMPLE_TASKS_CREATED')))
    .toBeTruthy();
  await page.keyboard.press('Escape');
  await waitForStatePersistence(page);
  expect(await persistCalls()).toBeNull();

  await page.locator('.tour-addBtn').click();
  const input = page.locator('add-task-bar.global .main-input');
  await input.fill('Buy milk');
  await input.press('Enter');
  await expect.poll(persistCalls).toBe('1');
  await waitForStatePersistence(page);
  await expect(warning).toBeHidden();

  await visitAt(start + DAY);
  await expect(warning).toBeVisible();

  await visitAt(start + DAY + DAY);
  await expect.poll(persistCalls).toBe('3');
  // Longer than the snack's debounce, so a second warning would show by now.
  await page.waitForTimeout(1000);
  await expect(warning).toBeHidden();

  await page.goto('/#/config?tab=5');
  await expect(page.locator('.sync-summary')).toContainText(WARNING);
});
