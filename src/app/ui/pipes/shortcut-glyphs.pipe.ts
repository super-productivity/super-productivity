import { Pipe, PipeTransform } from '@angular/core';

const ARROW_GLYPHS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

/**
 * Shows a shortcut's arrow keys as arrows ("Ctrl+Alt+ArrowUp" → "Ctrl+Alt+↑"),
 * so it fits a menu's shortcut hint, which truncates long text.
 */
@Pipe({
  name: 'shortcutGlyphs',
})
export class ShortcutGlyphsPipe implements PipeTransform {
  transform(shortcut: string | null | undefined): string {
    return (shortcut ?? '').replace(
      /Arrow(?:Up|Down|Left|Right)/g,
      (key) => ARROW_GLYPHS[key],
    );
  }
}
