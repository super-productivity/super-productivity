import { type Locator, type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

type StoreLike = {
  dispatch: (action: unknown) => void;
  subscribe: (fn: (state: Record<string, unknown>) => void) => { unsubscribe(): void };
};

const STATUS_BAR_HEIGHT = 37;
// As much as the keyboard leaves of the screen
const PORTRAIT = { width: 384, height: 528 };
const LANDSCAPE = { width: 740, height: 170 };

const TAGS = [
  'finance',
  'marketing',
  'meeting',
  'in-progress',
  'strategy',
  'research',
  'long',
  'unplanned',
  'bugfix',
  'feature',
  'exploration',
  'maintenance',
  'business',
];

const seedTags = (page: Page): Promise<void> =>
  page.evaluate((titles) => {
    const { store } = (window as unknown as { __e2eTestHelpers: { store: StoreLike } })
      .__e2eTestHelpers;
    let state: Record<string, unknown> = {};
    store.subscribe((s) => (state = s)).unsubscribe();
    // Cloned, so it never drifts from the model
    const { TODAY } = (state['tag'] as { entities: Record<string, object> }).entities;
    for (const title of titles) {
      store.dispatch({
        type: '[Tag] Add Tag',
        tag: { ...TODAY, id: title, title, taskIds: [], icon: null },
        meta: { isPersistent: true, entityType: 'TAG', entityId: title, opType: 'CRT' },
      });
    }
  }, TAGS);

/** The position once nothing glides any more. */
const getTop = (locator: Locator): Promise<number> =>
  locator.evaluate(async (el) => {
    const bar = el.closest('add-task-bar')!;
    await Promise.allSettled(
      bar.getAnimations({ subtree: true }).map(({ finished }) => finished),
    );
    return Math.round(el.getBoundingClientRect().top);
  });

/**
 * A phone has little room above its keyboard. With a note and several tags, the
 * floating bar is as tall as that, and has to make do without losing its title.
 */
test.describe('Add Task Bar: a lot set on a phone', () => {
  test.use({ viewport: PORTRAIT, hasTouch: true, isMobile: true });

  test('the title stays in view, and the tags under the finger', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await seedTags(page);
    await page.evaluate((height) => {
      document.documentElement.style.setProperty('--safe-area-inset-top', `${height}px`);
      // Headless Chromium has a fine pointer, for which the service that sets the
      // class bails out
      document.body.classList.add('isTouchPrimary');
    }, STATUS_BAR_HEIGHT);

    await page.locator('mobile-bottom-nav .add-task-button').tap();
    const bar = page.locator('add-task-bar.global');
    const title = bar.locator('.main-input');
    const get = (id: string): Locator =>
      bar.locator(`[data-test="add-task-bar-${id}"]:not(.isCutOff)`);
    await title.fill('Call Anna');
    await get('more-btn').tap();
    await get('choice-NOTE').tap();
    const note = bar.locator('.note-input');
    await expect(note).toBeFocused();

    await get('tags-btn').tap();
    // The first one brings the button that clears them, in a row of its own
    await get('choice-marketing').tap();
    for (const tag of ['in-progress', 'long', 'exploration', 'maintenance']) {
      const choice = get(`choice-${tag}`);
      await choice.scrollIntoViewIfNeeded();
      const top = await getTop(choice);
      await choice.tap();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      expect(await getTop(choice)).toBe(top);
    }

    expect(await getTop(bar)).toBeGreaterThanOrEqual(STATUS_BAR_HEIGHT);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(note).toBeInViewport({ ratio: 1 });
    await get('choice-finance').tap();
    await get('choice-business').tap();
    await expect(get('choice-business')).toHaveAttribute('aria-pressed', 'true');

    // Not even one row of everything fits there
    await page.setViewportSize(LANDSCAPE);
    await page.evaluate(() =>
      document.documentElement.style.removeProperty('--safe-area-inset-top'),
    );
    await get('choice-finance').tap();
    await expect(get('choice-finance')).toHaveAttribute('aria-pressed', 'false');
    await expect(title).toBeInViewport({ ratio: 1 });
    await note.tap();
    await expect(note).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 1 });
  });
});
