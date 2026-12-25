import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  output,
  signal,
  ViewChild,
} from '@angular/core';
import { SelectTaskComponent } from '../../tasks/select-task/select-task.component';
import { Task } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { MatButton, MatMiniFabButton } from '@angular/material/button';
import { fadeAnimation } from '../../../ui/animations/fade.ani';
import { MatIcon } from '@angular/material/icon';
import { isImeKeyEvent } from '../../../util/is-ime-key-event';
import { SimpleCounterService } from '../../simple-counter/simple-counter.service';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../simple-counter/simple-counter.model';
import { toSignal } from '@angular/core/rxjs-interop';
import { T } from '../../../t.const';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'focus-mode-task-selector',
  templateUrl: './focus-mode-task-selector.component.html',
  styleUrls: ['./focus-mode-task-selector.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [fadeAnimation],
  imports: [SelectTaskComponent, MatIcon, MatButton, MatMiniFabButton, TranslatePipe],
})
export class FocusModeTaskSelectorComponent implements AfterViewInit {
  protected readonly T = T;
  private readonly _taskService = inject(TaskService);
  private readonly _simpleCounterService = inject(SimpleCounterService);
  private readonly _enabledSimpleCounters = toSignal(
    this._simpleCounterService.enabledSimpleCounters$,
    { initialValue: [] as SimpleCounter[] },
  );

  readonly taskSelected = output<string>();
  readonly simpleCounterSelected = output<string>();
  readonly closed = output<void>();
  readonly isHabitSelectionEnabled = input(true);
  readonly selectableSimpleCounters = computed(() =>
    this._enabledSimpleCounters().filter(
      ({ type }) =>
        type === SimpleCounterType.StopWatch ||
        type === SimpleCounterType.RepeatedCountdownReminder,
    ),
  );

  currentTaskInputText = signal<string>('');

  @ViewChild(SelectTaskComponent, { read: ElementRef })
  selectTaskElementRef?: ElementRef;
  @ViewChild(SelectTaskComponent)
  selectTaskComponent?: SelectTaskComponent;

  private inputElement?: HTMLInputElement;

  ngAfterViewInit(): void {
    requestAnimationFrame(() => {
      this.inputElement =
        this.selectTaskElementRef?.nativeElement?.querySelector('input');
      this.inputElement?.focus();
      this.selectTaskComponent?.openPanel();
    });
  }

  onTaskChange(taskOrString: Task | string | null): void {
    // Track text input for later use
    if (typeof taskOrString === 'string') {
      this.currentTaskInputText.set(taskOrString);
      return; // Don't create task yet - wait for Enter or button click
    }

    // Task object selected from autocomplete
    if (taskOrString && typeof taskOrString === 'object') {
      this.currentTaskInputText.set('');
      this.taskSelected.emit(taskOrString.id);
    }
  }

  selectSimpleCounter(simpleCounterId: string): void {
    this.simpleCounterSelected.emit(simpleCounterId);
  }

  @HostListener('keydown.enter', ['$event'])
  handleEnter(event: KeyboardEvent): void {
    // Enter confirms an IME candidate before the task draft is finished.
    if (isImeKeyEvent(event)) return;
    if (this.selectTaskComponent?.isInCreateMode()) {
      event.preventDefault();
      this.createAndSelectTaskFromInput();
    }
  }

  onKeyDown(event: KeyboardEvent): void {
    // Escape cancels the candidate, not the task draft.
    if (isImeKeyEvent(event)) return;
    // Only handle Escape to close the task selector
    // Let the autocomplete and input handle all other keys naturally
    if (event.key === 'Escape') {
      event.stopPropagation();
      this.close();
    }
  }

  createAndSelectTaskFromInput(): void {
    // SelectTaskComponent hands its text over in an effect, which can run
    // after an Enter or click that follows the last keystroke too closely.
    const value: unknown = this.selectTaskComponent
      ? this.selectTaskComponent.taskSelectCtrl.value
      : this.currentTaskInputText();
    const taskTitle = typeof value === 'string' ? value.trim() : '';
    if (taskTitle) {
      const newTaskId = this._taskService.add(taskTitle, false, {});
      this.selectTaskComponent?.taskSelectCtrl.setValue('');
      this.currentTaskInputText.set('');
      this.taskSelected.emit(newTaskId);
    }
  }

  close(): void {
    this.closed.emit();
  }
}
