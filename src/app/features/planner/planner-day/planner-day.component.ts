import {
  ChangeDetectionStrategy,
  Component,
  computed,
  HostBinding,
  inject,
  Input,
} from '@angular/core';
import { T } from '../../../t.const';
import { TaskMultiSelectService } from '../../tasks/task-multi-select.service';
import { PlannerDay, ScheduleItem, ScheduleItemType } from '../planner.model';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragPreview,
  CdkDragStart,
  CdkDropList,
} from '@angular/cdk/drag-drop';
import { TaskCopy } from '../../tasks/task.model';
import { PlannerActions } from '../store/planner.actions';
import { selectPlannerState } from '../store/planner.selectors';
import { selectTasksConfig } from '../../config/store/global-config.reducer';
import { getPlannerDayIndex } from '../util/get-planner-day-index';
import { TODAY_TAG } from '../../tag/tag.const';
import { moveTaskInTodayList } from '../../work-context/store/work-context-meta.actions';
import { WorkContextType } from '../../work-context/work-context.model';
import { millisecondsDiffToRemindOption } from '../../tasks/util/remind-option-to-milliseconds';
import { Store } from '@ngrx/store';
import { MatDialog } from '@angular/material/dialog';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { DateService } from '../../../core/date/date.service';
import { combineDateAndTime } from '../../../util/combine-date-and-time';
import { DialogScheduleTaskComponent } from '../dialog-schedule-task/dialog-schedule-task.component';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { MatIcon } from '@angular/material/icon';
import { PlannerTaskComponent } from '../planner-task/planner-task.component';
import { PlannerRepeatProjectionComponent } from '../planner-repeat-projection/planner-repeat-projection.component';
import { PlannerDeadlineTaskComponent } from '../planner-deadline-task/planner-deadline-task.component';
import { AddTaskInlineComponent } from '../add-task-inline/add-task-inline.component';
import { NgClass, NgTemplateOutlet } from '@angular/common';
import { PlannerCalendarEventComponent } from '../planner-calendar-event/planner-calendar-event.component';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { RoundDurationPipe } from '../../../ui/pipes/round-duration.pipe';
import { ShortTimeHtmlPipe } from '../../../ui/pipes/short-time-html.pipe';
import { TranslatePipe } from '@ngx-translate/core';
import { ShortDate2Pipe } from '../../../ui/pipes/short-date2.pipe';
import { ProgressBarComponent } from '../../../ui/progress-bar/progress-bar.component';
import { dragDelayForTouch } from '../../../util/input-intent';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { ScheduleExternalDragService } from '../../schedule/schedule-week/schedule-external-drag.service';
import { safeFormatDate } from '../../../util/safe-format-date';
import { TaskMultiDragService } from '../../tasks/task-multi-drag.service';
import { TaskGroupDragPreviewComponent } from '../../tasks/task-group-drag-preview/task-group-drag-preview.component';
import { PlannerGroupDropService } from '../planner-group-drop.service';

