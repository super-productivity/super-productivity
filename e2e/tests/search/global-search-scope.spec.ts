import { expect, test } from '../../fixtures/test.fixture';
import { openSearch, SEARCH, searchResult } from '../../utils/search-helpers';

/**
 * Search starts everywhere. Opened in a project or tag it offers to narrow to
 * it with one chip (#11872, #7665).
 */
test.describe('Global Search: scope', () => {
  test('narrows to the open project with the scope chip', async ({
    page,
    workViewPage,
    projectPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const word = `${testPrefix}-Scoped`;
    await workViewPage.addTask(`${word} in Today`);
    await projectPage.createAndGoToTestProject();
    await workViewPage.addTask(`${word} in project`);

    const input = await openSearch(page);
    await input.fill(word);
    await expect(page.locator(SEARCH.RESULT)).toHaveCount(2);

    const chip = page.locator(SEARCH.SCOPE_CHIP);
    await expect(chip).toHaveText('Everywhere');
    await chip.click();
    await expect(chip).toHaveText(`In ${testPrefix}-Test Project`);
    await expect(page.locator(SEARCH.RESULT)).toHaveCount(1);
    await expect(searchResult(page, `${word} in project`)).toHaveCount(1);
    await expect(input).toBeFocused();

    await chip.click();
    await expect(chip).toHaveText('Everywhere');
    await expect(page.locator(SEARCH.RESULT)).toHaveCount(2);
  });

  test('offers no chip on Today', async ({ page, workViewPage }) => {
    await workViewPage.waitForTaskList();

    await openSearch(page);

    await expect(page.locator(SEARCH.SCOPE_CHIP)).toHaveCount(0);
  });

  test('Backspace at the start of the input widens the scope again', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await workViewPage.waitForTaskList();
    await projectPage.createAndGoToTestProject();

    const input = await openSearch(page);
    const chip = page.locator(SEARCH.SCOPE_CHIP);
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(input).toBeFocused();

    await input.press('Backspace');
    await expect(chip).toHaveText('Everywhere');
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
  });
});
