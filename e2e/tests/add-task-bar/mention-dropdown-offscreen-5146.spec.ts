import { expect, test } from '../../fixtures/test.fixture';

/**
 * Issue #5146: on a phone the short-syntax autocomplete "gets stuck outside the
 * screen by the lower side" — the reporter sees a blank strip over the add-task
 * bar's action-chip row and none of the entries.
 *
 * `:host-context(.isTouchPrimary).global` pins the global add-task bar to the
 * bottom of the screen, above the on-screen keyboard. What a typed `+` or `#` can
 * become has to show within what is left, together with the title being typed.
 *
 * Headless Chromium reports a fine pointer, so `InputIntentService` classifies
 * it as `mouseOnly` and never sets the body class — the test sets it directly,
 * which is stable precisely because the service bails out on such devices.
 *
 * Run: npm run e2e:file e2e/tests/add-task-bar/mention-dropdown-offscreen-5146.spec.ts -- --retries=0
 */

// A phone with the on-screen keyboard up: the layout viewport shrinks and the
// bar floats just above the keyboard, leaving almost no room below it.
const PHONE_WITH_KEYBOARD = { width: 390, height: 330 };

test.describe('Add-task-bar choices for a typed value', () => {
  test('should stay inside the viewport when the bar is pinned to the bottom', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await workViewPage.waitForTaskList();

    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      await projectPage.createProject(name);
    }

    await page.goto('/#/tag/TODAY/tasks');
    await workViewPage.waitForTaskList();

    await page.evaluate(() => document.body.classList.add('isTouchPrimary'));

    const addBtn = page.locator('.tour-addBtn');
    await addBtn.waitFor({ state: 'visible', timeout: 20000 });
    await addBtn.click();

    const input = page.locator('add-task-bar.global .main-input').first();
    await input.waitFor({ state: 'visible' });

    await page.setViewportSize(PHONE_WITH_KEYBOARD);
    await input.click();
    await page.keyboard.type('test task +');

    const choices = page.locator('add-task-bar.global add-task-bar-panel .choice');
    await expect(choices.first()).toBeVisible();
    expect(await choices.count()).toBeGreaterThan(1);

    // guard the premise: the bar really is pinned to the bottom
    const bar = (await page.locator('add-task-bar.global').boundingBox())!;
    expect(bar.y + bar.height).toBeGreaterThan(PHONE_WITH_KEYBOARD.height - 20);

    await expect(input).toBeInViewport({ ratio: 1 });
    await expect(choices.first()).toBeInViewport({ ratio: 1 });
    // The rest can be reached by scrolling
    await choices.last().scrollIntoViewIfNeeded();
    await expect(choices.last()).toBeInViewport({ ratio: 1 });
    await expect(input).toBeInViewport({ ratio: 1 });
  });
});