@Component({
  selector: 'planner-day',
  templateUrl: './planner-day.component.html',
  styleUrl: './planner-day.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIcon,
    CdkDropList,
    PlannerTaskComponent,
    CdkDrag,
    CdkDragPreview,
    TaskGroupDragPreviewComponent,
    PlannerRepeatProjectionComponent,
    PlannerDeadlineTaskComponent,
    AddTaskInlineComponent,
    NgClass,
    NgTemplateOutlet,
    PlannerCalendarEventComponent,
    MsToStringPipe,
    RoundDurationPipe,
    ShortTimeHtmlPipe,
    TranslatePipe,
    ShortDate2Pipe,
    ProgressBarComponent,
  ],
})
export class PlannerDayComponent {
  protected readonly multiSelect = inject(TaskMultiSelectService);
  private _store = inject(Store);
  private _matDialog = inject(MatDialog);
  private _taskService = inject(TaskService);
  private _taskSchedulingService = inject(TaskSchedulingService);
  private _dateService = inject(DateService);
  private _layoutService = inject(LayoutService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _externalDragService = inject(ScheduleExternalDragService);
  protected readonly multiDrag = inject(TaskMultiDragService);
  private _groupDrop = inject(PlannerGroupDropService);
  private readonly _plannerState = this._store.selectSignal(selectPlannerState);
  private readonly _tasksConfig = this._store.selectSignal(selectTasksConfig);

  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() day!: PlannerDay;

  @HostBinding('attr.data-day') get dataDayAttr(): string | undefined {
    return this.day?.dayDate;
  }

  @HostBinding('attr.data-planner-selection-scope')
  get selectionScopeAttr(): string | undefined {
    return this.day?.dayDate;
  }

  protected readonly T = T;
  protected readonly SCHEDULE_ITEM_TYPE = ScheduleItemType;
  protected readonly dragDelayForTouch = dragDelayForTouch;
  // Lock Y-axis on small screens only — on wider screens the planner uses a
  // multi-column grid where cross-column dragging requires horizontal movement.
  protected readonly isXs = this._layoutService.isXs;

  // Precompute the weekday ('EEE') header label, keyed on the current locale.
  // Replaces a per-CD `| localeDate: 'EEE'` pipe. The parent tracks planner-day
  // by `day.dayDate`, so the instance (and thus `this.day.dayDate`) is stable
  // for its lifetime; only a locale change needs to recompute the label.
  protected readonly dayLabel = computed(() => {
    const isoTextLocale = this._dateTimeFormatService.isoTextLocale();
    return isoTextLocale
      ? parseDbDateStr(this.day.dayDate).toLocaleDateString(isoTextLocale, {
          weekday: 'short',
        })
      : safeFormatDate(
          this.day.dayDate,
          'EEE',
          this._dateTimeFormatService.currentLocale(),
        );
  });

  getProgressBarClass(percentage: number | undefined): string {
    if (!percentage) return 'bg-success';

    if (percentage > 95) {
      return 'bg-danger';
    } else if (percentage > 80) {
      return 'bg-warning';
    } else {
      return 'bg-success';
    }
  }

  // Register the drag so the side nav (projects, tags) and the schedule panel
  // can handle drops on them (#11210)
  onDragStarted(task: TaskCopy, ev: CdkDragStart): void {
    this.multiDrag.start(task, 'PLANNER');
    if (this._groupDrop.isGroupDrag()) {
      // The side nav moves the whole group to a project (TaskMultiDragService);
      // schedule-panel and tag drops stay single-card paths.
      this._externalDragService.setActiveTask(null, ev.source._dragRef);
      return;
    }
    this._taskService
      .getByIdWithSubTaskData$(task.id)
      .subscribe((taskWithSubTasks) =>
        this._externalDragService.setActiveTask(
          taskWithSubTasks ?? null,
          ev.source._dragRef,
        ),
      );
  }

  onDragEnded(): void {
    this.multiDrag.finish();
    this._externalDragService.setActiveTask(null);
  }

  // A group lands in a day's unscheduled list; times stay per-card edits.
  readonly acceptSingleCard = (): boolean => !this._groupDrop.isGroupDrag();

  // TODO correct type
  drop(
    targetList: 'TODO' | 'SCHEDULED',
    allItems: TaskCopy[] | ScheduleItem[],
    ev: CdkDragDrop<string, string, TaskCopy>,
  ): void {
    // the side nav or schedule panel already handled the drop; skip the reorder
    if (this._externalDragService.isCancelNextDrop()) {
      this._externalDragService.setCancelNextDrop(false);
      return;
    }
    // CDK also drops when the system takes the touch over (a call, a gesture).
    if (ev.event?.type === 'touchcancel') {
      return;
    }

    const newDay = ev.container.data;
    const task = ev.item.data;

    if (this._groupDrop.isGroupDrag()) {
      // Released outside every list, CDK still drops into the last list the
      // card entered (or its own): the group must stay where it was, not
      // gather on that day.
      if (targetList === 'TODO' && this._isReleasedOverList(ev)) {
        const currentCards = allItems as TaskCopy[];
        // Where CDK put the leader alone, in this list or coming from another.
        const orderedCards = currentCards.filter(({ id }) => id !== task.id);
        orderedCards.splice(ev.currentIndex, 0, task);
        this._groupDrop.drop(
          newDay,
          task.id,
          this._cardsOrderedWith(task, orderedCards).map(({ id }) => id),
          this._cardsOrderedWith(task, currentCards).map(({ id }) => id),
        );
      }
      return;
    }

    if (targetList === 'SCHEDULED') {
      if (ev.previousContainer !== ev.container) {
        this.editTaskReminderOrReScheduleIfPossible(task, ev.container.data);
      }
      return;
    } else if (targetList === 'TODO') {
      const isSameList = ev.previousContainer === ev.container;
      if (isSameList && ev.previousIndex === ev.currentIndex) {
        return;
      }
      if (!isSameList && task.dueWithTime && this._isReleasedBelowTasks(ev)) {
        this._rescheduleTask(task, dateStrToUtcDate(newDay));
        return;
      }

      const cardsAbove = this._cardsOrderedWith(
        task,
        (allItems as TaskCopy[])
          .filter(({ id }) => id !== task.id)
          .slice(0, ev.currentIndex),
      );
      const afterTaskId = cardsAbove.at(-1)?.id ?? null;
      const isToday = this.day.isToday;
      const dayIds = this._plannerState().days[newDay] ?? [];
      const targetIndex = isToday ? 0 : getPlannerDayIndex(dayIds, task.id, afterTaskId);

      if (!isSameList) {
        this._store.dispatch(
          PlannerActions.transferTask({
            task: task,
            prevDay: ev.previousContainer.data,
            newDay: newDay,
            targetIndex,
            today: this._dateService.todayStr(),
          }),
        );
      } else if (!isToday) {
        this._store.dispatch(
          PlannerActions.moveInList({
            targetDay: newDay,
            fromIndex: dayIds.indexOf(task.id),
            toIndex: targetIndex,
          }),
        );
      }
      // Today's cards are in the order of the TODAY tag, as in the group drop.
      if (isToday) {
        this._store.dispatch(
          moveTaskInTodayList({
            taskId: task.id,
            afterTaskId,
            src: 'UNDONE',
            target: 'UNDONE',
            workContextId: TODAY_TAG.id,
            workContextType: WorkContextType.TAG,
          }),
        );
      }
    }
  }

  // With completed tasks shown last, the stored order still mixes them with the open
  // ones, so a card can only be placed relative to cards of its own group.
  private _cardsOrderedWith(task: TaskCopy, cards: TaskCopy[]): TaskCopy[] {
    return this._tasksConfig()?.isPlannerDoneTasksLast
      ? cards.filter(({ isDone }) => isDone === task.isDone)
      : cards;
  }

  // CDK checks the list bounds cached before its placeholder grew the list;
  // the live bounds cover a release on the grown part.
  private _isReleasedOverList(ev: CdkDragDrop<string, string, TaskCopy>): boolean {
    if (ev.isPointerOverContainer) return true;
    const bounds = ev.container.element.nativeElement.getBoundingClientRect();
    return (
      ev.dropPoint.x >= bounds.left &&
      ev.dropPoint.x <= bounds.right &&
      ev.dropPoint.y >= bounds.top &&
      ev.dropPoint.y <= bounds.bottom
    );
  }

  // Only a drop among the untimed tasks takes a card's time away. A day without a
  // timed list has free space below them instead, where the card keeps its time.
  private _isReleasedBelowTasks(ev: CdkDragDrop<string, string, TaskCopy>): boolean {
    const addBtn = ev.container.element.nativeElement.querySelector('add-task-inline');
    return (
      !this.day.scheduledIItems.length &&
      !!addBtn &&
      ev.dropPoint.y > addBtn.getBoundingClientRect().top
    );
  }

  editTaskReminderOrReScheduleIfPossible(task: TaskCopy, newDay?: string): void {
    if (newDay) {
      const newDate = dateStrToUtcDate(newDay);
      if (task.dueWithTime) {
        this._rescheduleTask(task, newDate);
        return;
      }
    }

    this._matDialog.open(DialogScheduleTaskComponent, {
      data: {
        task,
        targetDay: newDay,
      },
    });
  }

  private _rescheduleTask(task: TaskCopy, newDate: Date): void {
    const dueWithTime = combineDateAndTime(
      newDate,
      new Date(task.dueWithTime as number),
      this._dateService.getStartOfNextDayDiffMs(),
    ).getTime();
    const selectedReminderCfgId = millisecondsDiffToRemindOption(
      task.dueWithTime as number,
      task.remindAt,
    );
    this._taskSchedulingService.scheduleTask(
      task,
      dueWithTime,
      selectedReminderCfgId,
      false,
      // a Planner move, like transferTask for an untimed task
      true,
    );
  }
}
