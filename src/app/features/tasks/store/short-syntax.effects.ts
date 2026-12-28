import { Injectable, inject } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { Action } from '@ngrx/store';
import { addNewTagsFromShortSyntax, addSubTask } from './task.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  catchError,
  concatMap,
  filter,
  map,
  mapTo,
  mergeMap,
  tap,
  withLatestFrom,
} from 'rxjs/operators';
import { GlobalConfigService } from '../../config/global-config.service';
import { unique } from '../../../util/unique';
import { TaskService } from '../task.service';
import { RepeatSeriesOfferService } from '../../task-repeat-cfg/repeat-series-offer.service';
import { concat, defer, EMPTY, from, of } from 'rxjs';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { shortSyntaxForNewWords } from '../util/short-syntax-for-new-words';
import { IssueSharedTitleService } from '../../issue/two-way-sync/issue-shared-title.service';
import { remindOptionToMilliseconds } from '../util/remind-option-to-milliseconds';
import { getDeadlineAutoPlanFields } from '../util/get-deadline-auto-plan-fields';
import { environment } from '../../../../environments/environment';
import { SnackService } from '../../../core/snack/snack.service';
import { T } from '../../../t.const';
import { MatDialog } from '@angular/material/dialog';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { getNewTagsConfirmData } from '../util/get-new-tags-confirm';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { WorkContextService } from '../../work-context/work-context.service';
import { DateService } from '../../../core/date/date.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';

import { INBOX_PROJECT } from '../../project/project.const';
import { devError } from '../../../util/dev-error';
import { TaskLog } from '../../../core/log';
import { TaskTimeSyncService } from '../task-time-sync.service';

