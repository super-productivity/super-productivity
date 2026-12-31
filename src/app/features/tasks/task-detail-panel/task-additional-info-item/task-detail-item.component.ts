import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostBinding,
  HostListener,
  inject,
  input,
  Input,
  linkedSignal,
  output,
} from '@angular/core';
import { MatRipple } from '@angular/material/core';
import {
  MatExpansionPanel,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
} from '@angular/material/expansion';
import { MatIcon } from '@angular/material/icon';
import { isInputElement } from '../../../../util/dom-element';

@Component({
  selector: 'task-detail-item',
  templateUrl: './task-detail-item.component.html',
  styleUrls: ['./task-detail-item.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatRipple,
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatIcon,
  ],
})
export class TaskDetailItemComponent {
  elementRef = inject(ElementRef);

  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() type: 'input' | 'fullSizeInput' | 'panel' = 'input';
  readonly taskId = input<string>();
  readonly expanded = linkedSignal({ source: this.taskId, computation: () => false });
  /**
   * The field's name. Rows show only icon and value, so the name is the icon's
   * tooltip and is read out before the value.
   */
  readonly label = input<string>();

  readonly collapseParent = output<void>();
  readonly keyPress = output<KeyboardEvent>();
  readonly editActionTriggered = output<void>();

  @HostBinding('tabindex') readonly tabindex: number = 0;

  @HostListener('keydown', ['$event']) onKeyDown(ev: KeyboardEvent): void {
    // Skip handling inside input elements
    const targetEl = ev.target as HTMLElement;
    if (isInputElement(targetEl)) return;

    this.keyPress.emit(ev);
    if (ev.code === 'Escape') {
      this.collapseParent.emit();
      return;
    }
    // Row keys act only when the row itself is focused: a nested control (remove
    // button, panel header, sub-task) keeps its own Enter/arrow behavior, or
    // Enter on the deadline's remove X would also open the deadline dialog.
    if (targetEl !== this.elementRef.nativeElement) return;

    // eslint-disable-next-line local-rules/require-ime-check -- only for the focused row
    if (ev.key === 'ArrowRight' || ev.key === 'Enter') {
      if (this.type === 'panel') {
        if (this.expanded()) {
          this.editActionTriggered.emit();
        } else {
          this.expanded.set(true);
        }
      } else {
        this.editActionTriggered.emit();
      }
    } else if (ev.key === 'ArrowLeft') {
      if (this.expanded()) {
        this.expanded.set(false);
      } else {
        this.collapseParent.emit();
      }
    }
  }

  focusEl(): void {
    this.elementRef.nativeElement.focus();
  }

  onInputItemClick(): void {
    this.editActionTriggered.emit();
    this.focusEl();
  }
}
