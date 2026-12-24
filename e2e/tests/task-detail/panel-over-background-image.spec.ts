import { expect, test } from '../../fixtures/test.fixture';

type StoreLike = { dispatch: (action: unknown) => void };

// The glass behind the panel used to make it a stacking context, so the
// wallpaper's overlay was painted on top of the whole panel and dimmed it.
for (const theme of ['default', 'liquid-glass', 'velvet']) {
  test(`side panel is above the background image overlay (${theme})`, async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await page.evaluate((id) => {
      localStorage.setItem('DARK_MODE', 'dark');
      localStorage.setItem('CUSTOM_THEME', `builtin:${id}`);
    }, theme);
    await page.reload();
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Panel task');
    await page.evaluate(() => {
      (
        window as unknown as { __e2eTestHelpers: { store: StoreLike } }
      ).__e2eTestHelpers.store.dispatch({
        type: '[Global Config] Update Global Config Section',
        sectionKey: 'misc',
        sectionCfg: { backgroundImageDark: 'e2e-test-bg.png' },
        isSkipSnack: true,
      });
    });
    await expect(page.locator('body.hasBgImage .bg-overlay')).toBeVisible();
    await taskPage.openTaskDetail(taskPage.getTaskByText('Panel task'));
    await expect(page.locator('right-panel')).not.toHaveClass(/isPanelAnimating/);

    // The overlay lets pointer events through; catch them to see what is on top.
    await page.addStyleTag({
      content: '.bg-overlay { pointer-events: auto !important; }',
    });

    // Polled: the panel's content still settles for a moment after it opened.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const topAt = (selector: string, xFromLeft?: number): boolean => {
            const el = document.querySelector(selector)!;
            const r = el.getBoundingClientRect();
            const xOffset = xFromLeft ?? r.width / 2;
            const yOffset = r.height / 2;
            const hit = document.elementFromPoint(r.left + xOffset, r.top + yOffset);
            return !!hit && el.contains(hit);
          };
          return {
            content: topAt('right-panel task-detail-panel'),
            // The part of the handle that sticks out over the task list
            edgeHandle: topAt('right-panel .edge-close-handle', 4),
          };
        }),
      )
      .toEqual({ content: true, edgeHandle: true });
  });
}
