import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { forkJoin } from 'rxjs';
import { debounceTime, distinctUntilChanged, first, switchMap } from 'rxjs/operators';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { SyncWrapperService } from '../../../imex/sync/sync-wrapper.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { waitForSyncWindow } from '../../../util/wait-for-sync-window.operator';
import { selectAllRepeatableTaskWithSubTasks } from '../../tasks/store/task.selectors';
import { TaskWithSubTasks } from '../../tasks/task.model';
import { TaskRepeatCfg } from '../task-repeat-cfg.model';
import { selectAllTaskRepeatCfgs } from './task-repeat-cfg.selectors';
import { DateService } from '../../../core/date/date.service';
import { Log } from '../../../core/log';
import { DeletedTaskIssueSidecarService } from '../../issue/two-way-sync/deleted-task-issue-sidecar.service';
import { TODAY_TAG } from '../../tag/tag.const';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import {
  getLogicalDayOfRepeatInstance,
  getRepeatDueWithTime,
} from './get-repeat-due-with-time.util';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getRepeatDeadlineDay } from './get-repeat-deadline-day.util';
import { TaskTimeSyncService } from '../../tasks/task-time-sync.service';
import { getTaskPriority } from '../../tasks/task-priority.const';
import { selectConfigFeatureState } from '../../config/store/global-config.reducer';
import { TimeTrackingConfig } from '../../config/global-config.model';
import { getRepeatableTaskIdDay } from '../get-repeatable-task-id.util';
import { isRepeatInstanceFinishedEarly } from '../get-newest-repeat-instance.util';

const _sameStringSet = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((value, index) => value === sortedB[index]);
};

const _isNil = (v: unknown): boolean => v === null || v === undefined;

const _hasNoDeadlineFields = (
  task: Pick<TaskWithSubTasks, 'deadlineDay' | 'deadlineWithTime' | 'deadlineRemindAt'>,
): boolean =>
  _isNil(task.deadlineDay) &&
  _isNil(task.deadlineWithTime) &&
  _isNil(task.deadlineRemindAt);

// A cfg-derived deadline is template data; any other deadline is a user edit.
const _hasTemplateDeadline = (
  task: TaskWithSubTasks,
  cfg: TaskRepeatCfg,
  dueStr: string,
): boolean =>
  (task.deadlineDay ?? undefined) === getRepeatDeadlineDay(cfg, dueStr) &&
  _isNil(task.deadlineWithTime) &&
  _isNil(task.deadlineRemindAt);

const _hasTemplateSchedule = (
  task: TaskWithSubTasks,
  cfg: TaskRepeatCfg,
  dueStr: string,
  startOfNextDayDiffMs: number,
): boolean => {
  if (isValidSplitTime(cfg.startTime)) {
    // Must match the creation formula in TaskRepeatCfgService, or instances
    // stop being recognized as untouched and are never reaped.
    const expectedDueWithTime = getRepeatDueWithTime(
      cfg.startTime,
      dateStrToUtcDate(dueStr),
      startOfNextDayDiffMs,
    );
    // remindAt is deliberately NOT compared for a TIMED instance: there it is
    // app-managed, not a user edit. Dismissing a fired reminder clears it
    // (dismissReminderOnly — also dispatched when the reminder's task is
    // started or "Do not remind" is picked) and snoozing rewrites it
    // (reScheduleTaskWithTime, which keeps dueWithTime). So any instance whose
    // reminder was dismissed, started or snoozed became permanently unreapable
    // and skipOverdue silently piled up one leftover per occurrence. A
    // still-pending (future) remindAt is treated the same way on purpose:
    // keying deletion off Date.now() would make the verdict depend on when the
    // reaper happens to run. The scheduled time itself is still compared.
    const isScheduledTemplate =
      task.dueWithTime === expectedDueWithTime && _isNil(task.dueDay);
    // Day-planned instances keep the remindAt check: no in-app path sets a
    // reminder without a dueWithTime (planTaskForDay and unscheduleTask both
    // clear it), so one that is set came from PluginAPI.updateTask and is a
    // deliberate mark on this instance.
    const isBeforeScheduleActionTemplate =
      _isNil(task.dueWithTime) && task.dueDay === dueStr && _isNil(task.remindAt);

    return isScheduledTemplate || isBeforeScheduleActionTemplate;
  }

  return _isNil(task.dueWithTime) && task.dueDay === dueStr && _isNil(task.remindAt);
};

