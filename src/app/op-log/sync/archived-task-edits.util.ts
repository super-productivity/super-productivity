/**
 * Keeps one device's edits of a task that another device archives (#12930).
 *
 * The archive still wins the conflict: the task stays archived everywhere. Only
 * the task's own content moves on to the archived task, in one of two ways:
 *
 * - The archive is this device's: its re-sent op carries the edits in its task
 *   snapshot (`foldEditsIntoArchive`).
 * - The archive is remote: this device re-sends its edits as plain `updateTask`
 *   ops (`archivedTaskEditGroups`). Every released client writes those into its
 *   archive, and none creates a task from them. An LWW Update row would bring
 *   the task back on a device that has the archive already.
 *
 * No Angular, no persistence.
 */
import { extractActionPayload, isMultiEntityPayload } from '@sp/sync-core';
import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import { Task, TaskState, TimeSpentOnDay } from '../../features/tasks/task.model';
import { initialTaskState } from '../../features/tasks/store/task.reducer';
import { taskAdapter } from '../../features/tasks/store/task.adapter';
import {
  updateTimeEstimateForTask,
  updateTimeSpentForTask,
} from '../../features/tasks/store/task.reducer.util';
import {
  ActionType,
  EntityConflict,
  isLwwUpdatePayload,
  Operation,
  OpType,
  VectorClock,
} from '../core/operation.types';
import { isMultiEntityOperation } from '../util/get-op-entity-ids.util';
import { mergeChangedFields, rowFields } from './conflict-disjoint-merge.util';
import {
  aggregateEntityConflict,
  isChangesShapedOp,
  isEntityRow,
  isNewer,
} from './conflict-field-patch.util';
import { foldSyncTimeSpentDeltas, isSyncTimeSpentOp } from './fold-sync-time-spent.util';

/**
 * The fields that describe the task alone. Done state and schedule belong to
 * the archiving. Project, tags and parent have writers that don't declare the
 * task (deleting a tag), so a late re-send could bring back a deleted tag.
 */
const OWN_FIELDS = ['title', 'notes', 'timeEstimate', 'timeSpentOnDay'] as const;
type OwnField = (typeof OWN_FIELDS)[number];
type OwnChanges = Partial<Pick<Task, OwnField>>;

const isArchiveOp = (op: Operation): boolean =>
  op.actionType === ActionType.TASK_SHARED_MOVE_TO_ARCHIVE;

/** The own fields `op` assigns on the task; a time delta assigns none. */
const ownWrites = (op: Operation, taskId: string): OwnChanges => {
  let written: Record<string, unknown> = {};
  if (isEntityRow(op, taskId)) {
    // A 'replace' row states no change, only what its device held.
    if (rowFields(op)) written = extractActionPayload(op.payload);
  } else if (!isSyncTimeSpentOp(op) && isChangesShapedOp(op, 'task', taskId)) {
    written = mergeChangedFields([op], 'task', taskId);
  }
  return Object.fromEntries(
    OWN_FIELDS.filter((field) => written[field] !== undefined).map((field) => [
      field,
      written[field],
    ]),
  );
};

/**
 * Tracked time inside a re-sent `updateTask`. Its `timeSpentOnDay` is a total,
 * which released clients apply as it is. When two devices' totals meet, the
 * later resolver needs to know what its own one added.
 */
const ADDED_TIME_KEY = 'addedTimeOnDay';

const addedTimeOf = (op: Operation): TimeSpentOnDay | undefined =>
  op.actionType === ActionType.TASK_SHARED_UPDATE
    ? (extractActionPayload(op.payload)?.[ADDED_TIME_KEY] as TimeSpentOnDay | undefined)
    : undefined;

const addTime = (time: TimeSpentOnDay, added: TimeSpentOnDay): TimeSpentOnDay => {
  const sum: Record<string, number> = { ...time };
  for (const [day, ms] of Object.entries(added)) {
    // Remote input: stay total on a malformed payload.
    if (Number.isFinite(ms)) sum[day] = (sum[day] || 0) + ms;
  }
  return sum;
};

export interface ArchivedTaskEditGroup {
  timestamp: number;
  changes: OwnChanges & Partial<Pick<Task, 'isDone' | 'doneOn'>>;
  /** What the time in `changes` adds, when deltas alone made it. */
  addedTime?: TimeSpentOnDay;
}

/** The action payload of a re-sent edit. */
export const archivedTaskEditPayload = (
  id: string,
  { changes, addedTime }: ArchivedTaskEditGroup,
): Record<string, unknown> => ({
  task: { id, changes },
  ...(addedTime ? { [ADDED_TIME_KEY]: addedTime } : {}),
});

/**
 * What `edits` make of `task`, grouped by the op that decided each field. A
 * field another op of the conflict wrote later (`allOps`) is left out. Time
 * deltas add to the task's time, like everywhere else. With `isTimeRebased`,
 * `task` holds another device's newer total, so a total of ours that states what
 * it added counts as that delta.
 */
