import { Injectable, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { TaskService } from '../task.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { createAddSubTaskAction } from '../util/create-add-sub-task-action';
import { WorkContextType } from '../../work-context/work-context.model';
import { INBOX_PROJECT } from '../../project/project.const';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { TaskLog } from '../../../core/log';
import { AssistantCaptureResult } from '../../../../../electron/shared-with-frontend/assistant-access.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { DateService } from '../../../core/date/date.service';
import { addTaskRepeatCfgToTask } from '../../task-repeat-cfg/store/task-repeat-cfg.actions';
import {
  CaptureDeadline,
  CaptureDue,
  parseDueDay,
  parseDueTime,
  parseEstimateMinutes,
  toDeadline,
  toSchedule,
  toStartTime,
} from '../agent-capture/capture-schedule';
import { getDeadlineAutoPlanFields } from '../util/get-deadline-auto-plan-fields';
import {
  CaptureRepeat,
  parseCaptureRepeat,
  toCaptureRepeatCfg,
} from '../agent-capture/capture-repeat-cfg';
import { nanoid } from 'nanoid';
import { selectAllTagIds } from '../../tag/store/tag.reducer';
import { TODAY_TAG } from '../../tag/tag.const';

export const MAX_CAPTURE_TITLE_LENGTH = 500;
export const MAX_CAPTURE_NOTES_LENGTH = 8 * 1024;
/** Matches the hosted capture proposal (#12007): up to 20 direct children. */
export const MAX_CAPTURE_SUBTASKS = 20;
/** A char mirror of the main process' serialized-subtasks byte budget. */
export const MAX_CAPTURE_SUBTASKS_CHARS = 16 * 1024;

export interface CaptureSubtaskInput {
  title: string;
  notes?: string;
  /** Whole minutes; replaces the subtask default estimate. */
  estimateMinutes?: number;
}

export interface AssistantCaptureInput extends CaptureDue, CaptureDeadline {
  title: string;
  notes?: string;
  tagIds?: string[];
  subtasks?: CaptureSubtaskInput[];
  repeat?: CaptureRepeat;
  /** Whole minutes; replaces the default estimate. */
  estimateMinutes?: number;
}

const INPUT_KEYS = [
  'title',
  'notes',
  'tagIds',
  'subtasks',
  'dueDate',
  'dueTime',
  'repeat',
  'deadlineDate',
  'deadlineTime',
  'estimateMinutes',
];

const SUBTASK_KEYS = ['title', 'notes', 'estimateMinutes'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Distinct, non-empty ids; whether the tags exist is checked at capture time. */
const parseTagIds = (value: unknown): string[] | undefined =>
  Array.isArray(value) &&
  value.every((id) => typeof id === 'string' && id.length > 0) &&
  new Set(value).size === value.length
    ? value
    : undefined;

/**
 * The subtasks the main process already validated, re-checked like every
 * other field: up to {@link MAX_CAPTURE_SUBTASKS} direct children, each a
 * non-empty title with optional notes and estimate.
 */
const parseSubtasks = (value: unknown): CaptureSubtaskInput[] | undefined => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_CAPTURE_SUBTASKS
  ) {
    return undefined;
  }
  const subtasks: CaptureSubtaskInput[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || Object.keys(entry).some((k) => !SUBTASK_KEYS.includes(k))) {
      return undefined;
    }
    const { title, notes, estimateMinutes } = entry;
    if (
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > MAX_CAPTURE_TITLE_LENGTH
    ) {
      return undefined;
    }
    if (
      notes !== undefined &&
      (typeof notes !== 'string' || notes.length > MAX_CAPTURE_NOTES_LENGTH)
    ) {
      return undefined;
    }
    const estimate = parseEstimateMinutes(estimateMinutes);
    if (estimateMinutes !== undefined && !estimate) {
      return undefined;
    }
    subtasks.push({
      title: title.trim(),
      ...(notes ? { notes } : {}),
      ...(estimate ? { estimateMinutes: estimate } : {}),
    });
  }
  // A char mirror of the main process' serialized budget, so what passes
  // there always passes here too.
  if (
    subtasks.reduce((sum, sub) => sum + sub.title.length + (sub.notes?.length ?? 0), 0) >
    MAX_CAPTURE_SUBTASKS_CHARS
  ) {
    return undefined;
  }
  return subtasks;
};

/**
 * Accepts exactly `{title, notes?, tagIds?, subtasks?, dueDate?, dueTime?, repeat?, deadlineDate?,
 * deadlineTime?, estimateMinutes?}` within the limits the main process enforces. Unlike the hosted import, an invalid
 * scheduling field rejects the whole request: the caller is still there to
 * fix it. The main process is the strict gate; `parseCaptureRepeat` here still
 * drops duplicate weekdays and unknown repeat keys.
 */