// Without a template estimate, setDefaultEstimateIfNonGiven$ fills in the
// global default on creation, so that value is still the template (#10202).
// 0 stays valid too: instances created before the default was set keep it.
const _isTemplateEstimate = (
  estimate: number | undefined,
  templateEstimate: number | undefined,
  globalDefault: number | null | undefined,
): boolean =>
  (estimate ?? 0) === (templateEstimate ?? 0) ||
  (!templateEstimate && !!globalDefault && estimate === globalDefault);

const _hasTemplateSubTasks = (
  task: TaskWithSubTasks,
  cfg: TaskRepeatCfg,
  timeTrackingCfg: TimeTrackingConfig,
): boolean => {
  const templates = cfg.shouldInheritSubtasks ? (cfg.subTaskTemplates ?? []) : [];
  if (task.subTasks.length !== templates.length) {
    return false;
  }
  return templates.every((template, index) => {
    const subTask = task.subTasks[index];
    return (
      !!subTask &&
      subTask.title === template.title &&
      _isTemplateEstimate(
        subTask.timeEstimate,
        template.timeEstimate,
        timeTrackingCfg.defaultEstimateSubTasks,
      ) &&
      (subTask.notes ?? '').trim() === (template.notes ?? '').trim() &&
      (subTask.attachments?.length ?? 0) === 0 &&
      _sameStringSet(subTask.tagIds ?? [], []) &&
      subTask.parentId === task.id &&
      subTask.projectId === (cfg.projectId || task.projectId) &&
      _isNil(subTask.remindAt) &&
      _hasNoDeadlineFields(subTask)
    );
  });
};

const _isUnmodifiedSkipOverdueInstance = (
  task: TaskWithSubTasks,
  cfg: TaskRepeatCfg,
  newestInstanceProjectId: string,
  dueStr: string,
  startOfNextDayDiffMs: number,
  timeTrackingCfg: TimeTrackingConfig,
): boolean =>
  task.title === (cfg.title ?? '') &&
  _isTemplateEstimate(
    task.timeEstimate,
    cfg.defaultEstimate,
    timeTrackingCfg.defaultEstimate,
  ) &&
  getTaskPriority(task.priority) === getTaskPriority(cfg.priority) &&
  _sameStringSet(
    task.tagIds ?? [],
    (cfg.tagIds ?? []).filter((tagId) => tagId !== TODAY_TAG.id),
  ) &&
  (task.notes ?? '').trim() === (cfg.notes ?? '').trim() &&
  (task.attachments?.length ?? 0) === 0 &&
  (cfg.projectId
    ? task.projectId === cfg.projectId
    : task.projectId === newestInstanceProjectId) &&
  _hasTemplateSchedule(task, cfg, dueStr, startOfNextDayDiffMs) &&
  _hasTemplateDeadline(task, cfg, dueStr) &&
  _hasTemplateSubTasks(task, cfg, timeTrackingCfg);

@Injectable()
export class TaskRepeatCleanupEffects {
  private _store = inject(Store);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _syncTriggerService = inject(SyncTriggerService);
  private _syncWrapperService = inject(SyncWrapperService);
  private _hydrationState = inject(HydrationStateService);
  private _deletedTaskIssueSidecar = inject(DeletedTaskIssueSidecarService);
  private _dateService = inject(DateService);
  private _taskTimeSync = inject(TaskTimeSyncService);

