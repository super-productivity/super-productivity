import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  HostBinding,
  HostListener,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  Signal,
  viewChild,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { MatDialog } from '@angular/material/dialog';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { Task } from '../../tasks/task.model';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { PlannerActions } from '../../planner/store/planner.actions';
import { Store } from '@ngrx/store';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { ShortTimeHtmlPipe } from '../../../ui/pipes/short-time-html.pipe';
import { SelectTaskMinimalComponent } from '../../tasks/select-task/select-task-minimal/select-task-minimal.component';
import { devError } from '../../../util/dev-error';
import { SnackService } from '../../../core/snack/snack.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { DEFAULT_PLACEHOLDER_DURATION_MINUTES } from '../schedule-week/schedule-week-placeholder.util';

const DEFAULT_TIME_ESTIMATE_MS = DEFAULT_PLACEHOLDER_DURATION_MINUTES * 60 * 1000;

type Timeout = NodeJS.Timeout | number | undefined;

@Component({
  selector: 'create-task-placeholder',
  imports: [
    MatIcon,
    LocaleDatePipe,
    ShortTimeHtmlPipe,
    SelectTaskMinimalComponent,
    TranslatePipe,
  ],
  templateUrl: './create-task-placeholder.component.html',
  styleUrl: './create-task-placeholder.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CreateTaskPlaceholderComponent implements OnDestroy {
  T: typeof T = T;

  private _taskService = inject(TaskService);
  private _taskSchedulingService = inject(TaskSchedulingService);
  private _store = inject(Store);
  private readonly _matDialog = inject(MatDialog);
  private readonly _snackService = inject(SnackService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);

  // Exposed so the template can pass the reactive locale to the now-pure
  // `localeDate` pipe, preserving re-render on a locale change.
  readonly locale = this._dateTimeFormatService.currentLocale;

  isEditMode = input.required<boolean>();
  time = input<string>();
  date = input<string>();
  // Set when the user dragged out the block; it then becomes the task's estimate.
  durationMs = input<number | null>(null);

  // Task selection state
  selectedTask = signal<Task | null>(null);
  newTaskTitle = signal<string>('');
  isCreate = signal<boolean>(false);
  isForDayMode = signal<boolean>(false);
  due: Signal<number> = computed(() => {
    if (this.date() && this.time()) {
      // Log.log(this.date(), this.time());
      const formattedTime = this._formatTimeWithLeadingZero(this.time() as string);
      return new Date(`${this.date()}T${formattedTime}`).getTime();
    }
    return 0;
  });
  dueEnd: Signal<number> = computed(() => {
    const due = this.due();
    const durationMs = this.durationMs();
    return due && durationMs ? due + durationMs : 0;
  });

  editEnd = output<void>();

  readonly selectTaskMinimal = viewChild('selectTaskMinimal', { read: ElementRef });

  private _interactionState: 'Idle' | 'Editing' | 'Selecting' = 'Idle';
  private _blurTimeout: Timeout;
  private _selectionTimeout: Timeout;

  // Timeout constants for better maintainability
  private readonly BLUR_DELAY = 150;
  private readonly SELECTION_DELAY = 100;

  @HostBinding('class.edit-mode')
  get isEditModeClass(): boolean {
    return this.isEditMode();
  }

  @HostListener('click', ['$event'])
  onClick(event: MouseEvent): void {
    event.stopPropagation();
    this._setState('Editing');
    this._focusSelectTaskMinimal();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (this.isEditMode()) {
      const target = event.target as HTMLElement;
      // A tap on a dialog or its backdrop belongs to that overlay.
      if (
        !target.closest('create-task-placeholder, mat-option, .cdk-overlay-container')
      ) {
        this._closeAndReset();
      }
    }
  }

  constructor() {
    effect(() => {
      if (this.isEditMode()) {
        this._focusSelectTaskMinimal();
      } else {
        // A drag that closes this editor may reuse it for the next block: what
        // was typed, day planning, and the close its blur scheduled, must not
        // carry over.
        this._clearTimeouts();
        this._resetTaskState();
        this.isForDayMode.set(false);
        this._setState('Idle');
      }
    });
  }

  ngOnDestroy(): void {
    this._clearTimeouts();
    this.editEnd.emit();
  }

  async onTaskSelected(task: Task): Promise<void> {
    this._setState('Selecting');
    this.selectedTask.set(task);
    this.newTaskTitle.set('');
    this.isCreate.set(false);

    if (this.due()) {
      await this.addTask();
      this._closeAndReset();
    } else {
      this._setState('Idle');
    }
  }

  onTextChanged(text: string): void {
    this.isCreate.set(true);
    this.newTaskTitle.set(text);
    this.selectedTask.set(null);
  }

  onSimpleTaskInputBlur(): void {
    this._clearTimeouts();
    // A reminder takes focus temporarily and restores it when dismissed.
    if (this._interactionState === 'Idle' && !this._matDialog.openDialogs.length) {
      this._blurTimeout = window.setTimeout(() => this._closeAndReset(), this.BLUR_DELAY);
    }
  }

  private _clearTimeouts(): void {
    window.clearTimeout(this._blurTimeout);
    window.clearTimeout(this._selectionTimeout);
  }

  private _resetTaskState(): void {
    this.newTaskTitle.set('');
    this.selectedTask.set(null);
    this.isCreate.set(false);
  }

  private _setState(state: 'Idle' | 'Editing' | 'Selecting'): void {
    this._interactionState = state;
    if (state === 'Editing') {
      this._clearTimeouts();
    }
  }

  private _closeAndReset(): void {
    this._clearTimeouts();
    this._resetTaskState();
    this._setState('Idle');
    this.editEnd.emit();
  }

  onAutocompleteOpened(): void {
    this._setState('Editing');
  }

  onAutocompleteClosed(): void {
    // Add a small delay to ensure option selection is processed first
    this._selectionTimeout = setTimeout(() => {
      if (this._interactionState !== 'Selecting') {
        this._setState('Idle');
      }
    }, this.SELECTION_DELAY);
  }

  async onSelectTaskKeyDown(event: KeyboardEvent): Promise<void> {
    if (
      // eslint-disable-next-line local-rules/require-ime-check -- select-task-minimal keeps IME keys
      event.key === 'Enter' &&
      this.due() &&
      (this.selectedTask() || this.newTaskTitle())
    ) {
      await this.addTask();
      this._closeAndReset();
    } else if (event.key === 'Escape') {
      this._closeAndReset();
    } else if (event.key === '1' && event.ctrlKey) {
      this.isForDayMode.set(!this.isForDayMode());
    }
  }

  private _focusSelectTaskMinimal(): void {
    // Try immediate focus, fallback to next tick if needed
    if (!this._tryFocus()) {
      setTimeout(() => this._tryFocus(), 0);
    }
  }

  private _tryFocus(): boolean {
    const selectTaskInput =
      this.selectTaskMinimal()?.nativeElement?.querySelector('input');
    if (selectTaskInput) {
      selectTaskInput.focus();
      return true;
    }
    return false;
  }

  private async addTask(): Promise<void> {
    if (this.isCreate() && this.newTaskTitle()) {
      // Create new task
      await this.createNewTask(this.newTaskTitle());
    } else if (!this.isCreate() && this.selectedTask()) {
      // Schedule existing task
      await this.scheduleExistingTask(this.selectedTask()!);
    }
  }

  private async createNewTask(title: string): Promise<void> {
    try {
      if (this.isForDayMode()) {
        // Plan task for day (no specific time)
        const id = this._taskService.add(title, false, {
          timeEstimate: this.durationMs() ?? DEFAULT_TIME_ESTIMATE_MS,
        });
        const task = await this._taskService.getByIdOnce$(id).toPromise();
        if (!task) {
          throw new Error(`Failed to retrieve task after creation. Task ID: ${id}`);
        }
        this._store.dispatch(
          PlannerActions.planTaskForDay({
            task: task,
            day: getDbDateStr(this.due()),
          }),
        );
      } else {
        // Schedule task with specific time
        this._taskSchedulingService.addAndSchedule(
          title,
          {
            timeEstimate: this.durationMs() ?? DEFAULT_TIME_ESTIMATE_MS,
          },
          this.due(),
          this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
            DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
        );
      }
    } catch (error) {
      devError(`Failed to create or schedule task: ${error}`);
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.SCHEDULE.CREATE_TASK_FAILED,
      });
    }
  }

  private async scheduleExistingTask(task: Task): Promise<void> {
    if (this.isForDayMode()) {
      // Plan existing task for day
      this._store.dispatch(
        PlannerActions.planTaskForDay({
          task: task,
          day: getDbDateStr(this.due()),
        }),
      );
    } else {
      // Schedule existing task with specific time
      this._taskSchedulingService.scheduleTask(
        task,
        this.due(),
        this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
          DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
      );
    }
    this._applyChosenDuration(task);
  }

  // A parent's estimate is the sum of its subtasks', so a drawn block can't set it.
  // The block shows the time left (getTimeLeftForTask), so the drawn length is
  // added to the time already spent, as resizing a block changes the estimate.
  private _applyChosenDuration(task: Task): void {
    const durationMs = this.durationMs();
    if (!durationMs || task.subTaskIds.length) {
      return;
    }
    const timeEstimate = (task.timeSpent || 0) + durationMs;
    if (timeEstimate === task.timeEstimate) {
      return;
    }
    this._store.dispatch(
      TaskSharedActions.updateTask({
        task: { id: task.id, changes: { timeEstimate } },
      }),
    );
  }

  private _formatTimeWithLeadingZero(time: string): string {
    const [hours, minutes] = time.split(':').map(Number);
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
  }
}
