import { Injectable, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import typia from 'typia';
import { TaskService } from './task.service';
import { TaskArchiveOrchestratorService } from './task-archive-orchestrator.service';
import { Task, TaskWithSubTasks } from './task.model';
import { TaskArchiveService } from '../archive/task-archive.service';
import { ArchiveOperationHandler } from '../../op-log/apply/archive-operation-handler.service';
import { ProjectService } from '../project/project.service';
import { Project } from '../project/project.model';
import { TODAY_TAG } from '../tag/tag.const';
import { DateService } from '../../core/date/date.service';
import { isTodayWithOffset } from '../../util/is-today.util';
import { isValidDBDateStr } from '../../util/get-db-date-str';
import { IssueLog } from '../../core/log';
import { LocalRestApiFeatureBridgeService } from './local-rest-api-feature-bridge.service';
import { TrackingPresenceService } from '../tracking-presence/tracking-presence.service';
import {
  ASSISTANT_TASK_SUMMARY_FIELDS,
  MAX_ASSISTANT_LIST_LIMIT,
} from '../../../../electron/shared-with-frontend/assistant-access.model';
import { getTaskPriority } from './task-priority.const';
import { isWontDoTask } from './util/is-wont-do-task';
import { LocalRestApiFeatureRoutes } from '../../core/electron/local-rest-api-feature-routes';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../core/electron/local-rest-api-response';
import {
  MAX_TIME_SPENT_PER_DAY_MS,
  parseTimeSpentBody,
} from './local-rest-api-task-time';
import { mapLegacyPlannedAt } from './local-rest-api-legacy-fields';

import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { getDeadlineAutoPlanFields } from './util/get-deadline-auto-plan-fields';
import { getTaskPriority } from './task-priority.const';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only these fields may be set via the REST API to prevent state corruption. */
const ALLOWED_TASK_FIELDS = new Set<string>([
  'title',
  'notes',
  'isDone',
  'timeEstimate',
  'timeSpent',
  'projectId',
  'tagIds',
  'dueDay',
  'dueWithTime',
  'plannedAt',
  'deadlineDay',
  'deadlineWithTime',
  'deadlineRemindAt',
  'priority',
]);

/**
 * Relational fields that callers often try to set but must be rejected:
 * mutating them as plain values corrupts invariants (parent<->child links,
 * projectId inheritance, tag-ordering lists). Subtask creation is available
 * via `POST /tasks` with `parentId` — see `_handleCreateTask`.
 */
const REJECTED_TASK_FIELDS = ['parentId', 'subTaskIds'] as const;

/**
 * Fields a subtask inherits from its parent at the reducer (`addSubTask`
 * forces `tagIds: []` and `projectId = parent.projectId`). Reject them on
 * subtask create so callers don't get a 201 with values different from what
 * they sent.
 */
const SUBTASK_INHERITED_FIELDS = ['projectId', 'tagIds'] as const;

const pickAllowedFields = (
  body: Record<string, unknown>,
): Partial<WritableTaskFields> => {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(body)) {
    if (ALLOWED_TASK_FIELDS.has(key)) {
      result[key] = body[key];
    }
  }
  // An empty dueDay is no date, so it removes the planned day like null
  // instead of being stored.
  if (result.dueDay === '') {
    result.dueDay = null;
  }
  return result as Partial<WritableTaskFields>;
};

/**
 * Value-level types for the fields writable via the REST API. Keys mirror
 * ALLOWED_TASK_FIELDS; `pickAllowedFields` filters by key only, so this is
 * where the *values* get checked. Without it a caller could push a wrong-typed
 * value (e.g. `tagIds: 123`, `timeEstimate: 'abc'`) straight into the store and
 * the synced op-log, where it corrupts state locally and trips typia-as-corrupt
 * on other devices when the op replays.
 */
interface WritableTaskFields {
  title?: string;
  notes?: string;
  isDone?: boolean;
  timeEstimate?: number;
  timeSpent?: number;
  projectId?: string;
  tagIds?: string[];
  dueDay?: string | null;
  dueWithTime?: number | null;
  plannedAt?: number | null;
  deadlineDay?: string | null;
  deadlineWithTime?: number | null;
  deadlineRemindAt?: number | null;
  /**
   * Accepts both encodings a GET can return (1/2/3 and 'low'/'medium'/'high'),
   * so GET→PATCH round trips keep working; `normalizePriority` stores numbers.
   */
  priority?: Task['priority'];
}

type FieldTypeError = { path: string; expected: string };

/**
 * Validates the value types of already-key-filtered task fields. The create
 * path is separately guarded by `typia.assert<Task>` in the task service (a
 * bad value throws → generic 500); validating here lets both create and PATCH
 * reject bad input with a clean 400 before anything is dispatched.
 */
const validateWritableFields = (
  fields: Partial<WritableTaskFields>,
): { ok: true } | { ok: false; errors: FieldTypeError[] } => {
  const result = typia.validate<WritableTaskFields>(fields);
  if (result.success) {
    return { ok: true };
  }
  return {
    ok: false,
    errors: result.errors.map((e) => ({ path: e.path, expected: e.expected })),
  };
};

const DEADLINE_FIELDS = ['deadlineDay', 'deadlineWithTime', 'deadlineRemindAt'] as const;