export const parseAssistantCaptureInput = (
  body: unknown,
): AssistantCaptureInput | undefined => {
  if (!isRecord(body) || Object.keys(body).some((k) => !INPUT_KEYS.includes(k))) {
    return undefined;
  }
  const { title, notes, dueDate, dueTime } = body;
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > MAX_CAPTURE_TITLE_LENGTH
  ) {
    return undefined;
  }
  if (
    notes !== undefined &&
    (typeof notes !== 'string' || notes.length > MAX_CAPTURE_NOTES_LENGTH)
  ) {
    return undefined;
  }
  const tagIds = parseTagIds(body.tagIds);
  const subtasks = parseSubtasks(body.subtasks);
  const dueDay = parseDueDay(dueDate);
  const time = parseDueTime(dueTime);
  const repeat = parseCaptureRepeat(body.repeat);
  const { deadlineDate, deadlineTime, estimateMinutes } = body;
  const deadlineDay = parseDueDay(deadlineDate);
  const deadlineClock = parseDueTime(deadlineTime);
  const estimate = parseEstimateMinutes(estimateMinutes);
  if (
    (body.tagIds !== undefined && !tagIds) ||
    (body.subtasks !== undefined && !subtasks) ||
    (dueDate !== undefined && !dueDay) ||
    (dueTime !== undefined && (!dueDay || !time)) ||
    (body.repeat !== undefined && !repeat) ||
    (deadlineDate !== undefined && !deadlineDay) ||
    (deadlineTime !== undefined && (!deadlineDay || !deadlineClock)) ||
    // A repeat config has no deadline, so later occurrences could not keep it.
    (deadlineDay && repeat) ||
    // A repeat config snapshots the subtasks when it is created, so later
    // occurrences would silently lose them; reject like deadlineDay above.
    (subtasks?.length && repeat) ||
    // The reducer recalculates a parent's estimate from its subtasks, so a
    // captured parent estimate would be silently discarded; the main process
    // rejects it with a message, this is the defense in depth.
    (estimate && subtasks?.length) ||
    (estimateMinutes !== undefined && !estimate)
  ) {
    return undefined;
  }
  return {
    title: title.trim(),
    ...(notes ? { notes } : {}),
    ...(tagIds?.length ? { tagIds } : {}),
    ...(subtasks?.length ? { subtasks } : {}),
    ...(dueDay ? { dueDay } : {}),
    ...(time ? { dueTime: time } : {}),
    ...(repeat ? { repeat } : {}),
    ...(deadlineDay ? { deadlineDay } : {}),
    ...(deadlineClock ? { deadlineTime: deadlineClock } : {}),
    ...(estimate ? { estimateMinutes: estimate } : {}),
  };
};

/**
 * Adds an assistant-captured task to the Inbox and reports whether it reached
 * the local op log.
 *
 * The capture is pinned: it always lands in the Inbox, whatever view is open —
 * no tag from a tag view, no Today date, no default project; only the tags the
 * caller names — and its title is
 * never parsed for short syntax, because it is untrusted input. One user intent
 * is one `addTask` op, plus one `addSubTask` op per requested subtask, all
 * flushed before "created" is claimed; a recurring capture adds the add-task
 * bar's `addTaskRepeatCfgToTask`, as the hosted capture import does.
 *
 * "created" is only claimed after the write was flushed and no persist failure
 * appeared meanwhile. The persist-failure flag is global and sticky, so a
 * failure of a concurrent op also yields OUTCOME_UNKNOWN (a false negative the
 * assistant is told to check), never a false "created".
 */
@Injectable({ providedIn: 'root' })
export class AssistantCaptureService {
  private readonly _taskService = inject(TaskService);
  private readonly _store = inject(Store);
  private readonly _hydrationState = inject(HydrationStateService);
  private readonly _operationCapture = inject(OperationCaptureService);
  private readonly _writeFlush = inject(OperationWriteFlushService);
  private readonly _globalConfig = inject(GlobalConfigService);
  private readonly _dateService = inject(DateService);
  private readonly _tagIds = this._store.selectSignal(selectAllTagIds);

