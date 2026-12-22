import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  viewChild,
  viewChildren,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../../t.const';
import { TaskPriorityIndicatorComponent } from '../../task-priority-indicator/task-priority-indicator.component';
import { ADD_TASK_BAR_FIELDS, AddTaskBarChoice } from '../add-task-bar.const';
import { AddTaskBarPanelService } from '../add-task-bar-panel.service';

/** Shows the choices of the AddTaskBarPanelService as one row or grid of buttons. */
@Component({
  selector: 'add-task-bar-panel',
  templateUrl: './add-task-bar-panel.component.html',
  styleUrl: './add-task-bar-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, TaskPriorityIndicatorComponent, TranslatePipe],
})
export class AddTaskBarPanelComponent {
  readonly panel = inject(AddTaskBarPanelService);

  /** What "More" offers besides the fields without a button. */
  readonly moreChoices = input<AddTaskBarChoice[]>([]);

  readonly picked = output<AddTaskBarChoice>();
  readonly closed = output<void>();

  readonly T = T;

  readonly labelKey = computed(() => {
    const field = this.panel.view()?.field;
    return !field || field === 'more'
      ? T.G.MORE_ACTIONS
      : ADD_TASK_BAR_FIELDS[field].labelKey;
  });
  readonly groups = computed(() => {
    const { field, grid = [], list = [] } = this.panel.view() ?? {};
    return [
      { isGrid: true, choices: grid },
      {
        isGrid: false,
        choices: field === 'more' ? [...list, ...this.moreChoices()] : list,
      },
    ].filter(({ choices }) => choices.length);
  });

  private readonly _panelEl = viewChild<ElementRef<HTMLElement>>('panelEl');
  private readonly _buttons = viewChildren<ElementRef<HTMLButtonElement>>('choiceEl');

  // In a list or column, the bar can be at the lower end of what is visible
  private readonly _showPanelEffect = afterRenderEffect(() =>
    this._panelEl()?.nativeElement.scrollIntoView({ block: 'nearest' }),
  );

  // Arrow keys can move the mark out of a long list's visible part
  private readonly _scrollToMarkEffect = afterRenderEffect(() => {
    const marked = this.panel.markedChoice();
    const index = this.groups()
      .flatMap(({ choices }) => choices)
      .findIndex((choice) => choice === marked);
    this._buttons()[index]?.nativeElement.scrollIntoView({ block: 'nearest' });
  });

  /** Moves the focus into the panel, to the set value if there is one. */
  focusChoice(): void {
    const buttons = this._getButtons();
    (buttons.find((button) => button.ariaPressed === 'true') ?? buttons[0])?.focus();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    // Letters are app shortcuts elsewhere
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closed.emit();
      return;
    }
    const next = this._getNextButton(event.key, event.target as HTMLButtonElement);
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  private _getButtons(): HTMLButtonElement[] {
    return this._buttons().map(({ nativeElement }) => nativeElement);
  }

  private _getNextButton(
    key: string,
    current: HTMLButtonElement,
  ): HTMLButtonElement | undefined {
    const buttons = this._getButtons();
    const index = buttons.indexOf(current);
    const { left, top } = current.getBoundingClientRect();
    const getDistance = (button: HTMLButtonElement): number => {
      const rect = button.getBoundingClientRect();
      // The closest row counts first, however wide the panel is
      const rowDistance = Math.abs(rect.top - top) * 10000;
      return rowDistance + Math.abs(rect.left - left);
    };
    const getClosest = (candidates: HTMLButtonElement[]): HTMLButtonElement | undefined =>
      candidates.sort((a, b) => getDistance(a) - getDistance(b))[0];

    switch (key) {
      case 'ArrowRight':
      case 'ArrowLeft': {
        const isForward =
          (key === 'ArrowRight') === (getComputedStyle(current).direction !== 'rtl');
        return buttons.at((index + (isForward ? 1 : -1)) % buttons.length);
      }
      case 'ArrowDown':
        return getClosest(
          buttons.filter((button) => button.getBoundingClientRect().top > top),
        );
      case 'ArrowUp':
        return getClosest(
          buttons.filter((button) => button.getBoundingClientRect().top < top),
        );
      default:
        // A letter jumps to the next choice that starts with it. "Enter", "Tab" and
        // the like are names of keys, which a title can start with as well.
        return key.length > 1 || key === ' '
          ? undefined
          : [...buttons.slice(index + 1), ...buttons.slice(0, index)].find((button) =>
              button.textContent?.trim().toLowerCase().startsWith(key.toLowerCase()),
            );
    }
  }
}
