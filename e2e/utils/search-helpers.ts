import { expect, type Locator, type Page } from '@playwright/test';

export const SEARCH = {
  PANEL: 'search-panel',
  INPUT: 'search-panel .search-panel-input',
  /** A result: a task, note, project or tag. */
  RESULT: 'search-panel .row',
  /** The "Done and archived · N" divider; selecting it shows that work. */
  DONE_TOGGLE: 'search-panel .done-toggle',
  HINT: 'search-panel .search-panel-hint',
  /** "Everywhere" or "In <project or tag>"; selecting it switches. */
  SCOPE_CHIP: 'search-panel .scope-chip',
} as const;

/**
 * Opens the search panel with its shortcut and waits until typing goes into
 * it. A panel still closing from an earlier pick has to be gone first: the
 * shortcut does nothing while one is open.
 */
export const openSearch = async (page: Page): Promise<Locator> => {
  await expect(page.locator(SEARCH.PANEL)).toHaveCount(0);
  await page.keyboard.press('Shift+F');
  const input = page.locator(SEARCH.INPUT);
  await expect(input).toBeFocused();
  return input;
};

export const searchFor = async (page: Page, term: string): Promise<Locator> => {
  const input = await openSearch(page);
  await input.fill(term);
  return input;
};

export const searchResult = (page: Page, text: string): Locator =>
  page.locator(SEARCH.RESULT).filter({ hasText: text });
