import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import {
  ASSISTANT_CHANGES_PER_DAY,
  AssistantChangeRefusal,
  AssistantChangeResult,
} from '../../../../../electron/shared-with-frontend/assistant-access.model';
import { DateService } from '../../../core/date/date.service';
import { TaskLog } from '../../../core/log';
import { LS } from '../../../core/persistence/storage-keys.const';
import { lsGetJSON, lsSetJSON } from '../../../util/ls-util';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getDbDateStrWithOffset } from '../../../util/get-db-date-str';
import { selectTasksConfig } from '../../config/store/global-config.reducer';
import { PLAINSPACE_TYPE } from '../../issue/issue.const';
import { IssueProvider } from '../../issue/issue.model';
import { selectEnabledIssueProviders } from '../../issue/store/issue-provider.selectors';
import {
  selectArchivedProjects,
  selectUnarchivedProjects,
} from '../../project/store/project.selectors';
import { selectAllTagIds } from '../../tag/store/tag.reducer';
import { TODAY_TAG } from '../../tag/tag.const';
import { selectCurrentTaskId, selectTaskEntities } from '../store/task.selectors';
import { Task } from '../task.model';
import { TaskSchedulingService } from '../task-scheduling.service';
import { TaskService } from '../task.service';
import { AssistantChange } from './assistant-change.model';

/** One thing a person would do in the app: the fields it changes, and doing it. */
interface Step {
  fields: string[];
  run: (task: Task) => void;
}

interface DailyCount {
  day: string;
  count: number;
}

const isTask = (task: Task | undefined): task is Task => !!task;

/**
 * Changes one existing task for an assistant, through the same services and
 * actions as the task's context menu, so the log and all effects are those of an
 * edit by hand.
 *
 * Nothing it does may carry text out of the app: a task linked to an issue or
 * shown in a calendar is refused, and so is a change that would link or show it.
 * Otherwise a misled assistant could copy private notes to where others read them.
 *
 * Everything is checked before the first dispatch, and checks and dispatches run
 * in one go without awaiting, so no sync can start applying in between.
 */
@Injectable({ providedIn: 'root' })
export class AssistantChangeService {
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _taskScheduling = inject(TaskSchedulingService);
  private readonly _dateService = inject(DateService);
  private readonly _hydrationState = inject(HydrationStateService);
  private readonly _operationCapture = inject(OperationCaptureService);
  private readonly _writeFlush = inject(OperationWriteFlushService);

  private readonly _tasks = this._store.selectSignal(selectTaskEntities);
  private readonly _currentTaskId = this._store.selectSignal(selectCurrentTaskId);
  private readonly _tagIds = this._store.selectSignal(selectAllTagIds);
  private readonly _projects = this._store.selectSignal(selectUnarchivedProjects);
  private readonly _archivedProjects = this._store.selectSignal(selectArchivedProjects);
  private readonly _providers = this._store.selectSignal(selectEnabledIssueProviders);
  private readonly _tasksConfig = this._store.selectSignal(selectTasksConfig);

  async change(change: AssistantChange): Promise<AssistantChangeResult> {
    const task = this._getTask(change.id);
    if (!task) {
      return { status: 'TASK_NOT_FOUND' };
    }
    const steps = this._getSteps(task, change);
    const refusal = this._getRefusal(task, change, steps);
    if (refusal) {
      return { status: refusal };
    }
    if (!steps.length) {
      return { status: 'ok', changed: [] };
    }

    this._countChange();
    TaskLog.log('assistantChange', {
      id: task.id,
      fields: steps.flatMap((s) => s.fields),
    });
    const fields = steps.flatMap((step) => step.fields);
    let notChanged: string[];
    try {
      // Read anew for each step: actions carry the task as it is at that moment.
      const getCurrent = (): Task => this._tasks()[task.id] as Task;
      steps.forEach(({ run }) => run(getCurrent()));
      // The app can have a reason to change nothing: a subtask is not planned for
      // today on its own while its parent is.
      notChanged = this._getSteps(getCurrent(), change).flatMap((step) => step.fields);
      await this._writeFlush.flushPendingWrites();
    } catch {
      return { status: 'OUTCOME_UNKNOWN' };
    }
    return this._operationCapture.hasUnrecoveredPersistFailure()
      ? { status: 'OUTCOME_UNKNOWN' }
      : {
          status: 'ok',
          changed: fields.filter((field) => !notChanged.includes(field)),
          ...(notChanged.length ? { notChanged } : {}),
        };
  }