const editGroups = (
  task: Task,
  edits: Operation[],
  allOps: Operation[],
  isTimeRebased = false,
): ArchivedTaskEditGroup[] => {
  const latest = new Map<string, Operation>();
  for (const op of allOps) {
    for (const field of Object.keys(ownWrites(op, task.id))) {
      if (isNewer(op, latest.get(field))) latest.set(field, op);
    }
  }
  const decided = new Map<OwnField, { op: Operation; value: unknown }>();
  let timeSpentOnDay: TimeSpentOnDay = task.timeSpentOnDay ?? {};
  let addedTime: TimeSpentOnDay | undefined = {};
  for (const op of edits) {
    const writes = ownWrites(op, task.id);
    let delta = addedTimeOf(op);
    if (isSyncTimeSpentOp(op)) {
      const none: TimeSpentOnDay = {};
      const folded = foldSyncTimeSpentDeltas(task.id, { timeSpentOnDay: none }, [op]);
      delta = folded['timeSpentOnDay'] as TimeSpentOnDay;
    }
    if (delta && (isTimeRebased || !writes.timeSpentOnDay)) {
      timeSpentOnDay = addTime(timeSpentOnDay, delta);
      addedTime = addedTime && addTime(addedTime, delta);
      decided.set('timeSpentOnDay', { op, value: timeSpentOnDay });
    } else if (writes.timeSpentOnDay && latest.get('timeSpentOnDay') === op) {
      timeSpentOnDay = writes.timeSpentOnDay;
      addedTime = delta;
      decided.set('timeSpentOnDay', { op, value: timeSpentOnDay });
    }
    for (const field of ['title', 'notes', 'timeEstimate'] as const) {
      if (field in writes && latest.get(field) === op) {
        decided.set(field, { op, value: writes[field] });
      }
    }
  }
  const groups = new Map<Operation, OwnChanges>();
  for (const [field, { op, value }] of decided) {
    groups.set(op, { ...groups.get(op), [field]: value });
  }
  return [...groups]
    .map(([op, changes]) => ({
      timestamp: op.timestamp,
      changes,
      ...(changes.timeSpentOnDay && addedTime ? { addedTime } : {}),
    }))
    .sort((x, y) => x.timestamp - y.timestamp);
};

/** Applies the changes the way `updateTask` does, parent totals included. */
const applyChanges = (state: TaskState, id: string, changes: OwnChanges): TaskState => {
  const { timeSpentOnDay, timeEstimate, ...plain } = changes;
  let next = taskAdapter.updateOne({ id, changes: plain }, state);
  if (timeSpentOnDay) next = updateTimeSpentForTask(id, timeSpentOnDay, next);
  if (typeof timeEstimate === 'number') {
    next = updateTimeEstimateForTask({ id, changes }, timeEstimate, next);
  }
  return next;
};

type ArchivedTask = Task & { subTasks?: Task[] };

const archivedTasksOf = (op: Operation): ArchivedTask[] => {
  const tasks = extractActionPayload(op.payload)?.['tasks'];
  return Array.isArray(tasks) ? tasks.filter((task) => !!task?.id) : [];
};

const flatten = (tasks: ArchivedTask[]): Task[] =>
  tasks.flatMap((task) => [task, ...(task.subTasks ?? []).filter((sub) => !!sub?.id)]);

const isCoveredBy = (op: Operation, clock: VectorClock): boolean => {
  const order = compareVectorClocks(op.vectorClock, clock);
  return (
    order === VectorClockComparison.LESS_THAN || order === VectorClockComparison.EQUAL
  );
};

/**
 * The payload of this device's archive op with the edits its snapshot lacks:
 * the ones the op's clock does not cover. That includes this device's own later
 * edits of the archived task, whose ops the resolution rejects too. A copy made
 * by an earlier attempt covers what it carries, so nothing is added twice.
 * Returns the payload itself when there is nothing to add.
 */
export const foldEditsIntoArchive = (
  archiveOp: Operation,
  conflicts: readonly EntityConflict[],
): unknown => {
  const tasks = archivedTasksOf(archiveOp);
  const initial = taskAdapter.setAll(flatten(tasks), initialTaskState);
  let state = initial;
  for (const taskId of new Set(conflicts.map(({ entityId }) => entityId))) {
    if (!state.entities[taskId]) continue;
    const { localOps, remoteOps } = aggregateEntityConflict(
      conflicts.filter(({ entityId }) => entityId === taskId),
    );
    const allOps = [...localOps, ...remoteOps];
    const edits = allOps.filter((op) => !isCoveredBy(op, archiveOp.vectorClock));
    for (const { changes } of editGroups(state.entities[taskId]!, edits, allOps)) {
      state = applyChanges(state, taskId, changes);
    }
  }
  if (state === initial) return archiveOp.payload;

  return withTasks(
    archiveOp,
    tasks.map((task) => {
      const { subTasks } = task;
      const folded = {
        ...state.entities[task.id]!,
        ...(subTasks
          ? { subTasks: subTasks.map((sub) => (sub && state.entities[sub.id]) ?? sub) }
          : {}),
      };
      return isSameFamily(folded, task) ? task : folded;
    }),
  );
};

