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
 * A configured shortcut as a menu hint, with arrow keys as glyphs
 * ("Ctrl+Alt+↑"): spelled out, "Ctrl+Alt+ArrowDown" doesn't fit a menu's
 * hint column and gets cut off.
 */
export const toShortcutHint = (shortcut: string | null | undefined): string =>
  (shortcut ?? '').replace(/Arrow(?:Up|Down|Left|Right)/g, (key) => ARROW_GLYPHS[key]);

/**
 * The shortcut behind a hint from `toShortcutHint`: open menus run an item by
 * the shortcut its hint lists (`handleMenuItemHotkey`).
 */
export const fromShortcutHint = (hint: string): string =>
  hint.replace(/[↑↓←→]/g, (glyph) => ARROW_KEYS[glyph]);
