import { inject, Injectable } from '@angular/core';
import { select, Store } from '@ngrx/store';
import {
  addTaskRepeatCfgToTask,
  deleteTaskRepeatCfgs,
  updateTaskRepeatCfg,
  updateTaskRepeatCfgs,
} from './store/task-repeat-cfg.actions';
import { firstValueFrom, Observable } from 'rxjs';
import {
  TaskRepeatCfg,
  TaskRepeatCfgCopy,
  TaskRepeatCfgState,
} from './task-repeat-cfg.model';
import { nanoid } from 'nanoid';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { MatDialog } from '@angular/material/dialog';
import { T } from '../../t.const';
import { first, take } from 'rxjs/operators';
import { TaskService } from '../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { TaskArchiveService } from '../archive/task-archive.service';
import { Task } from '../tasks/task.model';
import {
  selectRepeatCfgIdsWithUndoneInstance,
  selectTaskEntities,
} from '../tasks/store/task.selectors';
import { getNotesUpdatesForOpenCopies } from './series-notes.util';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { addSubTask } from '../tasks/store/task.actions';
import { WorkContextService } from '../work-context/work-context.service';
import { WorkContextType } from '../work-context/work-context.model';
import { isValidSplitTime } from '../../util/is-valid-split-time';
import { getRepeatDueWithTime } from './store/get-repeat-due-with-time.util';
import { remindOptionToMilliseconds } from '../tasks/util/remind-option-to-milliseconds';
import { getNewestPossibleDueDate } from './store/get-newest-possible-due-date.util';
import { getDbDateStr } from '../../util/get-db-date-str';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { getFirstOccurrenceStartDate } from './store/get-first-repeat-occurrence.util';
import { DateService } from '../../core/date/date.service';
import { isRepeatCfgPaused } from './is-repeat-cfg-paused.util';
import { isRepeatDayCompletable } from './is-repeat-day-completable.util';
import { TODAY_TAG } from '../tag/tag.const';
import {
  selectAllTaskRepeatCfgs,
  selectTaskRepeatCfgById,
  selectTaskRepeatCfgByIdAllowUndefined,
  selectTaskRepeatCfgFeatureState,
  selectAllUnprocessedTaskRepeatCfgs,
} from './store/task-repeat-cfg.selectors';
import {
  getRepeatableSubTaskId,
  getRepeatableTaskId,
  getRepeatInstanceDay,
} from './get-repeatable-task-id.util';
import { getDeadlineAutoPlanFields } from '../tasks/util/get-deadline-auto-plan-fields';
import { getRepeatDeadlineDay } from './store/get-repeat-deadline-day.util';
import { getTaskPriority } from '../tasks/task-priority.const';
import { addTaskToSection } from '../section/store/section.actions';
import { selectSectionFeatureState } from '../section/store/section.selectors';

@Injectable({
  providedIn: 'root',
})
export class TaskRepeatCfgService {
  private _store$ = inject<Store<TaskRepeatCfgState>>(Store);
  private _matDialog = inject(MatDialog);
  private _taskService = inject(TaskService);
  private _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private _taskArchiveService = inject(TaskArchiveService);
  private _workContextService = inject(WorkContextService);
  private _dateService = inject(DateService);

  // The notes of a series before an edit that asks "Update all instances?": on
  // the answer, the store only has the new ones.
  private _notesBeforeEdit?: { cfgId: string; notes: string | undefined };

  taskRepeatCfgs$: Observable<TaskRepeatCfg[]> = this._store$.pipe(
    select(selectAllTaskRepeatCfgs),
  );

  getAllUnprocessedRepeatableTasks$(dayDate: number): Observable<TaskRepeatCfg[]> {
    // ===> taskRepeatCfgs scheduled for today and not yet created already
    return this._store$
      .select(selectAllUnprocessedTaskRepeatCfgs, { dayDate })
      .pipe(first());
  }

  getTaskRepeatCfgById$(id: string): Observable<TaskRepeatCfg> {
    return this._store$.select(selectTaskRepeatCfgById, { id });
  }