  /** The id check rejects prototype names such as 'constructor'. */
  private _getTask(id: string): Task | undefined {
    const task = this._tasks()[id];
    return task?.id === id &&
      !this._archivedProjects().some((project) => project.id === task.projectId)
      ? task
      : undefined;
  }

  /** What is left to do; a field that already is as asked needs no step. */
  private _getSteps(task: Task, change: AssistantChange): Step[] {
    const steps: Step[] = [];

    const title = change.title?.trim();
    if (title && title !== task.title) {
      // Literal, like a captured title: it is untrusted input.
      steps.push({
        fields: ['title'],
        run: ({ id }) => this._taskService.update(id, { title }, true),
      });
    }
    const minutes = change.estimateMinutes;
    if (minutes && minutes * 60000 !== task.timeEstimate) {
      steps.push({
        fields: ['estimateMinutes'],
        run: ({ id }) => this._taskService.update(id, { timeEstimate: minutes * 60000 }),
      });
    }
    const tagIds = [
      ...new Set([
        ...task.tagIds.filter((id) => !change.removeTagIds?.includes(id)),
        ...(change.addTagIds ?? []),
      ]),
    ];
    if (
      tagIds.length !== task.tagIds.length ||
      tagIds.some((id) => !task.tagIds.includes(id))
    ) {
      steps.push({
        fields: ['tags'],
        run: (current) => this._taskService.updateTags(current, tagIds),
      });
    }
    const { projectId } = change;
    if (projectId && projectId !== task.projectId) {
      steps.push({
        fields: ['projectId'],
        run: (current) =>
          this._taskService.moveToProject(
            { ...current, subTasks: this._getSubTasks(current) },
            projectId,
          ),
      });
    }
    const schedule = this._getScheduleStep(task, change);
    if (schedule) {
      steps.push(schedule);
    }
    const { isDone } = change;
    if (isDone !== undefined && isDone !== task.isDone) {
      steps.push({
        fields: ['isDone'],
        run: ({ id }) =>
          isDone ? this._taskService.setDone(id) : this._taskService.setUnDone(id),
      });
    }
    return steps;
  }

  private _getScheduleStep(
    task: Task,
    { dueDate, dueTime }: AssistantChange,
  ): Step | undefined {
    if (dueDate === undefined) {
      return undefined;
    }
    if (dueDate === null) {
      return task.dueDay || task.dueWithTime
        ? {
            fields: ['dueDate'],
            run: ({ id }) =>
              this._store.dispatch(TaskSharedActions.unscheduleTask({ id })),
          }
        : undefined;
    }
    const day = dateStrToUtcDate(dueDate);
    const plannedDay = task.dueWithTime
      ? getDbDateStrWithOffset(
          task.dueWithTime,
          this._dateService.getStartOfNextDayDiffMs(),
        )
      : task.dueDay;
    const dateField = plannedDay === dueDate ? [] : ['dueDate'];
    if (dueTime) {
      const due = this._taskScheduling.getDueForDayAndTime(day, dueTime);
      return due === task.dueWithTime
        ? undefined
        : {
            fields: [...dateField, 'dueTime'],
            run: (current) =>
              this._taskScheduling.scheduleForDayAndTime(current, day, dueTime),
          };
    }
    return dateField.length
      ? {
          fields: dateField,
          run: (current) => this._taskScheduling.planForDay(current, day),
        }
      : undefined;
  }

  private _getRefusal(
    task: Task,
    change: AssistantChange,
    steps: Step[],
  ): AssistantChangeRefusal | undefined {
    const has = (field: string): boolean =>
      steps.some(({ fields }) => fields.includes(field));

    const parent = task.parentId ? this._tasks()[task.parentId] : undefined;
    // They change with it: moved along, or finished with their last subtask.
    const affected = [
      task,
      ...(has('projectId') ? this._getSubTasks(task) : []),
      ...(parent && this._isFinishedWith(parent, task, change) ? [parent] : []),
    ];
    // The worklog of an issue can take over a finished subtask's title as its comment,
    // and the estimate of a parent is the sum of its subtasks.
    const isParentConcerned = has('title') || has('estimateMinutes') || has('isDone');
    if (
      affected.some(({ issueId }) => !!issueId) ||
      (isParentConcerned && !!parent?.issueId)
    ) {
      return 'TASK_LINKED';
    }
    if (
      affected.some((t) => this._isInCalendar(t)) ||
      this._isAddedToCalendar(task, change, has('title'))
    ) {
      return 'TASK_IN_CALENDAR';
    }

    if (
      (has('title') || has('projectId')) &&
      !!task.projectId &&
      this._isPublishing(task.projectId)
    ) {
      return 'PROJECT_SHARED';
    }

    const tagIds: readonly (string | number)[] = this._tagIds();
    if (
      change.addTagIds?.some((id) => id === TODAY_TAG.id || !tagIds.includes(id)) ||
      change.removeTagIds?.includes(TODAY_TAG.id)
    ) {
      return 'TAG_NOT_FOUND';
    }
    if (has('estimateMinutes') && task.subTaskIds.length) {
      // The sum of its subtasks, which overwrite it.
      return 'HAS_SUBTASKS';
    }
    if (has('projectId')) {
      const refusal = this._getMoveRefusal(task, change.projectId as string);
      if (refusal) {
        return refusal;
      }
    }

    // The rest is about when, not what, so it comes last: right before the change.
    if (steps.length && this._getChangesToday() >= ASSISTANT_CHANGES_PER_DAY) {
      return 'DAILY_LIMIT';
    }
    if (this._operationCapture.hasUnrecoveredPersistFailure()) {
      return 'PERSIST_DEGRADED';
    }
    // Dispatched now, a change would be deferred and the flush not wait for it.
    return this._hydrationState.isApplyingRemoteOps() ? 'APP_BUSY' : undefined;
  }

