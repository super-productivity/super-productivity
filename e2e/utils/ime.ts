import type { Store } from '@ngrx/store';
import { expect, type Locator, type Page } from '@playwright/test';
import type { RootState } from '../../src/app/root-store/root-state';

/**
 * Types `text` as an unconfirmed candidate, using Chromium's IME emulation.
 *
 * `pressEnter` sends the keydown Chromium gives a page for the Enter that confirms
 * it: `isComposing` set and key code 229. (`page.keyboard` would send 13, on which
 * Material picks the active suggestion, as it never does for a real IME.) The
 * emulated IME does not commit on Enter; `commit` does what a real one does next.
 */
export const startComposing = async (
  page: Page,
  text: string,
): Promise<{ pressEnter: () => Promise<void>; commit: () => Promise<void> }> => {
  // Nobody types into a field that doesn't show yet. While one still opens from
  // height 0, Chromium sees no text in it, and `commit` leaves the cursor in front
  // of the word instead of behind it.
  await expect(page.locator(':focus')).toBeInViewport();
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
  return {
    pressEnter: async () => {
      const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229 };
      await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    },
    commit: async () => {
      await session.send('Input.insertText', { text });
      await session.detach();
    },
  };
};

/**
 * The Enter that confirms a candidate in Safari: the composition has ended before
 * it, so `isComposing` is false and only the key code 229 tells it apart.
 */
export const pressSafariImeEnter = (input: Locator): Promise<void> =>
  input.evaluate((el) => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      }),
    );
  });

export const readTaskTitles = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const store = (window as Window & { __e2eTestHelpers: { store: Store<RootState> } })
      .__e2eTestHelpers.store;
    let state: RootState | undefined;
    store.subscribe((value) => (state = value)).unsubscribe();
    return Object.values(state?.tasks.entities ?? {}).map((task) => task!.title);
  });