  getTaskRepeatCfgByIdAllowUndefined$(id: string): Observable<TaskRepeatCfg | undefined> {
    return this._store$.select(selectTaskRepeatCfgByIdAllowUndefined, { id });
  }

  addTaskRepeatCfgToTask(
    taskId: string,
    projectId: string | null,
    taskRepeatCfg: Omit<TaskRepeatCfgCopy, 'id'>,
  ): string {
    // Note: First occurrence calculation and lastTaskCreationDay update
    // is handled by the updateTaskAfterMakingItRepeatable$ effect (#5594)
    const repeatCfgId = nanoid();
    this._store$.dispatch(
      addTaskRepeatCfgToTask({
        taskRepeatCfg: {
          ...taskRepeatCfg,
          // A WEEKLY mask can exclude its own startDate (Workdays picked on a
          // Saturday), and the repeat dialog derives every later quick-setting
          // change from the stored date — anchor it to the first day the
          // schedule actually lands on (#9488).
          startDate: getFirstOccurrenceStartDate(taskRepeatCfg),
          projectId,
          id: repeatCfgId,
        },
        taskId,
        startTime: taskRepeatCfg.startTime,
        remindAt: taskRepeatCfg.remindAt,
      }),
    );
    return repeatCfgId;
  }

  deleteTaskRepeatCfg(id: string): void {
    this._store$.dispatch(
      TaskSharedActions.deleteTaskRepeatCfg({
        taskRepeatCfgId: id,
      }),
    );
  }

  deleteTaskRepeatCfgsNoTaskCleanup(ids: string[]): void {
    this._store$.dispatch(deleteTaskRepeatCfgs({ ids }));
  }

  updateTaskRepeatCfg(
    id: string,
    changes: Partial<TaskRepeatCfg>,
    isUpdateAllTaskInstances: boolean = false,
  ): void {
    if (isUpdateAllTaskInstances && 'notes' in changes) {
      const cfg = this._store$.selectSignal(selectTaskRepeatCfgFeatureState)().entities[
        id
      ];
      this._notesBeforeEdit = { cfgId: id, notes: cfg?.notes };
    }
    this._store$.dispatch(
      updateTaskRepeatCfg({
        taskRepeatCfg: { id, changes },
        isAskToUpdateAllTaskInstances: isUpdateAllTaskInstances,
      }),
    );
  }

  /** "Update all instances" for notes: see getNotesUpdatesForOpenCopies. */
  updateNotesOfOpenCopies(cfgId: string, notes: string | undefined): void {
    if (this._notesBeforeEdit?.cfgId !== cfgId) {
      return;
    }
    getNotesUpdatesForOpenCopies(
      { id: cfgId, notes: this._notesBeforeEdit.notes },
      Object.values(this._store$.selectSignal(selectTaskEntities)()),
      notes,
    ).forEach((action) => this._store$.dispatch(action));
  }

  updateTaskRepeatCfgs(ids: string[], changes: Partial<TaskRepeatCfg>): void {
    this._store$.dispatch(updateTaskRepeatCfgs({ ids, changes }));
  }