@Injectable()
export class ShortSyntaxEffects {
  private _actions$ = inject(LOCAL_ACTIONS);
  private _taskService = inject(TaskService);
  private _repeatSeriesOffer = inject(RepeatSeriesOfferService);
  private _tagService = inject(TagService);
  private _projectService = inject(ProjectService);
  private _globalConfigService = inject(GlobalConfigService);
  private _snackService = inject(SnackService);
  private _matDialog = inject(MatDialog);
  private _layoutService = inject(LayoutService);
  private _workContextService = inject(WorkContextService);
  private _dateService = inject(DateService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _taskTimeSyncService = inject(TaskTimeSyncService);
  private _issueSharedTitleService = inject(IssueSharedTitleService);

  shortSyntax$ = createEffect(() =>
    this._actions$.pipe(
      ofType(TaskSharedActions.addTask, TaskSharedActions.updateTask, addSubTask),
      filter((action): boolean => {
        if (action.isIgnoreShortSyntax) {
          return false;
        }
        // addTask and addSubTask always carry a full title to parse; only
        // updateTask is gated to title-only changes below.
        if (action.type !== TaskSharedActions.updateTask.type) {
          return true;
        }
        const changeProps = Object.keys(action.task.changes);
        // we only want to execute this for task title updates
        return changeProps.length === 1 && changeProps[0] === 'title';
      }),
      // dirty fix to execute this after setDefaultProjectId$ effect
      concatMap((originalAction) => {
        return this._taskService.getByIdOnce$(originalAction.task.id as string).pipe(
          map((task) => ({
            task,
            originalAction,
          })),
        );
      }),
      filter(({ task }) => !!task),
      withLatestFrom(
        this._tagService.tagsNoMyDayAndNoList$,
        this._projectService.list$,
        this._globalConfigService.tasks$.pipe(
          map((tasks) => tasks.defaultProjectId),

          concatMap((defaultProjectId) => {
            if (this._workContextService.activeWorkContextId === INBOX_PROJECT.id) {
              // if we are in the INBOX project, we do not need to fetch the default project, since it is not used in this context
              return of(null);
            }

            return defaultProjectId
              ? this._projectService.getByIdOnce$(defaultProjectId).pipe(
                  tap((project) => {
                    if (!project) {
                      // to avoid further data inconsistencies
                      throw new Error('Default Project not found');
                    }
                  }),
                  mapTo(defaultProjectId),
                  catchError(() => {
                    devError('Default Project not found, using null instead');
                    return of(null);
                  }),
                )
              : of(null);
          }),
        ),
      ),
      // One by one: a title with a date takes longer to parse, and pasted lines
      // have to arrive in their order.
      concatMap(([{ task, originalAction }, tags, projects, defaultProjectId]) => {
        // Guard: task may have been archived/deleted while the effect was in flight
        // (e.g., a concurrent sync applied a moveToArchive op). Skip processing
        // to prevent "Cannot read properties of undefined" errors.
        if (!task) {
          return EMPTY;
        }
        const isReplaceTagIds = originalAction.type === TaskSharedActions.updateTask.type;
        return from(
          // A title edit of a task whose title syncs both ways parses only the
          // words typed since the shared title; the rest stay text for everyone.
          (isReplaceTagIds
            ? this._issueSharedTitleService.getSharedTitle(task)
            : Promise.resolve(undefined)
          )
            .then((sharedTitle) =>
              shortSyntaxForNewWords(
                sharedTitle,
                task,
                this._globalConfigService?.cfg()?.shortSyntax ||
                  DEFAULT_GLOBAL_CONFIG.shortSyntax,
                tags,
                projects,
                undefined,
                isReplaceTagIds ? 'replace' : 'combine',
                false,
                this._dateTimeFormatService.dateInputLocale(),
                this._dateService.todayStr(),
              ),
            )
            .then((r) => {
              if (environment.production) {
                TaskLog.log('shortSyntax', {
                  taskId: task.id,
                  hasResult: !!r,
                  changedFields: r ? Object.keys(r.taskChanges) : [],
                  attachmentCount: r?.attachments.length ?? 0,
                  projectId: r?.projectId,
                });
              }
              const isAddDefaultProjectIfNecessary: boolean =
                !!defaultProjectId &&
                !task.projectId &&
                !task.parentId &&
                task.projectId !== defaultProjectId &&
                originalAction.type === TaskSharedActions.addTask.type;

              if (!r) {
                if (isAddDefaultProjectIfNecessary) {
                  return [
                    TaskSharedActions.moveToOtherProject({
                      task: { ...task, subTasks: [] },
                      targetProjectId: defaultProjectId as string,
                    }),
                  ];
                }
                return [] as Action[];
              }

              const actions: Action[] = [];
              const { taskChanges, attachments } = r;
              // A new task keeps its position in the lists its title puts it into.
              const isAddToBottom =
                originalAction.type === TaskSharedActions.addTask.type
                  ? originalAction.isAddToBottom
                  : undefined;

              // Build scheduling info from parsed short syntax
              let schedulingInfo:
                | {
                    day?: string;
                    isAddToTop?: boolean;
                    dueWithTime?: number;
                    remindAt?: number | null;
                    isMoveToBacklog?: boolean;
                  }
                | undefined;

              if (taskChanges.dueWithTime && !taskChanges.remindAt) {
                const { dueWithTime } = taskChanges;
                if (taskChanges.hasPlannedTime === false) {
                  // Plan for day only (no specific time)
                  const plannedDay = new Date(dueWithTime);
                  schedulingInfo = {
                    day: getDbDateStr(plannedDay),
                    isAddToTop: isAddToBottom === false,
                  };
                } else {
                  // Schedule with specific time
                  schedulingInfo = {
                    dueWithTime,
                    remindAt: remindOptionToMilliseconds(
                      dueWithTime,
                      this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
                        DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
                    ),
                    isMoveToBacklog: false,
                  };
                }
              }

              // Determine target project
              let targetProjectId: string | undefined;
              if (r.projectId && r.projectId !== task.projectId && !task.parentId) {
                if (task.repeatCfgId) {
                  this._snackService.open({
                    ico: 'warning',
                    msg: T.F.TASK.S.CANNOT_ASSIGN_PROJECT_FOR_REPEATABLE_TASK,
                  });
                } else {
                  targetProjectId = r.projectId;
                }
              } else if (isAddDefaultProjectIfNecessary) {
                targetProjectId = defaultProjectId as string;
              }

              // Build task changes including tagIds update
              const tagIds: string[] = [...(r.taskChanges.tagIds || task.tagIds)];
              const isEqualTags =
                tagIds.length === task.tagIds.length &&
                tagIds.every((id, i) => id === task.tagIds[i]);
              const finalTaskChanges = { ...taskChanges };
              if (tagIds && tagIds.length && !isEqualTags) {
                finalTaskChanges.tagIds = unique(tagIds);
                // title edits only: a new occurrence's tags come from its series.
                // Not via TaskService.updateTags (the offer's home for all other
                // tag edits): that would split the atomic applyShortSyntax op.
                if (isReplaceTagIds) {
                  this._repeatSeriesOffer.offerTagChange(task, finalTaskChanges.tagIds);
                }
              }

              // Add parsed URL attachments to task (merge with existing)
              if (attachments.length > 0) {
                finalTaskChanges.attachments = [
                  ...(task.attachments || []),
                  ...attachments,
                ];
              }

              // A date-only deadline must stay all-day in title edits, just as in
              // the add bar.
              if (
                finalTaskChanges.hasDeadlineTime === false &&
                finalTaskChanges.deadlineWithTime
              ) {
                finalTaskChanges.deadlineDay = getDbDateStr(
                  finalTaskChanges.deadlineWithTime,
                );
                finalTaskChanges.deadlineWithTime = null;
              }

              // Use compound action for atomic state update
              const autoPlanFields = getDeadlineAutoPlanFields(
                this._dateService,
                finalTaskChanges.deadlineDay,
                finalTaskChanges.deadlineWithTime,
              );

              delete finalTaskChanges.hasDeadlineTime;
              delete finalTaskChanges.dueTimeStr;
              delete finalTaskChanges.isDueTimeOnly;

              // The parser writes an absolute per-day total. Persist any earlier
              // additive timer batch first so replay observes the same order as
              // the live store: delta, then absolute replacement.
              if (finalTaskChanges.timeSpentOnDay) {
                this._taskTimeSyncService.flushOne(task.id);
              }

              actions.push(
                TaskSharedActions.applyShortSyntax({
                  task,
                  taskChanges: finalTaskChanges,
                  targetProjectId,
                  schedulingInfo,
                  isAddToBottom,
                  ...autoPlanFields,
                  // An import brings its title along; nobody typed the date in it.
                  ...(originalAction.type !== TaskSharedActions.updateTask.type &&
                  originalAction.task.issueId
                    ? { isIndirectDateChange: true }
                    : {}),
                }),
              );

              // New tag creation requires user confirmation, so remains separate
              if (r.newTagTitles.length) {
                actions.push(
                  addNewTagsFromShortSyntax({
                    taskId: task.id,
                    newTitles: r.newTagTitles,
                  }),
                );
              }

              return actions;
            }),
        ).pipe(mergeMap((actions) => actions));
      }),
    ),
  );

  shortSyntaxAddNewTags$ = createEffect(() =>
    this._actions$.pipe(
      ofType(addNewTagsFromShortSyntax),
      // needed cause otherwise task gets the focus after blur & hide
      tap((v) => this._layoutService.hideAddTaskBar()),
      concatMap(({ taskId, newTitles }) => {
        //Making sure the user isnt trying to create two tags with the same name
        const uniqueNewTitles = [...new Set(newTitles)];

        return this._matDialog
          .open(DialogConfirmComponent, {
            restoreFocus: true,
            autoFocus: true,
            data: getNewTagsConfirmData(uniqueNewTitles),
          })
          .afterClosed()
          .pipe(
            // NOTE: it is important to get a fresh task here, since otherwise we might run into #3728
            withLatestFrom(this._taskService.getByIdOnce$(taskId)),
            mergeMap(([isConfirm, task]) => {
              if (!isConfirm) {
                return EMPTY;
              }
              const actions: Action[] = [];
              const newTagIds = [...task.tagIds];
              uniqueNewTitles.forEach((newTagTitle) => {
                const { action, id } = this._tagService.getAddTagActionAndId({
                  title: newTagTitle,
                });
                actions.push(action);
                newTagIds.push(id);
              });
              return concat(
                of(...actions),
                // once the tags exist; updateTags also offers them to the series
                defer(() => {
                  this._taskService.updateTags(task, newTagIds);
                  return EMPTY;
                }),
              );
            }),
          );
      }),
    ),
  );
}
