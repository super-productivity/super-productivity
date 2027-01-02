import { type Locator, type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

/** #11634: on a phone, settings tabs could only be changed by tapping their icons. */

const swipe = async (
  page: Page,
  from: { x: number; y: number },
  toX: number,
): Promise<void> => {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [from],
    });
    const steps = 6;
    for (let step = 1; step <= steps; step++) {
      const progress = step / steps;
      const travelled = (toX - from.x) * progress;
      const x = from.x + travelled;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: from.y }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
};

const middleY = async (locator: Locator): Promise<number> => {
  const { y, height } = (await locator.boundingBox())!;
  const half = height / 2;
  return y + half;
};

test.describe('Settings tab swipe #11634', () => {
  test.use({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });

  test('swiping the page changes the tab, swiping the tab header does not', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await page.goto('/#/config');
    const tabs = page.getByRole('tab');
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');

    const y = await middleY(page.locator('.tab-content .section-title').first());

    await swipe(page, { x: 260, y }, 80);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

    const headerY = await middleY(page.locator('.mat-mdc-tab-header'));
    await swipe(page, { x: 260, y: headerY }, 80);
    await page.waitForTimeout(500);
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

    // The Tasks tab ends well above this: empty space must swipe too.
    await swipe(page, { x: 80, y: 550 }, 260);
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');

    // The nav drawer's edge swipe (#4464) must not also change the tab.
    await swipe(page, { x: 355, y: 550 }, 80);
    await expect(page.locator('.nav-backdrop-mobile')).toHaveCount(1);
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  });
});
