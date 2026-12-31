import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../../t.const';
import { isImeKeyEvent } from '../../../../util/is-ime-key-event';

let nextTitleId = 0;

/**
 * A title shown as text that turns into a required text field to rename it,
 * a plain one at the text's own size (named by its placeholder and
 * `aria-label`), so the row keeps its height:
 * on a click (or the pencil), back to text on Enter or blur. An empty title
 * keeps the field, so it is never shown as empty text; its error shows only
 * once the user tries to leave it empty (Enter or Save), not on a blur.
 */
@Component({
  selector: 'view-editor-title',
  standalone: true,
  imports: [FormsModule, MatIcon, MatIconButton, MatTooltip, TranslatePipe],
  templateUrl: './view-editor-title.component.html',
  styleUrl: './view-editor-title.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ViewEditorTitleComponent {
  readonly title = input.required<string>();
  /** The field's label (translated), e.g. "Title" or "Column title". */
  readonly label = input.required<string>();
  /**
   * With a pencil button: the button is the keyboard control and the text
   * only a click target. Without: the text is the button.
   */
  readonly isPencilShown = input<boolean>(false);
  /** The dialog's first focus (`cdkFocusInitial`) goes to the text. */
  readonly isFocusInitial = input<boolean>(false);

  readonly titleChange = output<string>();

  protected readonly T = T;

  private readonly _injector = inject(Injector);
  private readonly _input = viewChild('model', { read: ElementRef });
  private readonly _textBtn = viewChild('textBtn', { read: ElementRef });

  // Renaming starts on a click and whenever the title is empty (a new view
  // or section); it only ends through `finish`, so typing doesn't end it.
  readonly isEditing = linkedSignal<string, boolean>({
    source: this.title,
    computation: (title, previous) => !title || (previous?.value ?? false),
  });

  // Set by Enter or Save on an empty title, cleared once it has one: a blur
  // alone doesn't flag it, nor does clearing it again.
  readonly isError = linkedSignal<string, boolean>({
    source: this.title,
    computation: (title, previous) => !title && (previous?.value ?? false),
  });
  readonly errorId = `view-editor-title-error-${nextTitleId++}`;

  edit(): void {
    this.isEditing.set(true);
    afterNextRender(() => this._input()?.nativeElement.focus(), {
      injector: this._injector,
    });
  }

  onKeydown(ev: KeyboardEvent): void {
    if (ev.key !== 'Enter' || isImeKeyEvent(ev)) return;
    ev.preventDefault();
    this.finish(true);
  }

  /**
   * Back to text, unless the title is empty: then the field stays, and on
   * Enter (`isRefocus`) its error shows.
   */
  finish(isRefocus: boolean = false): void {
    if (!this.isEditing()) {
      return;
    }
    if (!this.title()) {
      if (isRefocus) {
        this.isError.set(true);
      }
      return;
    }
    this.isEditing.set(false);
    if (isRefocus) {
      afterNextRender(() => this.focusText(), { injector: this._injector });
    }
  }

  /** Shows the error of an empty title; whether it has one. */
  isInvalid(): boolean {
    const isInvalid = !this.title();
    this.isError.set(isInvalid);
    return isInvalid;
  }

  focus(): void {
    if (this.isEditing()) {
      this._input()?.nativeElement.focus();
    } else {
      this.edit();
    }
  }

  focusText(): void {
    this._textBtn()?.nativeElement.focus();
  }
}