  private _getMoveRefusal(
    task: Task,
    projectId: string,
  ): AssistantChangeRefusal | undefined {
    if (task.parentId) {
      return 'IS_SUBTASK';
    }
    if (!this._projects().some((project) => project.id === projectId)) {
      return 'PROJECT_NOT_FOUND';
    }
    if (task.repeatCfgId) {
      // Moves the whole series, which the app asks about first.
      return 'IS_REPEATING';
    }
    return this._isPublishing(projectId) ? 'PROJECT_SHARED' : undefined;
  }

  /**
   * Whether new tasks of the project are created in a tracker or shared space. Until
   * that is done, or synced from another device, a task has no `issueId` yet, but its
   * title at that time is sent.
   */
  private _isPublishing(projectId: string): boolean {
    return this._providers().some(
      (p) =>
        p.defaultProjectId === projectId &&
        (p.issueProviderKey === PLAINSPACE_TYPE ||
          this._hasOption(p, 'isAutoCreateIssues')),
    );
  }

  private _isFinishedWith(
    parent: Task,
    task: Task,
    { isDone }: AssistantChange,
  ): boolean {
    return (
      !!isDone &&
      !!this._tasksConfig()?.isAutoMarkParentAsDone &&
      this._getSubTasks(parent).every((t) => t.isDone || t.id === task.id)
    );
  }

  private _getSubTasks(task: Task): Task[] {
    return task.subTaskIds.map((id) => this._tasks()[id]).filter(isTask);
  }

  /** As in TimeBlockSyncEffects: a timed task has an event, with all-day events any planned one. */
  private _isInCalendar(task: Task): boolean {
    return (
      this._hasCalendarOption('isAutoTimeBlock') &&
      (!!task.dueWithTime ||
        (!!task.dueDay && this._hasCalendarOption('isAutoTimeBlockAllDay')))
    );
  }

  private _isAddedToCalendar(
    task: Task,
    { dueDate, dueTime }: AssistantChange,
    isNewTitle: boolean,
  ): boolean {
    return (
      (!!dueDate &&
        this._hasCalendarOption('isAutoTimeBlock') &&
        (!!dueTime || this._hasCalendarOption('isAutoTimeBlockAllDay'))) ||
      // A tracked session is written under the task's title when it ends.
      (isNewTitle &&
        task.id === this._currentTaskId() &&
        this._hasCalendarOption('isLogWorkSessions'))
    );
  }

  /** Whether an enabled calendar plugin has the option on, even one not loaded yet. */
  private _hasCalendarOption(key: string): boolean {
    return this._providers().some((p) => this._hasOption(p, key));
  }

  private _hasOption(
    provider: IssueProvider & { pluginConfig?: Record<string, unknown> },
    key: string,
  ): boolean {
    return !!provider.pluginConfig?.[key];
  }

  private _getChangesToday(): number {
    const stored = lsGetJSON<Partial<DailyCount> | null>(LS.ASSISTANT_CHANGES, null);
    return stored?.day === this._dateService.todayStr() ? (stored.count ?? 0) : 0;
  }

  /** Counted before the change, so a failing one counts too. */
  private _countChange(): void {
    const next: DailyCount = {
      day: this._dateService.todayStr(),
      count: this._getChangesToday() + 1,
    };
    lsSetJSON(LS.ASSISTANT_CHANGES, next);
  }
}