  /**
   * Skips the occurrence on `dateStr` (#11699). Written as a field update of
   * `deletedInstanceDates`, not the `deleteTaskRepeatCfgInstance` action: conflict
   * resolution cannot read that op's change, so a rule edit or cursor update
   * made on another device at the same time replaced the whole series and
   * dropped either the skip or the edit. Two devices skipping different dates
   * at the same time still write the same field: the later list wins.
   */
  async deleteTaskRepeatCfgInstance(repeatCfgId: string, dateStr: string): Promise<void> {
    // The series as it is now, not a copy the caller holds: the skip is written
    // as the whole date list, so a stale copy would drop dates skipped since.
    const taskRepeatCfg = await firstValueFrom(
      this.getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId),
    );
    if (!taskRepeatCfg || taskRepeatCfg.deletedInstanceDates?.includes(dateStr)) {
      return;
    }
    this._store$.dispatch(this._getSkipDateAction(taskRepeatCfg, dateStr));
  }

  /**
   * Turns the occurrence on `dateStr` into a normal task (#11694): skips the
   * day in the series and adds the task the series would have created, without
   * a link to it. Unlike `createRepeatableTask` it leaves the creation cursor
   * (`lastTaskCreationDay`) alone, so the occurrences before `dateStr` are
   * still created.
   *
   * Copied from the series: what a new instance gets from the template (title,
   * notes, estimate, priority, project, tags), its time and reminder, and its
   * inherited subtasks. Deliberately not copied: the section of the previous
   * instance (the task is placed like any new task) and the back-dated
   * `created`, which the series needs for its duplicate check and day label.
   */
  async detachTaskRepeatCfgInstance(repeatCfgId: string, dateStr: string): Promise<void> {
    // The series as it is now, not a copy the caller holds: the skip is written
    // as the whole date list, so a stale copy would drop dates skipped since.
    const taskRepeatCfg = await firstValueFrom(
      this.getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId),
    );
    if (!taskRepeatCfg) {
      return;
    }
    const task = this._getTaskFromRepeatCfg(taskRepeatCfg, dateStr, false);
    [
      // Skip first: an interrupted detach then loses the occurrence instead of
      // leaving the task next to the occurrence the series still creates.
      // A field update (see deleteTaskRepeatCfgInstance): a dropped skip would
      // put a series instance next to the new task.
      this._getSkipDateAction(taskRepeatCfg, dateStr),
      this._getAddTaskAction(taskRepeatCfg, task),
      ...this._getScheduleActions(taskRepeatCfg, task, dateStrToUtcDate(dateStr)),
      // Random subtask ids: the deterministic ones dedupe a second creation
      // run of a series instance, which a detached task never has.
      ...this._getSubTaskActions(taskRepeatCfg, task, () => undefined),
    ].forEach((action) => this._store$.dispatch(action));
  }

  /** Whether `completeTaskRepeatCfgInstance` can finish this day of the series. */
  isInstanceCompletable(
    taskRepeatCfg: TaskRepeatCfg,
    dateStr: string | undefined,
  ): boolean {
    return isRepeatDayCompletable(
      taskRepeatCfg,
      dateStr,
      this._dateService.todayStr(),
      this._store$
        .selectSignal(selectRepeatCfgIdsWithUndoneInstance)()
        .includes(taskRepeatCfg.id),
    );
  }

  /**
   * Finishes the occurrence on `dateStr` before its day (#8452): adds the copy
   * the series would have created then, linked to it, and marks it done.
   *
   * Fixed dates: the day also goes on the skip list, or it would come again
   * once the done copy is archived. The creation cursor (`lastTaskCreationDay`)
   * stays, so the occurrences before `dateStr` are still created.
   *
   * After completion there is only one next date, and it is counted from the
   * day the task is done. So this adds today's copy, and completing that one
   * restarts the count (`updateStartDateOnComplete$`).
   *
   * Adds no second copy for a day that has one already (live or archived).
   */
  async completeTaskRepeatCfgInstance(
    repeatCfgId: string,
    dateStr: string,
  ): Promise<void> {
    const getCfg = (): Promise<TaskRepeatCfg | undefined> =>
      firstValueFrom(this.getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId));
    const isAfterCompletion = !!(await getCfg())?.repeatFromCompletionDate;
    const dayStr = isAfterCompletion ? this._dateService.todayStr() : dateStr;
    const [liveInstances, archivedInstances] = await Promise.all([
      firstValueFrom(this._taskService.getTasksWithSubTasksByRepeatCfgId$(repeatCfgId)),
      this._taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId(repeatCfgId),
    ]);

    // Read after the archive has loaded, as in deleteTaskRepeatCfgInstance: the
    // skip is written as the whole date list, so a stale copy would drop dates
    // skipped since. Also ends a second click on the same day.
    const taskRepeatCfg = await getCfg();
    if (
      !taskRepeatCfg ||
      !!taskRepeatCfg.repeatFromCompletionDate !== isAfterCompletion ||
      (isAfterCompletion
        ? taskRepeatCfg.lastTaskCreationDay === dayStr
        : taskRepeatCfg.deletedInstanceDates?.includes(dayStr))
    ) {
      return;
    }
    const created = dateStrToUtcDate(dayStr);
    // Noon, like the series' own copies: `created` labels the repeat day.
    created.setHours(12, 0, 0, 0);
    const markDayAction = isAfterCompletion
      ? updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: repeatCfgId,
            changes: {
              lastTaskCreation: created.getTime(),
              lastTaskCreationDay: dayStr,
            },
          },
        })
      : this._getSkipDateAction(taskRepeatCfg, dayStr);
    if (
      [...liveInstances, ...archivedInstances].some(
        (t) => getRepeatInstanceDay(t, repeatCfgId) === dayStr,
      )
    ) {
      // Finished before, but another device's list won over the one with this day.
      this._store$.dispatch(markDayAction);
      return;
    }

    // Set here instead of by a schedule action: that one would set a reminder
    // and announce a schedule for something that is done.
    const dueWithTime = this._getDueWithTime(taskRepeatCfg, created);
    const task: Task = {
      ...this._getTaskFromRepeatCfg(taskRepeatCfg, dayStr, true),
      created: created.getTime(),
      ...(dueWithTime ? { dueWithTime, dueDay: undefined } : {}),
    };
    // Built before the first dispatch, so the copy's ops go out back to back.
    const actions = [
      // First: an interrupted run then loses the occurrence instead of adding
      // it twice.
      markDayAction,
      this._getAddTaskAction(taskRepeatCfg, task),
      ...(await this._getAddToSectionsOfPreviousInstance(
        taskRepeatCfg,
        task.id,
        liveInstances,
      )),
      ...this._getSubTaskActions(taskRepeatCfg, task, (i) =>
        getRepeatableSubTaskId(task.id, i),
      ),
    ];
    actions.forEach((action) => this._store$.dispatch(action));
    // A change of its own, not part of the new task: when another device adds
    // the same copy, the done state wins in both orders.
    this._taskService.setDone(task.id);
  }

  /** The series' `deletedInstanceDates` with `dateStr` added, as a field update. */
  private _getSkipDateAction(
    taskRepeatCfg: TaskRepeatCfg,
    dateStr: string,
  ): ReturnType<typeof updateTaskRepeatCfg> {
    const skippedDates = taskRepeatCfg.deletedInstanceDates ?? [];
    return updateTaskRepeatCfg({
      taskRepeatCfg: {
        id: taskRepeatCfg.id,
        changes: { deletedInstanceDates: [...new Set([...skippedDates, dateStr])] },
      },
    });
  }

  async createRepeatableTask(
    taskRepeatCfg: TaskRepeatCfg,
    targetDayDate: number,
  ): Promise<void> {
    const actionsForRepeatCfg = await this._getActionsForTaskRepeatCfg(
      taskRepeatCfg,
      targetDayDate,
    );
    actionsForRepeatCfg.forEach((act) => {
      this._store$.dispatch(act);
    });
  }

  /**
   * Adds the copy of a past occurrence that was never created (#12243), e.g.
   * yesterday's daily copy when the app is first opened today, so a
   * notification Done can complete it. The copy is added open and built the
   * way the series builds it (deterministic ids, section, reminder, subtasks);
   * only the creation cursor is left alone. Another device that creates it
   * too then sends the same task ops, and the caller's Done stays a separate
   * field change that wins in both orders (an already-done or reduced copy
   * lost the Done to the other device's create). Accepted: device-dependent
   * fields (Today flag, active context, deadline auto-plan) can differ, and
   * then a create after the Done wins; that needs the devices on different days.
   *
   * Adds nothing if the series is gone or paused, the day was skipped, or a
   * copy for that day already exists (live or archived).
   *
   * @returns whether the copy was added
   */
  async addCopyOfPastOccurrence(repeatCfgId: string, dayStr: string): Promise<boolean> {
    const taskRepeatCfg = await firstValueFrom(
      this.getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId),
    );
    if (
      !taskRepeatCfg ||
      isRepeatCfgPaused(taskRepeatCfg, dayStr, this._dateService.todayStr()) ||
      taskRepeatCfg.deletedInstanceDates?.includes(dayStr)
    ) {
      return false;
    }
    const [liveInstances, archivedInstances] = await Promise.all([
      firstValueFrom(this._taskService.getTasksWithSubTasksByRepeatCfgId$(repeatCfgId)),
      this._taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId(repeatCfgId),
    ]);
    if (
      [...liveInstances, ...archivedInstances].some(
        (t) => getRepeatInstanceDay(t, repeatCfgId) === dayStr,
      )
    ) {
      return false;
    }

    const created = dateStrToUtcDate(dayStr);
    // Noon, like the series' own copies: `created` labels the repeat day.
    created.setHours(12, 0, 0, 0);
    const task: Task = {
      ...this._getTaskFromRepeatCfg(taskRepeatCfg, dayStr, true),
      created: created.getTime(),
    };
    // Built before the first dispatch, so the copy's ops go out back to back.
    const actions = [
      this._getAddTaskAction(taskRepeatCfg, task),
      ...(await this._getAddToSectionsOfPreviousInstance(
        taskRepeatCfg,
        task.id,
        liveInstances,
      )),
      // A past reminder is neither scheduled natively nor shown before the
      // caller's Done (mobile-notification.effects, reminder worker interval).
      ...this._getScheduleActions(taskRepeatCfg, task, created),
      ...this._getSubTaskActions(taskRepeatCfg, task, (i) =>
        getRepeatableSubTaskId(task.id, i),
      ),
    ];
    actions.forEach((action) => this._store$.dispatch(action));
    return true;
  }

  deleteTaskRepeatCfgWithDialog(id: string): void {
    this._matDialog
      .open(DialogConfirmComponent, {
        restoreFocus: true,
        data: {
          message: T.F.TASK_REPEAT.D_CONFIRM_REMOVE.MSG,
          okTxt: T.F.TASK_REPEAT.D_CONFIRM_REMOVE.OK,
        },
      })
      .afterClosed()
      .subscribe(async (isConfirm: boolean) => {
        if (isConfirm) {
          await this.deleteTaskRepeatCfg(id);
        }
      });
  }

  // NOTE: this is public for testing purposes only
  async _getActionsForTaskRepeatCfg(
    taskRepeatCfg: TaskRepeatCfg,
    targetDayDate: number,
  ): // NOTE: updateTaskRepeatCfg missing as there is no way to declare it as action type
  Promise<
    (
      | ReturnType<typeof TaskSharedActions.addTask>
      | ReturnType<typeof updateTaskRepeatCfg>
      | ReturnType<typeof TaskSharedActions.scheduleTaskWithTime>
      | ReturnType<typeof addSubTask>
      | ReturnType<typeof addTaskToSection>
    )[]
  > {
    // A paused series creates nothing. The day-change selectors already skip
    // it, but completing a copy of a paused wait-for-completion config calls
    // this directly (updateStartDateOnComplete$).
    const targetDayStr = getDbDateStr(targetDayDate);
    if (isRepeatCfgPaused(taskRepeatCfg, targetDayStr)) {
      return [];
    }

    // NOTE: there might be multiple configs in case something went wrong
    // we want to move all of them to the archive
    const existingTaskInstances: Task[] = await this._taskService
      .getTasksWithSubTasksByRepeatCfgId$(taskRepeatCfg.id as string)
      .pipe(take(1))
      .toPromise();

    if (!taskRepeatCfg.id) {
      throw new Error('No taskRepeatCfg.id');
    }

    const targetCreated = getNewestPossibleDueDate(
      taskRepeatCfg,
      new Date(targetDayDate),
    );

    // No occurrence is due yet (e.g., completing a waitForCompletion task on the same day
    // it was created). This is expected behavior, not an error.
    if (targetCreated === null) {
      return [];
    } else if (!targetCreated) {
      throw new Error('Unable to getNewestPossibleDueDate()');
    }

    // IMPORTANT: compute the actual target day first and base all other checks on it.
    // Using Date.now() caused duplicates when generating overdue instances because "today"
    // differs from the repeat day we are about to create.
    const targetDateStr = getDbDateStr(targetCreated);
    // Not a date that passed while the series was paused until a day.
    if (isRepeatCfgPaused(taskRepeatCfg, targetDateStr, targetDayStr)) {
      return [];
    }

    // Check if a task already exists for this day, by its deterministic ID or,
    // for legacy IDs, its creation date. We use `created` (immutable, set to noon
    // on the repeat-schedule day) instead of `dueDay` because dueDay is mutable —
    // planTasksForToday changes it when users reschedule overdue tasks to today,
    // causing false-positive duplicate matches (#6192).
    const repeatCfgId = taskRepeatCfg.id;
    const skippedDates = taskRepeatCfg.deletedInstanceDates ?? [];
    const taskAlreadyExists =
      existingTaskInstances.some(
        (taskI) => getRepeatInstanceDay(taskI, repeatCfgId) === targetDateStr,
      ) ||
      // A copy finished early (completeTaskRepeatCfgInstance) can be archived
      // before its day. Its day is on the skip list, but two devices that
      // write that list at the same time keep only one version of it. Without
      // any skipped day there was no early copy, so don't load the archive.
      (skippedDates.length > 0 &&
        !skippedDates.includes(targetDateStr) &&
        (await this._taskArchiveService.hasTask(
          getRepeatableTaskId(repeatCfgId, targetDateStr),
        )));

    if (taskAlreadyExists) {
      // Task already exists for this date. Still advance lastTaskCreationDay so
      // the transparent planner projection is suppressed. Without this update the
      // projection lingers when a concurrent addAllDueToday() call or a date-change
      // effect created the task first — the race leaves lastTaskCreationDay behind
      // the actual creation date. (#7923)
      return [
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: taskRepeatCfg.id as string,
            changes: {
              lastTaskCreation: targetCreated.getTime(),
              lastTaskCreationDay: targetDateStr,
            },
          },
        }),
      ];
    }
    // Check if this date is in the deleted instances list
    // NOTE: needs to run after deriving targetDateStr so deletions for overdue instances work.
    if (skippedDates.includes(targetDateStr)) {
      return [];
    }

    // If waitForCompletion is enabled, only create the next task after the previous one is completed
    if (taskRepeatCfg.waitForCompletion) {
      // Check both live and archived instances for uncompleted tasks
      const archivedInstances =
        await this._taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId(
          taskRepeatCfg.id,
        );
      const allInstances = [...existingTaskInstances, ...archivedInstances];
      const hasUncompletedInstances = allInstances.some((task) => !task.isDone);
      if (hasUncompletedInstances) {
        // Don't create the next task yet; wait for completion of the current instance
        // IMPORTANT: Do NOT update lastTaskCreationDay here - we haven't processed this occurrence
        return [];
      }
    }
    // If skipOverdue is enabled, silently skip instances that are in the past (before today).
    // We still dispatch updateTaskRepeatCfg to advance lastTaskCreationDay so that the same
    // overdue date is not re-evaluated on every subsequent app open (which would stall progress
    // permanently for non-daily or every-N-day schedules where today may not be a scheduled day).
    if (
      taskRepeatCfg.skipOverdue &&
      targetDateStr < getDbDateStr(new Date(targetDayDate))
    ) {
      return [
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: taskRepeatCfg.id,
            changes: {
              lastTaskCreation: targetCreated.getTime(),
              lastTaskCreationDay: targetDateStr,
            },
          },
        }),
      ];
    }

    const task = this._getTaskFromRepeatCfg(taskRepeatCfg, targetDateStr, true);
    const taskWithTargetDates: Task = {
      ...task,
      // NOTE if moving this to top isCreateNew check above would not work as intended
      // we use created also for the repeat day label for past tasks
      created: targetCreated.getTime(),
    };

    const createNewActions: (
      | ReturnType<typeof TaskSharedActions.addTask>
      | ReturnType<typeof updateTaskRepeatCfg>
      | ReturnType<typeof TaskSharedActions.scheduleTaskWithTime>
      | ReturnType<typeof addSubTask>
      | ReturnType<typeof addTaskToSection>
    )[] = [
      this._getAddTaskAction(taskRepeatCfg, taskWithTargetDates),
      // A separate action, not part of addTask: older clients apply addTask
      // without placing the task in a section, but all of them handle this.
      ...(await this._getAddToSectionsOfPreviousInstance(
        taskRepeatCfg,
        taskWithTargetDates.id,
        existingTaskInstances,
      )),
      updateTaskRepeatCfg({
        taskRepeatCfg: {
          id: taskRepeatCfg.id,
          changes: {
            lastTaskCreation: targetCreated.getTime(),
            lastTaskCreationDay: getDbDateStr(targetCreated),
          },
        },
      }),
    ];

    createNewActions.push(
      ...this._getScheduleActions(taskRepeatCfg, taskWithTargetDates, targetCreated),
      // Deterministic ids, so a second creation run for the same day is a
      // no-op instead of a second set of subtasks (#9728).
      ...this._getSubTaskActions(taskRepeatCfg, taskWithTargetDates, (i) =>
        getRepeatableSubTaskId(taskWithTargetDates.id, i),
      ),
    );

    return createNewActions;
  }

  /**
   * A new repeat instance goes into each project section that holds the
   * previous instance, right before it (#10812). TODAY sections are left out:
   * the previous instance is no longer due today, so it has already left
   * TODAY (`repairTodayTagConsistency$`) when the new one is created.
   */
  private async _getAddToSectionsOfPreviousInstance(
    taskRepeatCfg: TaskRepeatCfg,
    taskId: string,
    existingTaskInstances: Task[],
  ): Promise<ReturnType<typeof addTaskToSection>[]> {
    const projectId = taskRepeatCfg.projectId;
    if (!projectId) return [];
    let previous: Task | undefined;
    for (const candidate of existingTaskInstances) {
      if (candidate.id === taskId || candidate.parentId) continue;
      if (!previous || candidate.created > previous.created) previous = candidate;
    }
    if (!previous) return [];
    const previousId = previous.id;

    const sectionState = await this._store$
      .select(selectSectionFeatureState)
      .pipe(take(1))
      .toPromise();
    const actions: ReturnType<typeof addTaskToSection>[] = [];
    for (const id of (sectionState?.ids ?? []) as string[]) {
      const section = sectionState?.entities[id];
      const index = section?.taskIds.indexOf(previousId) ?? -1;
      if (
        !section ||
        index === -1 ||
        section.contextType !== WorkContextType.PROJECT ||
        section.contextId !== projectId
      ) {
        continue;
      }
      actions.push(
        addTaskToSection({
          sectionId: section.id,
          taskId,
          afterTaskId: index > 0 ? section.taskIds[index - 1] : null,
          sourceSectionId: null,
        }),
      );
    }
    return actions;
  }

  private _getAddTaskAction(
    taskRepeatCfg: TaskRepeatCfg,
    task: Task,
  ): ReturnType<typeof TaskSharedActions.addTask> {
    return TaskSharedActions.addTask({
      task,
      // Use the repeat config's projectId when available to ensure the task
      // is associated with the correct project regardless of which project is
      // currently active on this device. Falls back to active context for
      // tag-based repeat configs without a project.
      workContextType: taskRepeatCfg.projectId
        ? WorkContextType.PROJECT
        : (this._workContextService.activeWorkContextType as WorkContextType),
      workContextId: taskRepeatCfg.projectId
        ? taskRepeatCfg.projectId
        : (this._workContextService.activeWorkContextId as string),
      isAddToBacklog: false,
      isAddToBottom: taskRepeatCfg.order > 0,
      ...getDeadlineAutoPlanFields(
        this._dateService,
        task.deadlineDay,
        task.deadlineWithTime,
      ),
    });
  }

  /**
   * The time of the occurrence on `occurrenceDay`, or undefined when the series
   * has none.
   * NOTE: against the computed repeat day to avoid mismatched due dates.
   */
  private _getDueWithTime(
    taskRepeatCfg: TaskRepeatCfg,
    occurrenceDay: Date,
  ): number | undefined {
    return isValidSplitTime(taskRepeatCfg.startTime) && taskRepeatCfg.remindAt
      ? getRepeatDueWithTime(
          taskRepeatCfg.startTime as string,
          occurrenceDay,
          this._dateService.getStartOfNextDayDiffMs(),
        )
      : undefined;
  }

  private _getScheduleActions(
    taskRepeatCfg: TaskRepeatCfg,
    task: Task,
    occurrenceDay: Date,
  ): ReturnType<typeof TaskSharedActions.scheduleTaskWithTime>[] {
    const dateTime = this._getDueWithTime(taskRepeatCfg, occurrenceDay);
    if (!dateTime || !taskRepeatCfg.remindAt) {
      return [];
    }
    return [
      TaskSharedActions.scheduleTaskWithTime({
        task,
        dueWithTime: dateTime,
        remindAt: remindOptionToMilliseconds(dateTime, taskRepeatCfg.remindAt),
        isMoveToBacklog: false,
        // Only keep in today list if scheduled for today (#5594)
        isSkipAutoRemoveFromToday: this._dateService.isToday(dateTime),
      }),
    ];
  }

  private _getSubTaskActions(
    taskRepeatCfg: TaskRepeatCfg,
    parent: Task,
    getId: (index: number) => string | undefined,
  ): ReturnType<typeof addSubTask>[] {
    if (!taskRepeatCfg.shouldInheritSubtasks || !taskRepeatCfg.subTaskTemplates) {
      return [];
    }
    return taskRepeatCfg.subTaskTemplates.map((subTask, i) =>
      addSubTask({
        task: this._taskService.createNewTaskWithDefaults({
          title: subTask.title,
          id: getId(i),
          additional: {
            notes: subTask.notes ?? '',
            timeEstimate: subTask.timeEstimate ?? 0,
            parentId: parent.id,
            projectId: taskRepeatCfg.projectId || undefined,
            isDone: false, // Always start fresh
          },
        }),
        parentId: parent.id,
      }),
    );
  }

  private _getTaskFromRepeatCfg(
    taskRepeatCfg: TaskRepeatCfg,
    dueDay: string,
    isLinkedToSeries: boolean,
  ): Task {
    return this._taskService.createNewTaskWithDefaults({
      title: taskRepeatCfg.title,
      // The series recognises its instances by `repeatCfgId` and the
      // deterministic id; a detached task (#11694) gets neither, so rule
      // edits, wait-for-completion and the duplicate cleanup leave it alone.
      id: isLinkedToSeries ? getRepeatableTaskId(taskRepeatCfg.id, dueDay) : undefined,
      additional: {
        ...(isLinkedToSeries ? { repeatCfgId: taskRepeatCfg.id } : {}),
        timeEstimate: taskRepeatCfg.defaultEstimate || 0,
        priority: getTaskPriority(taskRepeatCfg.priority),
        projectId: taskRepeatCfg.projectId || undefined,
        notes: taskRepeatCfg.notes || '',
        dueDay,
        deadlineDay: getRepeatDeadlineDay(taskRepeatCfg, dueDay),
        tagIds: taskRepeatCfg.tagIds.filter((tagId) => tagId !== TODAY_TAG.id),
      },
    });
  }
}