/** True when folding left the task and all its subtasks as they were. */
const isSameFamily = (folded: ArchivedTask, task: ArchivedTask): boolean =>
  Object.entries(folded).every(
    ([key, value]) => key === 'subTasks' || value === task[key as keyof Task],
  ) && (task.subTasks ?? []).every((sub, index) => folded.subTasks?.[index] === sub);

const withTasks = ({ payload }: Operation, tasks: ArchivedTask[]): unknown =>
  isMultiEntityPayload(payload)
    ? { ...payload, actionPayload: { ...payload.actionPayload, tasks } }
    : { ...(payload as Record<string, unknown>), tasks };

/**
 * What this device still has to write into its own archive of a re-sent archive
 * op: the tasks that took in edits. The other tasks of a bulk archive stay out,
 * because this device may have edited their archived copies since. Undefined
 * when there are none.
 */
export const foldedPartOfArchive = (
  op: Operation,
  localOps: readonly Operation[],
): Operation | undefined => {
  if (!isArchiveOp(op)) return undefined;
  const known = new Set(localOps.filter(isArchiveOp).flatMap(archivedTasksOf));
  const tasks = archivedTasksOf(op).filter((task) => !known.has(task));
  return tasks.length > 0 ? { ...op, payload: withTasks(op, tasks) } : undefined;
};

/**
 * This device's pending edits of an archived task, as changes to the archived
 * task: its snapshot plus every remote edit after it. The snapshot comes from
 * the remote archive op, or from `archivedHere` when this device has the archive
 * already and only edits of the archived task meet. Undefined when the task was
 * restored or deleted meanwhile.
 */
export const archivedTaskEditGroups = (
  { entityId, localOps, remoteOps }: EntityConflict,
  pendingOpIds: ReadonlySet<string>,
  archivedHere?: Task,
): ArchivedTaskEditGroup[] | undefined => {
  const archiveIndex = remoteOps.map(isArchiveOp).lastIndexOf(true);
  const archiveOp = remoteOps[archiveIndex];
  const snapshot = archiveOp
    ? flatten(archivedTasksOf(archiveOp)).find(({ id }) => id === entityId)
    : archivedHere;
  const laterOps = remoteOps.slice(archiveIndex + 1);
  if (
    !snapshot ||
    [...localOps, ...laterOps].some(
      (op) =>
        op.opType === OpType.Delete || op.actionType === ActionType.TASK_SHARED_RESTORE,
    )
  ) {
    return undefined;
  }
  const allOps = [...localOps, ...remoteOps];
  const archived = Object.assign(
    { ...snapshot },
    ...editGroups(snapshot, laterOps, remoteOps).map(({ changes }) => changes),
  ) as Task;
  const pending = localOps.filter((op) => pendingOpIds.has(op.id));
  // A total re-sent by an attempt that died contains the deltas it covers.
  const ownTotals = pending.filter(addedTimeOf);
  const edits = pending.filter(
    (op) =>
      !(archiveOp && isCoveredBy(op, archiveOp.vectorClock)) &&
      !(
        isSyncTimeSpentOp(op) &&
        ownTotals.some((total) => isCoveredBy(op, total.vectorClock))
      ),
  );
  const isTimeRebased = laterOps.some((op) => ownWrites(op, entityId).timeSpentOnDay);
  return editGroups(archived, edits, allOps, isTimeRebased);
};

/**
 * For a task this device restored while another one edited the archived copy:
 * what those edits change on the restored task. Undefined unless the local side
 * is a restore plus later single-task updates, and the remote side `updateTask`
 * ops only. A resolution row beside the restore means the archive never reached
 * the others (#10220): there the task is active, and a restore changes nothing.
 * The restored task may be done again, which the restore op resets.
 */
export const restoredTaskEditGroups = (
  { localOps, remoteOps }: EntityConflict,
  liveTask: Task,
): ArchivedTaskEditGroup[] | undefined => {
  const isSingleUpdate = (op: Operation): boolean =>
    op.opType === OpType.Update &&
    !isMultiEntityOperation(op) &&
    !isArchiveOp(op) &&
    !isLwwUpdatePayload(op.payload);
  if (
    !localOps.some((op) => op.actionType === ActionType.TASK_SHARED_RESTORE) ||
    !localOps.every(isSingleUpdate) ||
    !remoteOps.every(
      (op) => isSingleUpdate(op) && op.actionType === ActionType.TASK_SHARED_UPDATE,
    )
  ) {
    return undefined;
  }
  const groups = editGroups(liveTask, remoteOps, [...localOps, ...remoteOps], true);
  if (liveTask.isDone) {
    const { isDone, doneOn } = liveTask;
    const timestamp = Math.max(...localOps.map((op) => op.timestamp));
    groups.push({ timestamp, changes: { isDone, doneOn } });
  }
  return groups;
};