  async capture(input: AssistantCaptureInput): Promise<AssistantCaptureResult> {
    // Actions dispatched while remote ops are applied are deferred and not
    // counted as pending writes, so the flush below would not wait for them.
    if (this._hydrationState.isApplyingRemoteOps()) {
      return { status: 'APP_BUSY' };
    }
    // Already unable to persist: adding would only put more unsaved state on top.
    if (this._operationCapture.hasUnrecoveredPersistFailure()) {
      return { status: 'PERSIST_DEGRADED' };
    }

    const knownTagIds: readonly (string | number)[] = this._tagIds();
    if (
      input.tagIds &&
      !input.tagIds.every((id) => id !== TODAY_TAG.id && knownTagIds.includes(id))
    ) {
      return { status: 'TAG_NOT_FOUND' };
    }

    // TaskInternalEffects otherwise dispatches a second persistent updateTask
    // for this default. Include it in the creation op so capture stays one op.
    const estimate = input.estimateMinutes
      ? input.estimateMinutes * 60000
      : this._globalConfig.cfg()?.timeTracking.defaultEstimate || 0;
    const remindOption =
      this._globalConfig.cfg()?.reminder.defaultTaskRemindOption ??
      DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!;
    // A timed capture is scheduled in the addTask itself, without
    // scheduleTaskWithTime, like a timed hosted capture (one op).
    const task = this._taskService.createNewTaskWithDefaults({
      title: input.title,
      additional: {
        ...(input.tagIds ? { tagIds: input.tagIds } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
        ...(estimate > 0 ? { timeEstimate: estimate } : {}),
        ...toSchedule(input, remindOption, Date.now()),
        // In the addTask as in the add-task bar, so the deadline adds no op.
        ...toDeadline(input),
      },
      workContextType: WorkContextType.PROJECT,
      workContextId: INBOX_PROJECT.id,
    });
    // Built before anything is dispatched, so a throw here cannot leave a
    // one-off task behind a definite-failure reply.
    const repeatCfg = input.repeat
      ? toCaptureRepeatCfg(input.repeat, {
          title: input.title,
          notes: input.notes,
          projectId: INBOX_PROJECT.id,
          tagIds: input.tagIds,
          startDay: input.dueDay ?? this._dateService.todayStr(),
          startTime: toStartTime(input.dueTime),
          defaultEstimate: estimate,
          remindOption,
        })
      : undefined;

    // Subtasks are built here too, like the repeat config: all tasks exist
    // before the first dispatch, so a throw cannot leave half a capture
    // behind a definite-failure reply. Each estimate goes into the creation
    // op, like the parent's, so the internal effect does not back-fill it
    // with a second persistent updateTask; without an explicit estimate the
    // subtask default applies, as for one added by hand.
    const defaultSubEstimate =
      this._globalConfig.cfg()?.timeTracking.defaultEstimateSubTasks || 0;
    const subTasks = (input.subtasks ?? []).map((sub) =>
      this._taskService.createNewTaskWithDefaults({
        title: sub.title,
        additional: {
          ...(sub.notes ? { notes: sub.notes } : {}),
          ...(sub.estimateMinutes
            ? { timeEstimate: sub.estimateMinutes * 60000 }
            : defaultSubEstimate > 0
              ? { timeEstimate: defaultSubEstimate }
              : {}),
        },
        workContextType: WorkContextType.PROJECT,
        workContextId: INBOX_PROJECT.id,
      }),
    );

    TaskLog.log('assistantCapture', { taskId: task.id });

    this._store.dispatch(
      TaskSharedActions.addTask({
        task,
        workContextId: INBOX_PROJECT.id,
        workContextType: WorkContextType.PROJECT,
        isAddToBacklog: false,
        isAddToBottom: false,
        isIgnoreShortSyntax: true,
        // A deadline today plans the task for today, as when added by hand.
        // Only with a deadline, so other captures dispatch the same action as before.
        ...(input.deadlineDay
          ? getDeadlineAutoPlanFields(
              this._dateService,
              task.deadlineDay,
              task.deadlineWithTime,
            )
          : {}),
      }),
    );
    if (repeatCfg) {
      this._store.dispatch(
        addTaskRepeatCfgToTask({
          taskId: task.id,
          taskRepeatCfg: { ...repeatCfg, id: nanoid() },
          startTime: repeatCfg.startTime,
          remindAt: repeatCfg.remindAt,
        }),
      );
    }
    for (const subTask of subTasks) {
      // Literal titles like the parent's: short syntax never runs on
      // captured text. One addSubTask op per child, as when added by hand.
      // createAddSubTaskAction decides time inheritance from what is
      // dispatched here, not again on each replay (#12604), like the local
      // REST API's subtask creation.
      this._store.dispatch(
        createAddSubTaskAction(this._store, {
          task: subTask,
          parentId: task.id,
          isIgnoreShortSyntax: true,
        }),
      );
    }

    try {
      await this._writeFlush.flushPendingWrites();
    } catch {
      return { status: 'OUTCOME_UNKNOWN', id: task.id };
    }
    if (this._operationCapture.hasUnrecoveredPersistFailure()) {
      return { status: 'OUTCOME_UNKNOWN', id: task.id };
    }
    return { status: 'created', id: task.id };
  }
}
