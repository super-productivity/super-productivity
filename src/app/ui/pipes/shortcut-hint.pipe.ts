import { Pipe, PipeTransform } from '@angular/core';
import { toShortcutHint } from '../../util/shortcut-hint';

/** A configured shortcut as a menu hint ("Ctrl+Alt+↑"); see `toShortcutHint`. */
@Pipe({
  name: 'shortcutHint',
})
export class ShortcutHintPipe implements PipeTransform {
  transform(shortcut: string | null | undefined): string {
    return toShortcutHint(shortcut);
  }
}
