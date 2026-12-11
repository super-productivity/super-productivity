import { Pipe, PipeTransform } from '@angular/core';
import { toShortcutGlyphs } from '../../util/shortcut-glyphs';

/** A shortcut with its arrow keys as arrows; see `toShortcutGlyphs`. */
@Pipe({
  name: 'shortcutGlyphs',
})
export class ShortcutGlyphsPipe implements PipeTransform {
  transform(shortcut: string | null | undefined): string {
    return toShortcutGlyphs(shortcut);
  }
}
