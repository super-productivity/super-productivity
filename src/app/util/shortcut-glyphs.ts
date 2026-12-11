const ARROW_GLYPHS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

const ARROW_KEYS: Record<string, string> = Object.fromEntries(
  Object.entries(ARROW_GLYPHS).map(([key, glyph]) => [glyph, key]),
);

/**
 * Shows a shortcut's arrow keys as arrows ("Ctrl+Alt+ArrowUp" → "Ctrl+Alt+↑"),
 * so it fits a menu's shortcut hint, which truncates long text.
 */
export const toShortcutGlyphs = (shortcut: string | null | undefined): string =>
  (shortcut ?? '').replace(/Arrow(?:Up|Down|Left|Right)/g, (key) => ARROW_GLYPHS[key]);

/**
 * The shortcut behind a hint from `toShortcutGlyphs`: open menus run an item by
 * the shortcut its hint lists (`handleMenuItemHotkey`).
 */
export const fromShortcutGlyphs = (hint: string): string =>
  hint.replace(/[↑↓←→]/g, (glyph) => ARROW_KEYS[glyph]);
