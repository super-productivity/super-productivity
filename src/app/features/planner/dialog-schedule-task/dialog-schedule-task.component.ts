import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
} from '@angular/material/dialog';
import {
  Task,
  TaskCopy,
  TaskReminderOption,
  TaskReminderOptionId,
} from '../../tasks/task.model';
import { T } from 'src/app/t.const';
import { Store } from '@ngrx/store';
import { PlannerActions } from '../store/planner.actions';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { SnackService } from '../../../core/snack/snack.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { truncate } from '../../../util/truncate';
import {
  TASK_REMINDER_OPTIONS,
  TASK_REMINDER_OPTIONS_WITHOUT_LONG_LEAD,
  toPersistableRemindOption,
} from './task-reminder-options.const';
import { FormsModule } from '@angular/forms';
import { millisecondsDiffToRemindOption } from '../../tasks/util/remind-option-to-milliseconds';
import { DateService } from '../../../core/date/date.service';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { RepeatSeriesOfferService } from '../../task-repeat-cfg/repeat-series-offer.service';
import { ReminderService } from '../../reminder/reminder.service';
import {
  getLogicalDayOfTimestamp,
  getRepeatDueWithTime,
} from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { normalizeClockStr } from '../../../util/normalize-clock-str';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { DateAdapter } from '@angular/material/core';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatFormField, MatLabel, MatPrefix } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { Log } from '../../../core/log';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import {
  selectAllTasksWithDueTimeSorted,
  selectCurrentTaskId,
} from '../../tasks/store/task.selectors';
import { selectTimelineConfig } from '../../config/store/global-config.reducer';
import { getTimeConflictTaskIds } from '../../tasks/util/get-time-conflict-task-ids';
import { isTaskOutsideWorkHours } from '../../tasks/util/is-task-outside-work-hours';
import { DateTimePickerComponent } from '../../../ui/datetime-picker/datetime-picker.component';
import { Observable, of } from 'rxjs';
import { distinctUntilChanged, map, switchMap } from 'rxjs/operators';
import { toSignal } from '@angular/core/rxjs-interop';
import { selectTaskRepeatCfgByIdAllowUndefined } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { getTaskRepeatInfoText } from '../../tasks/task-detail-panel/get-task-repeat-info-text.util';
import { ExactAlarmHintComponent } from '../../reminder/exact-alarm-hint/exact-alarm-hint.component';