type DeadlineChange =
  | {
      type: 'set';
      fields: {
        deadlineDay?: string;
        deadlineWithTime?: number;
        deadlineRemindAt?: number;
      };
    }
  | { type: 'clearReminder' }
  | { type: 'remove' };

const hasOwn = (value: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

/**
 * Writes an explicit priority change as a number, the encoding the app's own
 * priority menu writes. `null` clears the priority.
 */
const normalizePriority = (fields: Partial<WritableTaskFields>): void => {
  if (hasOwn(fields, 'priority')) {
    fields.priority = getTaskPriority(fields.priority);
  }
};

const validateDateFields = (fields: Partial<WritableTaskFields>): string | undefined => {
  // A stored dueDay that is no date shows as "planned for -/-" (#6908) and
  // data repair has to clear it.
  if (typeof fields.dueDay === 'string' && !isValidDBDateStr(fields.dueDay)) {
    return 'dueDay must be a valid YYYY-MM-DD date';
  }
  if (fields.deadlineDay != null && fields.deadlineWithTime != null) {
    return 'deadlineDay and deadlineWithTime cannot both be set';
  }
  if (typeof fields.deadlineDay === 'string' && !isValidDBDateStr(fields.deadlineDay)) {
    return 'deadlineDay must be a valid YYYY-MM-DD date';
  }
  if (fields.deadlineWithTime != null && fields.deadlineWithTime <= 0) {
    return 'deadlineWithTime must be a positive timestamp';
  }
  if (fields.deadlineRemindAt != null && fields.deadlineRemindAt <= 0) {
    return 'deadlineRemindAt must be a positive timestamp';
  }
  return undefined;
};

/**
 * Resolves which deadline day/time the request results in, before reminders
 * are considered. An omitted field carries the task's current value over; a
 * newly supplied deadline type replaces the other type, matching the
 * mutual-exclusivity behavior of the deadline meta-reducer.
 */
const resolveDeadlineValue = (
  fields: Partial<WritableTaskFields>,
  existingTask?: Task,
): { deadlineDay?: string; deadlineWithTime?: number } => {
  const hasDay = hasOwn(fields, 'deadlineDay');
  const hasTime = hasOwn(fields, 'deadlineWithTime');
  const requestedDay = fields.deadlineDay ?? undefined;
  const requestedTime = fields.deadlineWithTime ?? undefined;
  let deadlineDay = hasDay ? requestedDay : (existingTask?.deadlineDay ?? undefined);
  let deadlineWithTime = hasTime
    ? requestedTime
    : (existingTask?.deadlineWithTime ?? undefined);
  if (requestedDay !== undefined) deadlineWithTime = undefined;
  if (requestedTime !== undefined) deadlineDay = undefined;
  return { deadlineDay, deadlineWithTime };
};

/**
 * Resolves what happens to the reminder once the resulting deadline is known.
 * A supplied value wins; a changed deadline without one clears the old
 * reminder, just like the UI's setDeadline action; an otherwise unchanged
 * deadline keeps its reminder. An explicit null that would otherwise keep an
 * existing reminder becomes 'clear' so only the reminder is touched, without
 * re-planning the deadline.
 *
 * Takes the *normalized* existing reminder (see `resolveDeadlineChange`): a
 * stored `null` means "no reminder", so it must neither be carried over into
 * `setDeadline` nor turn a `{"deadlineRemindAt": null}` no-op into a
 * `clearDeadlineReminder` op.
 */
const resolveReminderChange = (
  fields: Partial<WritableTaskFields>,
  existingDeadlineRemindAt: number | undefined,
  isDeadlineValueChanged: boolean,
): { type: 'clear' } | { type: 'value'; remindAt: number | undefined } => {
  if (!hasOwn(fields, 'deadlineRemindAt')) {
    return {
      type: 'value',
      remindAt: isDeadlineValueChanged ? undefined : existingDeadlineRemindAt,
    };
  }
  const requested = fields.deadlineRemindAt ?? undefined;
  if (
    requested === undefined &&
    !isDeadlineValueChanged &&
    existingDeadlineRemindAt !== undefined
  ) {
    return { type: 'clear' };
  }
  return { type: 'value', remindAt: requested };
};

const resolveDeadlineChange = (
  fields: Partial<WritableTaskFields>,
  existingTask?: Task,
): { ok: true; change?: DeadlineChange } | { ok: false; message: string } => {
  const hasDay = hasOwn(fields, 'deadlineDay');
  const hasTime = hasOwn(fields, 'deadlineWithTime');
  const hasReminder = hasOwn(fields, 'deadlineRemindAt');
  if (!hasDay && !hasTime && !hasReminder) {
    return { ok: true };
  }

  const { deadlineDay, deadlineWithTime } = resolveDeadlineValue(fields, existingTask);

  if (deadlineDay === undefined && deadlineWithTime === undefined) {
    if (fields.deadlineRemindAt != null) {
      return { ok: false, message: 'deadlineRemindAt requires a deadline' };
    }
    const hasExistingDeadline = Boolean(
      existingTask?.deadlineDay ||
      existingTask?.deadlineWithTime ||
      existingTask?.deadlineRemindAt,
    );
    return {
      ok: true,
      change: hasExistingDeadline && (hasDay || hasTime) ? { type: 'remove' } : undefined,
    };
  }

  const existingDeadlineDay = existingTask?.deadlineDay ?? undefined;
  const existingDeadlineWithTime = existingTask?.deadlineWithTime ?? undefined;
  const existingDeadlineRemindAt = existingTask?.deadlineRemindAt ?? undefined;
  const isDeadlineValueChanged =
    deadlineDay !== existingDeadlineDay || deadlineWithTime !== existingDeadlineWithTime;

  const reminder = resolveReminderChange(
    fields,
    existingDeadlineRemindAt,
    isDeadlineValueChanged,
  );
  if (reminder.type === 'clear') {
    return { ok: true, change: { type: 'clearReminder' } };
  }
  const deadlineRemindAt = reminder.remindAt;

  if (
    existingTask &&
    deadlineDay === existingDeadlineDay &&
    deadlineWithTime === existingDeadlineWithTime &&
    deadlineRemindAt === existingDeadlineRemindAt
  ) {
    return { ok: true };
  }

  return {
    ok: true,
    change: {
      type: 'set',
      fields: {
        ...(deadlineDay !== undefined ? { deadlineDay } : {}),
        ...(deadlineWithTime !== undefined ? { deadlineWithTime } : {}),
        ...(deadlineRemindAt !== undefined ? { deadlineRemindAt } : {}),
      },
    },
  };
};

const firstRejectedField = (body: Record<string, unknown>): string | undefined =>
  REJECTED_TASK_FIELDS.find((field) => field in body);

const getQueryParam = (
  query: Record<string, string | string[]>,
  key: string,
): string | undefined => {
  const value = query[key];
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[0] : value;
};

/**
 * `isIgnoreShortSyntax: true` in a POST/PATCH body stores the title literally:
 * `#tag`, `+project`, `30m`, `@date` and URLs are not parsed out of it. Opt-in
 * so scripts that rely on parsing keep working; returns an error message for a
 * non-boolean value.
 */
const readIsIgnoreShortSyntax = (
  body: Record<string, unknown>,
): { ok: true; value: boolean } | { ok: false; message: string } => {
  const value = body['isIgnoreShortSyntax'];
  if (value === undefined) return { ok: true, value: false };
  return typeof value === 'boolean'
    ? { ok: true, value }
    : { ok: false, message: 'isIgnoreShortSyntax must be a boolean' };
};

/** `?include=a,b` (or repeated `include=`) asks for optional response fields. */
const isIncluded = (query: Record<string, string | string[]>, field: string): boolean => {
  const value = query['include'];
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return values.some((v) => v.split(',').some((part) => part.trim() === field));
};

const getQueryParamAsBoolean = (
  query: Record<string, string | string[]>,
  key: string,
  defaultValue: boolean,
): boolean => {
  const value = getQueryParam(query, key);
  if (value === undefined) return defaultValue;
  return value.toLowerCase() === 'true';
};

type TaskSource = 'active' | 'archived' | 'all';

/**
 * Upper bound for building `issueUrl` on `GET /tasks/:id?include=issueUrl`. Some providers
 * (e.g. plugin providers without a derivable link) fetch the issue over the
 * network; the link is a convenience, so a slow or offline provider must not
 * eat the renderer's whole request budget (`LOCAL_REST_API_TIMEOUT_MS`).
 */
const ISSUE_URL_TIMEOUT_MS = 3000;

const isValidTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && new Date(value).getTime() > 0;

const isTaskInToday = (
  task: Task,
  todayStr: string,
  startOfNextDayDiffMs: number,
): boolean => {
  if (isValidTimestamp(task.dueWithTime)) {
    return isTodayWithOffset(task.dueWithTime, todayStr, startOfNextDayDiffMs);
  }
  return task.dueDay === todayStr;
};

const toAssistantTaskSummary = (task: Task): Record<string, unknown> => {
  const fields = {
    ...task,
    priority: getTaskPriority(task.priority),
    status: task.isDone ? (isWontDoTask(task) ? 'wont-do' : 'done') : 'open',
  };
  return Object.fromEntries(
    ASSISTANT_TASK_SUMMARY_FIELDS.map((field) => [field, fields[field]]),
  );
};

const taskCreated = (task: Task): number =>
  Number.isFinite(task.created) ? task.created : 0;

const compareTaskId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Local REST API routes under `/status`, `/task-control` and `/tasks`. */
@Injectable()
export class LocalRestApiTaskRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _taskService = inject(TaskService);
  private readonly _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private readonly _taskArchiveService = inject(TaskArchiveService);
  private readonly _archiveOperationHandler = inject(ArchiveOperationHandler);
  private readonly _projectService = inject(ProjectService);
  private readonly _dateService = inject(DateService);
  private readonly _featureBridge = inject(LocalRestApiFeatureBridgeService);
  private readonly _store = inject(Store);
  private readonly _trackingPresence = inject(TrackingPresenceService);

  private _dispatchDeadlineChange(taskId: string, change: DeadlineChange): void {
    if (change.type === 'clearReminder') {
      this._store.dispatch(TaskSharedActions.clearDeadlineReminder({ taskId }));
      return;
    }

    if (change.type === 'remove') {
      this._store.dispatch(
        TaskSharedActions.removeDeadline({ taskId, isSkipSnack: true }),
      );
      return;
    }

    this._store.dispatch(
      TaskSharedActions.setDeadline({
        taskId,
        ...change.fields,
        ...getDeadlineAutoPlanFields(
          this._dateService,
          change.fields.deadlineDay,
          change.fields.deadlineWithTime,
        ),
        isSkipSnack: true,
      }),
    );
  }

  async handle(
    payload: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload | undefined> {
    const { method, path, requestId, body, query } = payload;
    const segments = path.split('/').filter(Boolean);

    if (method === 'GET' && path === '/status') {
      return this._handleGetStatus(requestId);
    }

    if (method === 'GET' && path === '/task-control/current') {
      return this._handleGetCurrentTask(requestId);
    }

    if (method === 'POST' && path === '/task-control/stop') {
      return this._handleStopTask(requestId);
    }

    if (method === 'POST' && path === '/task-control/current') {
      return this._handleSetCurrentTask(requestId, body);
    }

    if (method === 'GET' && path === '/tasks') {
      return this._handleListTasks(requestId, query, payload.source === 'mcp');
    }

    if (method === 'POST' && path === '/tasks') {
      return this._handleCreateTask(requestId, body);
    }

    if (segments[0] === 'tasks' && segments[1] && segments.length >= 2) {
      return this._handleTaskRoutes(
        method,
        segments,
        requestId,
        body,
        query,
        payload.source === 'mcp',
      );
    }

    return undefined;
  }

  private async _handleGetStatus(
    requestId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const [currentTask, allTasks] = await Promise.all([
      firstValueFrom(this._taskService.currentTask$),
      firstValueFrom(this._taskService.allTasks$),
    ]);

    return createSuccessResponse(requestId, 200, {
      currentTask,
      currentTaskId: currentTask?.id ?? null,
      taskCount: allTasks.length,
      // The logical day (start-of-next-day setting), so clients writing
      // `dueDay` mean the same day as Today.
      todayStr: this._dateService.todayStr(),
      trackingOnOtherDevice: this._getTrackingOnOtherDevice(),
    });
  }

  /**
   * The session another device is live-tracking (SuperSync presence), so
   * clients that start tracking on their own (e.g. Parallel Code) can leave
   * it alone instead of taking it over. Null while this device tracks, when
   * the other device stopped or paused, or once its session went stale — a
   * stale session must not block tracking here forever.
   */
  private _getTrackingOnOtherDevice(): {
    taskId: string | null;
    deviceLabel: string;
    sinceTs: number;
  } | null {
    const view = this._trackingPresence.remoteSessionView();
    const p = view?.session.payload;
    if (!view || view.isStale || p?.state !== 'tracking') {
      return null;
    }
    return { taskId: p.taskId, deviceLabel: p.deviceLabel, sinceTs: p.sinceTs };
  }

  private async _handleGetCurrentTask(
    requestId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const currentTask = await firstValueFrom(this._taskService.currentTask$);
    return createSuccessResponse(requestId, 200, currentTask);
  }

  private async _handleStopTask(requestId: string): Promise<LocalRestApiResponsePayload> {
    this._taskService.setCurrentId(null);
    return createSuccessResponse(requestId, 200, { currentTaskId: null });
  }

  private async _handleSetCurrentTask(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    if (!isRecord(body)) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Request body must be a JSON object with taskId',
      );
    }

    const taskId = body.taskId;

    if (taskId === null) {
      this._taskService.setCurrentId(null);
      return createSuccessResponse(requestId, 200, { currentTaskId: null });
    }

    if (typeof taskId !== 'string') {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'taskId must be a string or null',
      );
    }

    const task = await this._getTaskById(taskId);
    if (!task) {
      return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
    }

    this._taskService.setCurrentId(taskId);
    return createSuccessResponse(requestId, 200, { currentTaskId: taskId });
  }

  private async _handleListTasks(
    requestId: string,
    query: Record<string, string | string[]>,
    isAssistant: boolean,
  ): Promise<LocalRestApiResponsePayload> {
    const queryText = getQueryParam(query, 'query');
    const projectId = getQueryParam(query, 'projectId');
    const tagId = getQueryParam(query, 'tagId');
    const includeDone = getQueryParamAsBoolean(query, 'includeDone', false);
    const VALID_SOURCES: TaskSource[] = ['active', 'archived', 'all'];
    const rawSource = isAssistant ? 'active' : getQueryParam(query, 'source') || 'active';
    const source: TaskSource = VALID_SOURCES.includes(rawSource as TaskSource)
      ? (rawSource as TaskSource)
      : 'active';

    let tasks: Task[];

    if (source === 'archived') {
      const archive = await this._taskArchiveService.load();
      tasks = archive.ids.map((id) => archive.entities[id]).filter((t): t is Task => !!t);
    } else if (source === 'all') {
      tasks = await this._taskArchiveOrchestrator.getAllTasksEverywhere();
    } else {
      // Archiving a project leaves its tasks in the store; the app hides them
      // everywhere, so "active" does too.
      const [allTasks, archivedProjects] = await Promise.all([
        firstValueFrom(this._taskService.allTasks$),
        firstValueFrom(this._projectService.archived$),
      ]);
      const archivedIds = new Set(archivedProjects.map((p) => p.id));
      tasks = allTasks.filter((t) => !t.projectId || !archivedIds.has(t.projectId));
    }

    let filtered = tasks;

    if (queryText) {
      const lowerQuery = queryText.toLowerCase();
      filtered = filtered.filter((t) => t.title.toLowerCase().includes(lowerQuery));
    }

    if (projectId) {
      filtered = filtered.filter((t) => t.projectId === projectId);
    }

    if (tagId === TODAY_TAG.id) {
      const todayStr = this._dateService.todayStr();
      const startOfNextDayDiffMs = this._dateService.getStartOfNextDayDiffMs();
      filtered = filtered.filter((t) => isTaskInToday(t, todayStr, startOfNextDayDiffMs));
    } else if (tagId) {
      filtered = filtered.filter((t) => t.tagIds.includes(tagId));
    }

    if (!includeDone) {
      filtered = filtered.filter((t) => !t.isDone);
    }

    if (!isAssistant) return createSuccessResponse(requestId, 200, filtered);

    const limit = Number(getQueryParam(query, 'limit'));
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ASSISTANT_LIST_LIMIT) {
      return createErrorResponse(requestId, 400, 'INVALID_INPUT', 'Invalid list limit');
    }
    const afterId = getQueryParam(query, 'afterId');
    if (afterId !== undefined) {
      const afterCreated = Number(getQueryParam(query, 'afterCreated'));
      if (!Number.isFinite(afterCreated)) {
        return createErrorResponse(
          requestId,
          400,
          'INVALID_INPUT',
          'Invalid task cursor',
        );
      }
      filtered = filtered.filter(
        (task) =>
          (taskCreated(task) - afterCreated || compareTaskId(task.id, afterId)) > 0,
      );
    }
    const sorted = [...filtered].sort(
      (a, b) => taskCreated(a) - taskCreated(b) || compareTaskId(a.id, b.id),
    );
    const tasksOnPage = sorted.slice(0, limit).map((task) => ({
      ...toAssistantTaskSummary(task),
      created: taskCreated(task),
    }));
    return createSuccessResponse(requestId, 200, {
      tasks: tasksOnPage,
      hasMore: sorted.length > limit,
    });
  }

  private async _handleCreateTask(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    if (!isRecord(body) || typeof body.title !== 'string' || !body.title.trim()) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Task title must be a non-empty string',
      );
    }

    if ('subTaskIds' in body) {
      return createErrorResponse(
        requestId,
        400,
        'UNSUPPORTED_FIELD',
        'subTaskIds cannot be set on task creation — create the parent first, then create each child with POST /tasks using parentId',
      );
    }

    const shortSyntaxFlag = readIsIgnoreShortSyntax(body);
    if (!shortSyntaxFlag.ok) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        shortSyntaxFlag.message,
      );
    }
    const isIgnoreShortSyntax = shortSyntaxFlag.value;

    const title = body.title.trim();
    const writableFields = pickAllowedFields(body);

    const validation = validateWritableFields(writableFields);
    if (!validation.ok) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'One or more task fields have an invalid type',
        validation.errors,
      );
    }
    normalizePriority(writableFields);

    const dateValidationError = validateDateFields(writableFields);
    if (dateValidationError) {
      return createErrorResponse(requestId, 400, 'INVALID_INPUT', dateValidationError);
    }

    const deadlineFields = Object.fromEntries(
      DEADLINE_FIELDS.filter((field) => hasOwn(writableFields, field)).map((field) => [
        field,
        writableFields[field],
      ]),
    ) as Partial<WritableTaskFields>;
    const deadlineResolution = resolveDeadlineChange(deadlineFields);
    if (!deadlineResolution.ok) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        deadlineResolution.message,
      );
    }
    for (const field of DEADLINE_FIELDS) {
      delete writableFields[field];
    }
    const additionalFields = mapLegacyPlannedAt(writableFields);

    const backlog = this._resolveBacklogPlacement(requestId, body);
    if ('status' in backlog) return backlog;

    if ('parentId' in body) {
      if (typeof body.parentId !== 'string' || !body.parentId) {
        return createErrorResponse(
          requestId,
          400,
          'INVALID_INPUT',
          'parentId must be a non-empty string',
        );
      }

      const inherited = SUBTASK_INHERITED_FIELDS.find((field) => field in body);
      if (inherited) {
        return createErrorResponse(
          requestId,
          400,
          'UNSUPPORTED_FIELD',
          `${inherited} cannot be set when creating a subtask — it's inherited from the parent`,
        );
      }

      const parent = await this._getTaskById(body.parentId);
      if (!parent) {
        return createErrorResponse(
          requestId,
          404,
          'PARENT_NOT_FOUND',
          `Parent task ${body.parentId} not found`,
        );
      }

      if (parent.parentId) {
        return createErrorResponse(
          requestId,
          400,
          'INVALID_PARENT',
          'Cannot nest subtasks: parent task is itself a subtask',
        );
      }

      const subTaskId = isIgnoreShortSyntax
        ? this._featureBridge.addLiteralSubTask(body.parentId, {
            title,
            ...additionalFields,
          })
        : this._taskService.addSubTaskTo(body.parentId, {
            title,
            ...additionalFields,
          });
      if (deadlineResolution.change?.type === 'set') {
        this._dispatchDeadlineChange(subTaskId, deadlineResolution.change);
      }
      const createdSubTask = await this._getTaskById(subTaskId);
      return createSuccessResponse(requestId, 201, createdSubTask);
    }

    if (
      backlog.isBacklog &&
      !hasOwn(additionalFields, 'dueDay') &&
      !additionalFields.dueWithTime
    ) {
      // An explicit unset day keeps TaskService.add from inheriting Today.
      additionalFields.dueDay = undefined;
    }
    const taskId = isIgnoreShortSyntax
      ? this._taskService.add(title, backlog.isBacklog, additionalFields, false, true)
      : this._taskService.add(title, backlog.isBacklog, additionalFields);
    if (deadlineResolution.change?.type === 'set') {
      this._dispatchDeadlineChange(taskId, deadlineResolution.change);
    }
    const createdTask = await this._getTaskById(taskId);

    return createSuccessResponse(requestId, 201, createdTask);
  }

  private _resolveBacklogPlacement(
    requestId: string,
    body: Record<string, unknown>,
    task?: Task,
  ): { isBacklog: boolean; project?: Project } | LocalRestApiResponsePayload {
    const isBacklog = body['isBacklog'];
    if (isBacklog === undefined) return { isBacklog: false };
    const error = (
      status: number,
      code: string,
      message: string,
    ): LocalRestApiResponsePayload =>
      createErrorResponse(requestId, status, code, message);
    if (typeof isBacklog !== 'boolean') {
      return error(400, 'INVALID_INPUT', 'isBacklog must be a boolean');
    }
    if (task?.parentId || 'parentId' in body) {
      return error(
        400,
        'UNSUPPORTED_FIELD',
        'Only top-level tasks can be placed in a project list',
      );
    }
    if (!task && !isBacklog) return { isBacklog };
    const projectId = body['projectId'] ?? task?.projectId;
    if (typeof projectId !== 'string' || !projectId.trim()) {
      return error(
        400,
        'INVALID_INPUT',
        'Provide a projectId to select a project backlog',
      );
    }
    const project = this._projectService
      .list()
      .find((p) => p.id === projectId && !p.isArchived);
    if (!project) {
      return error(404, 'PROJECT_NOT_FOUND', 'Destination project not found or archived');
    }
    if (isBacklog && !project.isEnableBacklog) {
      return error(400, 'INVALID_INPUT', 'The project backlog is disabled');
    }
    if (isBacklog && task && project.id !== task.projectId) {
      return error(
        400,
        'UNSUPPORTED_FIELD',
        'Move the task to the destination project before requesting its backlog',
      );
    }
    return { isBacklog, project };
  }

  private async _handleTaskRoutes(
    method: string,
    segments: string[],
    requestId: string,
    body: unknown,
    query: Record<string, string | string[]>,
    isAssistant: boolean,
  ): Promise<LocalRestApiResponsePayload> {
    const taskId = segments[1];

    if (segments.length === 2) {
      if (method === 'GET') {
        const task = await this._getTaskById(taskId);
        // `source=active` hides a task of an archived project, as the list does.
        const isHidden =
          !!task?.projectId &&
          getQueryParam(query, 'source') === 'active' &&
          (await firstValueFrom(this._projectService.archived$)).some(
            (p) => p.id === task.projectId,
          );
        if (!task || isHidden) {
          return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
        }
        if (isAssistant) {
          return createSuccessResponse(requestId, 200, {
            ...toAssistantTaskSummary(task),
            subTaskIds: task.subTaskIds,
            ...(getQueryParamAsBoolean(query, 'includeNotes', false) && {
              notes: task.notes,
            }),
          });
        }
        // Opt-in: some providers fetch the issue over the network to build
        // the link, and most callers (e.g. frequent status polls) don't need it.
        const issueUrl = isIncluded(query, 'issueUrl')
          ? await this._getIssueUrl(task)
          : undefined;
        return createSuccessResponse(
          requestId,
          200,
          issueUrl ? { ...task, issueUrl } : task,
        );
      }

      if (method === 'PATCH') {
        if (!isRecord(body)) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            'PATCH body must be a JSON object',
          );
        }

        const patchShortSyntaxFlag = readIsIgnoreShortSyntax(body);
        if (!patchShortSyntaxFlag.ok) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            patchShortSyntaxFlag.message,
          );
        }

        const rejected = firstRejectedField(body);
        if (rejected) {
          return createErrorResponse(
            requestId,
            400,
            'UNSUPPORTED_FIELD',
            `${rejected} cannot be set via PATCH — re-parenting is not supported by this API`,
          );
        }

        const writableFields = pickAllowedFields(body);
        const validation = validateWritableFields(writableFields);
        if (!validation.ok) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            'One or more task fields have an invalid type',
            validation.errors,
          );
        }
        normalizePriority(writableFields);

        const dateValidationError = validateDateFields(writableFields);
        if (dateValidationError) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            dateValidationError,
          );
        }

        const task = await this._getTaskById(taskId);
        if (!task) {
          return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
        }
        // An echoed `isDone: true` (GET→PATCH round trip) would only stamp a
        // new `doneOn`: it moves the completion date and turns a won't-do task
        // into a completed one.
        if (writableFields.isDone === true && task.isDone) {
          delete writableFields.isDone;
        }
        if (
          hasOwn(writableFields, 'priority') &&
          writableFields.priority === getTaskPriority(task.priority)
        ) {
          delete writableFields.priority;
        }

        const deadlineFields = Object.fromEntries(
          DEADLINE_FIELDS.filter((field) => hasOwn(writableFields, field)).map(
            (field) => [field, writableFields[field]],
          ),
        ) as Partial<WritableTaskFields>;
        const deadlineResolution = resolveDeadlineChange(deadlineFields, task);
        if (!deadlineResolution.ok) {
          return createErrorResponse(
            requestId,
            400,
            'INVALID_INPUT',
            deadlineResolution.message,
          );
        }
        for (const field of DEADLINE_FIELDS) {
          delete writableFields[field];
        }
        const changes = mapLegacyPlannedAt(writableFields);

        const backlog = this._resolveBacklogPlacement(requestId, body, task);
        if ('status' in backlog) return backlog;

        let isMoveOnly = false;
        if (hasOwn(changes, 'projectId')) {
          const targetProjectId = changes.projectId;
          if (typeof targetProjectId !== 'string' || !targetProjectId.trim()) {
            return createErrorResponse(
              requestId,
              400,
              'INVALID_INPUT',
              'projectId must be a non-empty string',
            );
          }
          const isProjectChange = targetProjectId !== task.projectId;
          // Echoing back the unchanged projectId is allowed on subtasks so
          // GET→PATCH round-trips don't fail; only actual changes are rejected.
          if (task.parentId && isProjectChange) {
            return createErrorResponse(
              requestId,
              400,
              'UNSUPPORTED_FIELD',
              'projectId cannot be changed directly on a subtask — move its parent task instead',
            );
          }

          if (isProjectChange) {
            // list() only contains unarchived projects, and matching by iteration
            // (not entity-map lookup) keeps prototype-property names like
            // 'constructor' from resolving to a truthy non-project.
            const targetProject = this._projectService
              .list()
              .find((project) => project.id === targetProjectId && !project.isArchived);
            if (!targetProject) {
              return createErrorResponse(
                requestId,
                404,
                'PROJECT_NOT_FOUND',
                'Destination project not found or archived',
              );
            }
            // Move it like the UI does, so a recurring task's config and other
            // instances follow (#10675). A combined update below keeps projectId,
            // now unchanged, so its change set and short syntax stay as sent.
            await this._featureBridge.moveTaskToProject(taskId, targetProjectId);
            isMoveOnly = Object.keys(changes).length === 1;
          }
        }

        if (backlog.project && backlog.project.id === task.projectId) {
          const wasInBacklog = backlog.project.backlogTaskIds.includes(taskId);
          if (backlog.isBacklog && !wasInBacklog) {
            this._projectService.moveTaskToBacklog(taskId, backlog.project.id);
          } else if (!backlog.isBacklog && wasInBacklog) {
            this._projectService.moveTaskToTodayList(taskId, backlog.project.id);
          }
        }

        if (!isMoveOnly && Object.keys(changes).length > 0) {
          // Short syntax only parses a title-only change set, so that is the
          // only shape the flag changes; everything else keeps going through
          // update() and whatever bookkeeping it does.
          const isTitleOnly =
            Object.keys(changes).length === 1 && hasOwn(changes, 'title');
          if (patchShortSyntaxFlag.value && isTitleOnly) {
            this._store.dispatch(
              TaskSharedActions.updateTask({
                task: { id: taskId, changes },
                isIgnoreShortSyntax: true,
              }),
            );
          } else if (hasOwn(changes, 'dueWithTime')) {
            this._featureBridge.updateTaskWithDueTime(task, changes);
          } else {
            this._taskService.update(taskId, changes);
          }
        }
        if (deadlineResolution.change) {
          this._dispatchDeadlineChange(taskId, deadlineResolution.change);
        }
        return createSuccessResponse(requestId, 200, await this._getTaskById(taskId));
      }

      if (method === 'DELETE') {
        const task = await this._getTaskWithSubTasksById(taskId);
        if (!task) {
          return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
        }

        this._taskService.remove(task);
        return createSuccessResponse(requestId, 200, { deleted: true, id: taskId });
      }
    }

    if (segments.length === 3 && segments[2] === 'start' && method === 'POST') {
      const task = await this._getTaskById(taskId);
      if (!task) {
        return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
      }

      this._taskService.setCurrentId(taskId);
      return createSuccessResponse(requestId, 200, { currentTaskId: taskId });
    }

    if (
      segments.length === 3 &&
      segments[2] === 'time' &&
      (method === 'POST' || method === 'PUT')
    ) {
      const parsed = parseTimeSpentBody(body, this._dateService.todayStr(), method);
      if ('error' in parsed) {
        return createErrorResponse(requestId, 400, parsed.code, parsed.error);
      }
      const task = await this._getTaskById(taskId);
      if (!task) {
        return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
      }
      // A parent's time is recomputed from its subtasks, so time logged on it is lost.
      if (task.subTaskIds?.length) {
        const msg = 'Task has subtasks and its time is their sum; log time on a subtask';
        return createErrorResponse(requestId, 400, 'INVALID_INPUT', msg);
      }
      if (method === 'PUT') {
        const { date, duration } = parsed;
        const previous = task.timeSpentOnDay?.[date];
        if (duration !== (previous ?? 0) || (duration === 0 && previous !== undefined)) {
          const timeSpentOnDay = { ...task.timeSpentOnDay };
          if (duration === 0) {
            delete timeSpentOnDay[date];
          } else {
            timeSpentOnDay[date] = duration;
          }
          // Same path as the time dialog: flush tracked time, then update totals.
          this._taskService.update(taskId, { timeSpentOnDay });
        }
        return createSuccessResponse(requestId, 200, await this._getTaskById(taskId));
      }
      const dayTotal = (task.timeSpentOnDay?.[parsed.date] || 0) + parsed.duration;
      if (dayTotal > MAX_TIME_SPENT_PER_DAY_MS) {
        const msg = 'Time spent on one day cannot exceed 24h';
        return createErrorResponse(requestId, 400, 'INVALID_INPUT', msg);
      }

      this._featureBridge.addTimeSpentOnDay(task, parsed.duration, parsed.date);
      return createSuccessResponse(requestId, 200, await this._getTaskById(taskId));
    }

    if (segments.length === 3 && segments[2] === 'archive' && method === 'POST') {
      return this._handleArchiveTask(requestId, taskId);
    }

    if (segments.length === 3 && segments[2] === 'restore' && method === 'POST') {
      return this._handleRestoreTask(requestId, taskId);
    }

    return createErrorResponse(requestId, 404, 'NOT_FOUND', 'Route not found');
  }

  private async _handleArchiveTask(
    requestId: string,
    taskId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const task = await this._getTaskWithSubTasksById(taskId);
    if (!task) {
      return createErrorResponse(requestId, 404, 'TASK_NOT_FOUND', 'Task not found');
    }
    // moveToArchive only archives top-level tasks: a subtask on its own stays where it is.
    if (task.parentId) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Cannot archive a subtask on its own; archive its parent task, which takes its subtasks with it',
      );
    }

    await this._taskArchiveOrchestrator.moveToArchive(task);
    return createSuccessResponse(requestId, 200, { id: taskId, archived: true });
  }

  private async _handleRestoreTask(
    requestId: string,
    taskId: string,
  ): Promise<LocalRestApiResponsePayload> {
    const existsInArchive = await this._taskArchiveService.hasTask(taskId);
    if (!existsInArchive) {
      return createErrorResponse(
        requestId,
        404,
        'TASK_NOT_FOUND',
        'Task not found in archive',
      );
    }

    const archivedTask = await this._taskArchiveService.getById(taskId);
    if (archivedTask.parentId) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'Cannot restore a subtask on its own; restore its parent task, which takes its subtasks with it',
      );
    }
    const subTasks: Task[] = [];

    if (archivedTask.subTaskIds?.length) {
      const archive = await this._taskArchiveService.load();
      for (const subTaskId of archivedTask.subTaskIds) {
        if (archive.entities[subTaskId]) {
          subTasks.push(archive.entities[subTaskId]);
        }
      }
    }

    this._taskArchiveOrchestrator.restoreTask(archivedTask, subTasks);
    // The dispatch adds the task to the store; removing it from the archive
    // runs afterwards as a queued side effect. Wait for it, so a 200 means the
    // task has left the archive, the same as archive's 200 means it has
    // entered it (#9952).
    await this._archiveOperationHandler.whenLocalOperationsSettled();
    const restoredTask = await this._getTaskById(taskId);
    return createSuccessResponse(requestId, 200, restoredTask);
  }

  /**
   * Best-effort link to the task's issue for `GET /tasks/:id`. Returns
   * undefined when the task has no issue, the provider can't build a link, or
   * building it fails or times out — never turns the request into an error.
   */
  private async _getIssueUrl(task: Task): Promise<string | undefined> {
    const { issueType, issueId, issueProviderId } = task;
    if (!issueType || !issueId || !issueProviderId) {
      return undefined;
    }
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const url = await Promise.race([
        this._featureBridge.issueLink(issueType, issueId, issueProviderId),
        new Promise<undefined>((resolve) => {
          timeoutId = setTimeout(() => resolve(undefined), ISSUE_URL_TIMEOUT_MS);
        }),
      ]);
      return typeof url === 'string' && url ? url : undefined;
    } catch {
      IssueLog.warn('[LocalRestApi] issueUrl omitted: link lookup failed', {
        id: task.id,
      });
      return undefined;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // The id equality checks reject prototype-property names ('constructor',
  // 'toString', …) that entity-map lookups resolve to truthy non-tasks.
  private async _getTaskById(taskId: string): Promise<Task | undefined> {
    const task = await firstValueFrom(this._taskService.getByIdOnce$(taskId));
    return task?.id === taskId ? task : undefined;
  }

  private async _getTaskWithSubTasksById(
    taskId: string,
  ): Promise<TaskWithSubTasks | undefined> {
    const task = await firstValueFrom(this._taskService.getByIdWithSubTaskData$(taskId));
    return task?.id === taskId ? task : undefined;
  }
}