  /**
   * After initial sync + date change, detect and remove stale duplicate
   * repeatable task instances created by the sync duplication bug.
   *
   * Only acts when multiple active instances exist for the same repeatCfgId.
   * Keeps the newest instance and removes older ones that have no progress
   * (not done, no time spent, no subtask progress).
   *
   * A single overdue instance is never touched — this avoids false positives
   * where a user simply didn't finish yesterday's recurring task.
   *
   * Scope of grouping depends on the repeat config:
   * - Default configs: only SAME-DAY duplicates are collapsed (the sync bug).
   *   A previous-day overdue instance is deliberately kept (#7718).
   * - skipOverdue configs: instances are collapsed across ALL days, so the
   *   older empty overdue instance is reaped once a newer one exists. This is
   *   what makes "skip overdue instances" actually work for daily tasks, where
   *   today is always a scheduled day so the creation-time skip never fires
   *   (#7977). Instances with real progress are still preserved.
   *
   * Uses a 3s debounce to run AFTER createRepeatableTasksAndAddDueToday$ (1s debounce).
   * Uses afterInitialSyncDoneStrict$ to ensure sync has completed (including for SuperSync).
   */
  cleanupDuplicateRepeatInstances$ = createEffect(
    () => {
      return this._syncTriggerService.afterInitialSyncDoneStrict$.pipe(
        first(),
        switchMap(() =>
          this._globalTrackingIntervalService.todayDateStr$.pipe(
            distinctUntilChanged(),
            waitForSyncWindow(
              this._hydrationState,
              'TaskRepeatCleanupEffects:cleanupDuplicateRepeatInstances$',
            ),
            switchMap(() => this._syncWrapperService.afterCurrentSyncDoneOrSyncDisabled$),
            debounceTime(3000),
            switchMap(() => this._syncWrapperService.afterCurrentSyncDoneOrSyncDisabled$),
            switchMap(() =>
              forkJoin([
                this._store.select(selectAllRepeatableTaskWithSubTasks).pipe(first()),
                this._store.select(selectAllTaskRepeatCfgs).pipe(first()),
                this._store.select(selectConfigFeatureState).pipe(first()),
              ]),
            ),
            switchMap(([repeatableTasks, repeatCfgs, globalCfg]) => {
              const cfgById = new Map<string, TaskRepeatCfg>(
                repeatCfgs.map((c) => [c.id as string, c]),
              );
              const todayStr = this._dateService.todayStr();
              const startOfNextDayDiffMs = this._dateService.getStartOfNextDayDiffMs();

              // Group parent tasks.
              // - Default configs: key by (repeatCfgId, creation day). Two
              //   instances created on DIFFERENT days are not duplicates — they
              //   represent separate scheduled occurrences (e.g. yesterday's
              //   overdue instance + today's freshly-created instance). Only
              //   same-day collisions are the sync-bug we want to clean up
              //   (#7718). An instance with a deterministic id is its own
              //   occurrence and never a duplicate: its creation time, read in
              //   another timezone, can fall on a neighbouring day.
              // - skipOverdue configs: key by repeatCfgId alone so instances
              //   from earlier days collapse together and the empty overdue
              //   ones can be reaped once a newer one exists (#7977).
              const tasksByKey = new Map<string, TaskWithSubTasks[]>();
              for (const task of repeatableTasks) {
                if (task.parentId || !task.repeatCfgId) {
                  continue;
                }
                // Not a newer copy that replaces the overdue one yet
                if (isRepeatInstanceFinishedEarly(task, todayStr)) {
                  continue;
                }
                let key = `${task.repeatCfgId}|${getDbDateStr(task.created)}`;
                if (cfgById.get(task.repeatCfgId)?.skipOverdue) {
                  key = task.repeatCfgId;
                } else if (getRepeatableTaskIdDay(task.id, task.repeatCfgId)) {
                  key = task.id;
                }
                const group = tasksByKey.get(key);
                if (group) {
                  group.push(task);
                } else {
                  tasksByKey.set(key, [task]);
                }
              }

              const deleteTasks: TaskWithSubTasks[] = [];
              for (const [, tasks] of tasksByKey) {
                // Only act when the key has more than one instance — a single
                // (possibly overdue) instance is always kept.
                if (tasks.length <= 1) {
                  continue;
                }

                const cfg = cfgById.get(tasks[0].repeatCfgId as string);
                const isSkipOverdueGroup = !!cfg?.skipOverdue;

                // Sort by raw creation timestamp descending — true newest first.
                // (Same-day strings are tied, so sorting by ms picks an
                // unambiguous survivor.)
                tasks.sort((a, b) => b.created - a.created);

                // Keep the newest, consider deleting older ones
                for (let i = 1; i < tasks.length; i++) {
                  const task = tasks[i];
                  if (task.isDone) {
                    continue;
                  }
                  if (task.timeSpent > 0) {
                    continue;
                  }
                  const hasSubtaskProgress = task.subTasks.some(
                    (st) => st.isDone || st.timeSpent > 0,
                  );
                  if (hasSubtaskProgress) {
                    continue;
                  }

                  // For the cross-day skipOverdue group, "older" is not enough
                  // to reap: a planned-ahead future instance has a later
                  // creation time than today's, so only remove instances that
                  // are genuinely OVERDUE (due before today) — never today's or
                  // a future instance. And never discard a prior-day instance
                  // the user actually edited. _isUnmodifiedSkipOverdueInstance
                  // compares: title, timeEstimate, tagIds (excluding TODAY_TAG),
                  // notes, attachments (must be empty), projectId, and the
                  // subtask templates (title/timeEstimate/notes).
                  // Subtask *progress* (completion / timeSpent) is caught
                  // upstream by hasSubtaskProgress before this gate runs.
                  if (isSkipOverdueGroup) {
                    // logical day, so a late-night instance (#3378) keys to the
                    // day it was created for
                    const dueStr = task.dueWithTime
                      ? getLogicalDayOfRepeatInstance(
                          task.dueWithTime,
                          cfg?.startTime,
                          startOfNextDayDiffMs,
                        )
                      : (task.dueDay ?? null);
                    if (!dueStr || dueStr >= todayStr) {
                      continue;
                    }
                    // todayStr() switches an hour early on a fall-back night, so
                    // a late-night instance can still be ahead. Keep it (#12038).
                    if (task.dueWithTime && task.dueWithTime > Date.now()) {
                      continue;
                    }
                    if (
                      !cfg ||
                      !_isUnmodifiedSkipOverdueInstance(
                        task,
                        cfg,
                        tasks[0].projectId,
                        dueStr,
                        startOfNextDayDiffMs,
                        globalCfg.timeTracking,
                      )
                    ) {
                      continue;
                    }
                  }

                  deleteTasks.push(task);
                }
              }

              if (deleteTasks.length > 0) {
                const deleteTaskIds = deleteTasks.map(({ id }) => id);
                const taskSnapshots = [
                  ...new Map(
                    deleteTasks
                      .flatMap(({ subTasks, ...task }) => [task, ...subTasks])
                      .map((task) => [task.id, task]),
                  ).values(),
                ];
                const affectedTaskIds = taskSnapshots.map(({ id }) => id);
                Log.log(
                  '[TaskRepeatCleanupEffects] Removing stale duplicate repeat instances:',
                  affectedTaskIds,
                );
                this._deletedTaskIssueSidecar.set(
                  taskSnapshots
                    .filter((t) => !!t.issueId && !!t.issueType && !!t.issueProviderId)
                    .map((t) => ({
                      issueId: t.issueId!,
                      issueType: t.issueType!,
                      issueProviderId: t.issueProviderId!,
                    })),
                );
                taskSnapshots.forEach((task) => this._taskTimeSync.clearOne(task.id));
                this._store.dispatch(
                  TaskSharedActions.deleteTasks({
                    taskIds: deleteTaskIds,
                    tasks: taskSnapshots,
                  }),
                );
              }

              return [];
            }),
          ),
        ),
      );
    },
    { dispatch: false },
  );
}