@Component({
  selector: 'dialog-schedule-task',
  imports: [
    FormsModule,
    MatIcon,
    MatFormField,
    MatLabel,
    MatPrefix,
    MatInput,
    TranslatePipe,
    MatButton,
    MatDialogActions,
    MatDialogContent,
    DateTimePickerComponent,
    ExactAlarmHintComponent,
  ],
  templateUrl: './dialog-schedule-task.component.html',
  styleUrl: './dialog-schedule-task.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DialogScheduleTaskComponent implements AfterViewInit {
  data = inject<{
    task?: Task;
    targetDay?: string;
    targetTime?: string;
    isSelectDueOnly?: boolean;
    showQuickAccess?: boolean;
    /** Past days are selectable unless the caller sets a first day. */
    minDate?: Date | null;
    isSubmitOnQuickAccess?: boolean;
    /** Defaults to every task option; repeat configs pass a narrower list. */
    reminderOptions?: TaskReminderOption[];
  }>(MAT_DIALOG_DATA);
  private _matDialogRef = inject<MatDialogRef<DialogScheduleTaskComponent>>(MatDialogRef);
  private _matDialog = inject(MatDialog);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _cd = inject(ChangeDetectorRef);
  private _store = inject(Store);
  private _snackService = inject(SnackService);
  private _datePipe = inject(LocaleDatePipe);
  private _taskService = inject(TaskService);
  private _taskSchedulingService = inject(TaskSchedulingService);
  private _repeatSeriesOffer = inject(RepeatSeriesOfferService);
  private _reminderService = inject(ReminderService);
  private _translateService = inject(TranslateService);
  private _globalConfigService = inject(GlobalConfigService);
  private _dateService = inject(DateService);
  private readonly _dateAdapter = inject(DateAdapter);
  private readonly _tasksWithDueTimeSorted = this._store.selectSignal(
    selectAllTasksWithDueTimeSorted,
  );
  private readonly _timelineConfig = this._store.selectSignal(selectTimelineConfig);
  private readonly _currentTaskId = this._store.selectSignal(selectCurrentTaskId);

  // Wait for localization config to be loaded before rendering calendar
  // This ensures DateAdapter.getFirstDayOfWeek() returns the correct value
  readonly isConfigReady = computed(
    () => this._globalConfigService.localization() !== undefined,
  );

  T: typeof T = T;
  readonly DO_NOT_REMIND = TaskReminderOptionId.DoNotRemind;
  minDate = this.data.minDate ?? null;

  // A repeating task takes its reminder from the repeat config, which holds at
  // most a 1h lead; offering longer leads would silently drop back (#11816).
  readonly remindAvailableOptions = computed<TaskReminderOption[]>(() =>
    this._liveTask()?.repeatCfgId
      ? TASK_REMINDER_OPTIONS_WITHOUT_LONG_LEAD
      : (this.data.reminderOptions ?? TASK_REMINDER_OPTIONS),
  );
  task: TaskCopy | undefined = this.data.task;

  // Recurrence only applies to top-level, non-issue tasks (mirrors the panel's
  // Repeat row gating). Hidden in select-due-only mode, since that mode IS the
  // repeat dialog's own start-date picker and a repeat field there is circular.
  readonly canRepeat =
    !this.data.isSelectDueOnly &&
    !!this.data.task &&
    !this.data.task.parentId &&
    !this.data.task.issueId;

  // Reactive label for the repeat field. Tracks the live task in the store so it
  // flips from "does not repeat" to e.g. "Daily" the moment the repeat sub-dialog
  // saves, without closing this dialog.
  private _task$: Observable<Task | null> = this.data.task
    ? this._taskService.getByIdLive$(this.data.task.id)
    : of(null);
  // Live task from the store — used to open the repeat dialog with an up-to-date
  // repeatCfgId (the injected data.task is a frozen snapshot from dialog open).
  private _liveTask = toSignal(this._task$);
  readonly repeatCfgLabel = toSignal(
    this._task$.pipe(
      map((task) => task?.repeatCfgId ?? null),
      distinctUntilChanged(),
      switchMap((repeatCfgId) =>
        repeatCfgId
          ? this._store.select(selectTaskRepeatCfgByIdAllowUndefined, { id: repeatCfgId })
          : of(null),
      ),
      map((repeatCfg) => {
        if (!repeatCfg) {
          return null;
        }
        const [key, params] = getTaskRepeatInfoText(
          repeatCfg,
          this._dateTimeFormatService.currentLocale(),
          this._dateTimeFormatService,
          this._translateService,
        );
        return this._translateService.instant(key, params);
      }),
    ),
    { initialValue: null },
  );

  private _selectedDate = signal<Date | string | null>(null);
  private _selectedTime = signal<string | null>(null);
  selectedReminderCfgId!: TaskReminderOptionId;

  plannedDayForTask: string | null = null;

  todayStr = this._dateService.todayStr();
  // private _prevSelectedQuickAccessDate: Date | null = null;
  // private _prevQuickAccessAction: number | null = null;
  private _previewTaskId = '__schedule-preview__';
  private _repeatCfgCreatedInDialogId: string | null = null;
  private _isRepeatDialogOpen = false;

  private _defaultTaskRemindCfgId = computed(
    () =>
      (this._globalConfigService.cfg()?.reminder
        ?.defaultTaskRemindOption as TaskReminderOptionId) ??
      DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
  );
  get selectedDate(): Date | string | null {
    return this._selectedDate();
  }
  set selectedDate(value: Date | string | null) {
    this._selectedDate.set(value);
  }

  get selectedTime(): string | null {
    return this._selectedTime();
  }
  set selectedTime(value: string | null) {
    this._selectedTime.set(value);
  }

  // A `<input type="time">` can yield `HH:MM:SS` (macOS Chrome renders a seconds
  // segment even with step="60"); recover it to `HH:MM` so the time the user set
  // survives validation instead of being dropped or crashing the guard (#7802).
  private _normalizedTime = computed<string | null>(() => {
    const t = this._selectedTime();
    return t ? normalizeClockStr(t) : null;
  });

  plannedTimestamp = computed<number | null>(() => {
    const selectedDate = this._selectedDate();
    const normalizedTime = this._normalizedTime();
    // Out-of-range (`25:00`) or garbage values still fail validation here and
    // would otherwise crash getDateTimeFromClockString and bubble "Invalid clock
    // string" to the global error handler via scheduleWarnings (#7802).
    if (!selectedDate || !normalizedTime || !isValidSplitTime(normalizedTime)) {
      return null;
    }

    return getRepeatDueWithTime(
      normalizedTime,
      selectedDate as Date,
      this._dateService.getStartOfNextDayDiffMs(),
    );
  });
  scheduleWarnings = computed(() => {
    const plannedTimestamp = this.plannedTimestamp();
    if (!plannedTimestamp || this.data.isSelectDueOnly) {
      return {
        hasOverlap: false,
        isOutsideWorkHours: false,
      };
    }

    const task = this._liveTask() ?? this.task;
    const candidateTask = {
      id: this._previewTaskId,
      dueWithTime: plannedTimestamp,
      timeEstimate: task?.timeEstimate || 0,
      timeSpent: task?.timeSpent || 0,
      subTaskIds: task?.subTaskIds || [],
      isDone: false,
      projectId: task?.projectId || '',
      timeSpentOnDay: task?.timeSpentOnDay || {},
      attachments: task?.attachments || [],
      title: task?.title || '',
      tagIds: task?.tagIds || [],
      created: task?.created || 0,
    };
    const trackingTaskId = this._currentTaskId();
    const currentTaskId =
      task?.id === trackingTaskId ? this._previewTaskId : trackingTaskId;
    const now = Date.now();
    const conflictIds = getTimeConflictTaskIds(
      [
        ...this._tasksWithDueTimeSorted().filter(
          (scheduled) => scheduled.id !== task?.id,
        ),
        candidateTask,
      ],
      currentTaskId,
      now,
    );

    return {
      hasOverlap: conflictIds.has(this._previewTaskId),
      isOutsideWorkHours: isTaskOutsideWorkHours(
        candidateTask,
        this._timelineConfig(),
        currentTaskId,
        now,
      ),
    };
  });

  async ngAfterViewInit(): Promise<void> {
    // Handle case when task is provided
    if (this.data.task) {
      if (this.data.task.remindAt) {
        if (this.data.task.dueWithTime) {
          this.selectedReminderCfgId = millisecondsDiffToRemindOption(
            this.data.task.dueWithTime,
            this.data.task.remindAt,
          );
        }
      } else if (!this.data.task.dueWithTime) {
        this.selectedReminderCfgId = this._defaultTaskRemindCfgId();
      } else {
        this.selectedReminderCfgId = TaskReminderOptionId.DoNotRemind;
      }

      if (this.data.task.dueWithTime) {
        // dueWithTime is a UTC timestamp - Date constructor handles timezone conversion automatically
        // Do NOT add timezone offset here as it would double-apply the conversion (fixes #5515)
        // Show the logical day, or saving unchanged would push an early-morning
        // time (before a custom day start) one day later (#12012)
        this.selectedDate = dateStrToUtcDate(
          getLogicalDayOfTimestamp(
            this.data.task.dueWithTime,
            this._dateService.getStartOfNextDayDiffMs(),
          ),
        );
        this.selectedTime = new Date(this.data.task.dueWithTime).toLocaleTimeString(
          'en-GB',
          {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
        );
      } else {
        this.plannedDayForTask = this.data.task.dueDay || null;

        this.selectedDate = this.plannedDayForTask
          ? dateStrToUtcDate(this.plannedDayForTask)
          : null;
      }
    } else {
      this.selectedReminderCfgId = this._defaultTaskRemindCfgId();
    }

    if (this.data.targetDay) {
      this.selectedDate = dateStrToUtcDate(this.data.targetDay);
    }

    if (this.data.targetTime) {
      this.selectedTime = this.data.targetTime;
    }

    this._capReminderForRepeat();
    this._cd.detectChanges();
  }

  // Shows the lead the repeat config will actually use instead of a longer one
  // that is not on the list (and would be overwritten on the next series edit).
  private _capReminderForRepeat(): void {
    if (this._liveTask()?.repeatCfgId && this.selectedReminderCfgId) {
      this.selectedReminderCfgId = toPersistableRemindOption(this.selectedReminderCfgId);
    }
  }

  close(
    result:
      | boolean
      | {
          date: Date | null;
          time: string | null;
          remindOption: TaskReminderOptionId | null;
        } = false,
  ): void {
    this._matDialogRef.close(result);
  }

  dateSelected(newDate: Date): void {
    this.selectedDate = new Date(newDate);
  }

  async openRepeatDialog(): Promise<void> {
    // One click on the repeat field's label fires twice (on the label, then
    // forwarded to the input), and both would pass the await below before either
    // opens; set synchronously so only the first opens the dialog.
    if (this._isRepeatDialogOpen) {
      return;
    }
    // Use the live task, not the frozen dialog snapshot: if a repeat cfg was just
    // created here, re-opening must route to edit (via its repeatCfgId) instead of
    // creating a second, orphaning cfg.
    const task = this._liveTask() ?? this.data.task;
    if (!task) {
      return;
    }
    this._isRepeatDialogOpen = true;
    // Lazy import to avoid a static schedule-dialog <-> repeat-dialog module cycle,
    // matching how task.component / add-task-bar open this dialog.
    let DialogEditTaskRepeatCfgComponent;
    try {
      ({ DialogEditTaskRepeatCfgComponent } =
        await import('../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component'));
    } catch (e) {
      // A failed chunk load (e.g. offline) must not leave the field dead.
      this._isRepeatDialogOpen = false;
      throw e;
    }
    const selectedDate = this.selectedDate;
    const targetDate = selectedDate
      ? typeof selectedDate === 'string'
        ? selectedDate
        : getDbDateStr(selectedDate)
      : task.dueDay || getDbDateStr(task.dueWithTime || task.created);
    this._matDialog
      .open(DialogEditTaskRepeatCfgComponent, {
        restoreFocus: true,
        data: {
          task,
          // Only the exact config created inside this still-open schedule dialog
          // can safely skip the destructive removal warning.
          isRemoveConfirmationRequired:
            task.repeatCfgId !== this._repeatCfgCreatedInDialogId,
          initialStartDate: targetDate,
          targetDate,
          defaultRemindOption:
            this.selectedReminderCfgId &&
            toPersistableRemindOption(this.selectedReminderCfgId),
        },
      })
      .afterClosed()
      .subscribe((createdRepeatCfgId: unknown) => {
        this._isRepeatDialogOpen = false;
        if (typeof createdRepeatCfgId === 'string') {
          this._repeatCfgCreatedInDialogId = createdRepeatCfgId;
        }
        this._capReminderForRepeat();
        this._cd.markForCheck();
      });
  }

  remove(): void {
    // Only handle remove if task is provided
    if (!this.data.task) {
      this.close(false);
      return;
    }

    // apply live task data for snapshot
    const task = this._liveTask() ?? this.data.task;
    const { dueDay, dueWithTime, remindAt } = task;

    this._store.dispatch(
      TaskSharedActions.unscheduleTask({
        id: task.id,
        isSkipToast: true,
      }),
    );

    this._snackService.open({
      type: 'SUCCESS',
      msg: T.F.PLANNER.S.REMOVED_PLAN_DATE,
      translateParams: { taskTitle: truncate(task.title) },
      actionStr: T.G.UNDO,
      actionFn: () => this._restorePlanDate(task, dueDay, dueWithTime, remindAt),
    });
    this.close(true);
  }

  private _restorePlanDate(
    task: Task,
    dueDay: string | null | undefined = task.dueDay,
    dueWithTime: number | null | undefined = task.dueWithTime,
    remindAt: number | null | undefined = task.remindAt,
  ): void {
    if (dueWithTime) {
      this._store.dispatch(
        TaskSharedActions.reScheduleTaskWithTime({
          task,
          dueWithTime,
          remindAt: remindAt ?? undefined,
          isMoveToBacklog: false,
        }),
      );
    } else if (dueDay) {
      this._store.dispatch(
        PlannerActions.planTaskForDay({
          task,
          day: dueDay,
        }),
      );
    } else {
      this._store.dispatch(
        TaskSharedActions.unscheduleTask({ id: task.id, isSkipToast: true }),
      );
    }
  }

  private _showScheduleUndo(task: Task, day: string, dueWithTime?: number): void {
    const formattedDate =
      dueWithTime === undefined && day === this._dateService.todayStr()
        ? this._translateService.instant(T.G.TODAY_TAG_TITLE)
        : (this._datePipe.transform(
            dueWithTime ?? day,
            dueWithTime === undefined ? 'shortDate' : 'short',
          ) as string);
    this._snackService.open({
      type: 'SUCCESS',
      msg: T.F.PLANNER.S.TASK_SCHEDULED_FOR,
      ico: 'today',
      translateParams: { taskTitle: truncate(task.title), date: formattedDate },
      actionStr: T.G.UNDO,
      actionFn: () => this._restorePlanDate(task),
    });
  }

  async submit(): Promise<void> {
    if (!this.selectedDate) {
      Log.err('no selected date');
      return;
    }

    // If in select-due-only mode, return the selected values instead of dispatching actions
    if (this.data.isSelectDueOnly) {
      const normalizedTime = this._normalizedTime();
      this.close({
        date: this.selectedDate as Date,
        time: normalizedTime,
        remindOption:
          normalizedTime && isValidSplitTime(normalizedTime)
            ? this.selectedReminderCfgId
            : null,
      });
      return;
    }

    const newDayDate = new Date(this.selectedDate);
    const newDay = getDbDateStr(newDayDate);
    const taskBefore = this._liveTask() ?? this.data.task;

    this._handleReminderRemoval();

    // Treat genuinely malformed time the same as "no time": fall through to
    // day-only planning rather than crashing in _scheduleWithTime (#7802).
    const normalizedTime = this._normalizedTime();
    const hasValidTime = !!normalizedTime && isValidSplitTime(normalizedTime);
    let isScheduled = false;

    if (hasValidTime) {
      this._scheduleWithTime();
      isScheduled = !!taskBefore && !!this.plannedTimestamp();
    } else if (
      this.data.task &&
      this.data.task.dueDay === newDay &&
      // Only show info if there is no time set already
      !this.data.task.dueWithTime
    ) {
      const formattedDate =
        newDay == this._dateService.todayStr()
          ? this._translateService.instant(T.G.TODAY_TAG_TITLE)
          : (this._datePipe.transform(newDay, 'shortDate') as string);
      this._snackService.open({
        type: 'CUSTOM',
        ico: 'info',
        msg: T.F.PLANNER.S.TASK_ALREADY_PLANNED,
        translateParams: { date: formattedDate },
      });
    } else {
      await this._planForDay(newDay);
      isScheduled = !!taskBefore;
    }

    if (isScheduled && taskBefore) {
      const plannedTimestamp = hasValidTime ? this.plannedTimestamp() : null;
      this._showScheduleUndo(taskBefore, newDay, plannedTimestamp ?? undefined);
      // The repeat offer must be the last snackbar request: SnackService
      // debounces rendering, so a later schedule-undo snack would replace it.
      if (plannedTimestamp) {
        this._repeatSeriesOffer.offerTimeChange(
          this._liveTask() ?? taskBefore,
          plannedTimestamp,
          this.selectedReminderCfgId,
        );
      }
    }

    this.close(true);
  }

  private _handleReminderRemoval(): void {
    if (
      this.data.task &&
      this.selectedReminderCfgId === TaskReminderOptionId.DoNotRemind &&
      this.data.task.remindAt !== undefined
    ) {
      // NOT updateTask({ changes: { remindAt: undefined } }): JSON serialization
      // drops undefined-valued keys from the op payload, so that clear never
      // replayed on other devices (#9776). dismissReminderOnly clears remindAt
      // inside its reducer, which is deterministic on replay.
      this._store.dispatch(
        TaskSharedActions.dismissReminderOnly({ id: this.data.task.id }),
      );
    }
  }

  private _scheduleWithTime(): void {
    // Only schedule if task is provided and time is valid (submit() pre-validates;
    // belt-and-braces guard against direct callers / malformed paste — see #7802).
    const plannedTimestamp = this.plannedTimestamp();
    if (!this.data.task || !plannedTimestamp) {
      return;
    }

    const task = this.data.task;
    const newDate = new Date(plannedTimestamp);
    this._taskSchedulingService.scheduleTask(
      task,
      newDate.getTime(),
      this.selectedReminderCfgId,
      false,
    );
    // TODO if we want this, we should add it as an effect
    // const isTodayI = isToday(newDate);
    // if (isTodayI) {
    //   this.addToToday();
    // }
  }

  private async _planForDay(newDay: string): Promise<void> {
    // Only plan if task is provided
    if (!this.data.task) {
      return;
    }

    this._store.dispatch(
      PlannerActions.planTaskForDay({
        task: this.data.task,
        day: newDay,
        isShowSnack: false,
      }),
    );
  }

  onQuickAccessClick(option: 'today' | 'tomorrow' | 'nextWeek' | 'nextMonth'): void {
    // Every caller combines the time on a logical day (#12012), so start from
    // logical today
    const tDate = this._dateService.getLogicalTodayDate();
    tDate.setMinutes(0, 0, 0);

    switch (option) {
      case 'today':
        this.selectedDate = tDate;
        break;
      case 'tomorrow':
        const tomorrow = tDate;
        tomorrow.setDate(tomorrow.getDate() + 1);
        this.selectedDate = tomorrow;
        break;
      case 'nextWeek':
        const nextFirstDayOfWeek = tDate;
        const dayOffset =
          (this._dateAdapter.getFirstDayOfWeek() -
            this._dateAdapter.getDayOfWeek(nextFirstDayOfWeek) +
            7) %
            7 || 7;
        nextFirstDayOfWeek.setDate(nextFirstDayOfWeek.getDate() + dayOffset);
        this.selectedDate = nextFirstDayOfWeek;
        break;
      case 'nextMonth':
        const nextMonth = tDate;
        nextMonth.setDate(1);
        nextMonth.setMonth(nextMonth.getMonth() + 1);
        this.selectedDate = nextMonth;
        break;
    }

    if (this.data.isSubmitOnQuickAccess !== false) {
      this.submit();
    }
  }
}
