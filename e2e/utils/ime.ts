import type { Store } from '@ngrx/store';
import type { Locator, Page } from '@playwright/test';
import type { RootState } from '../../src/app/root-store/root-state';

/**
 * Types `text` as an unconfirmed candidate and presses Enter, using Chromium's
 * IME emulation: that Enter is a keydown with `isComposing` set. The emulated IME
 * does not commit on Enter; call `commit` to do what a real one does next.
 */
export const pressEnterWhileComposing = async (
  page: Page,
  text: string,
): Promise<{ commit: () => Promise<void> }> => {
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
  await page.keyboard.press('Enter');
  return {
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
