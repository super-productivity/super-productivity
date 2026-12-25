import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import { uuidv7 } from '../../util/uuid-v7';
import {
  ActionType,
  extractActionPayload,
  isLwwUpdatePayload,
  isMultiEntityPayload,
  Operation,
  OpType,
} from '../core/operation.types';
import type { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { getOpEntityIds } from '../util/get-op-entity-ids.util';

/** Where a task is planned: on a day, at a time, or nowhere (neither is set). */
interface Plan {
  dueDay?: unknown;
  dueWithTime?: unknown;
  remindAt?: unknown;
}

type GetTask = (taskId: string) => Promise<unknown>;

/** Actions that plan a task or clear its plan, mapped to the plan they write. */
const PLAN_BY_ACTION: Readonly<
  Record<string, (payload: Record<string, unknown>) => Plan>
> = {
  [ActionType.PLANNER_PLAN_TASK_FOR_DAY]: ({ day }) => ({ dueDay: day }),
  [ActionType.PLANNER_TRANSFER_TASK]: ({ newDay }) => ({ dueDay: newDay }),
  [ActionType.TASK_SHARED_PLAN_FOR_TODAY]: ({ today }) => ({ dueDay: today }),
  [ActionType.TASK_SHARED_SCHEDULE_WITH_TIME]: ({ dueWithTime }) => ({ dueWithTime }),
  [ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME]: ({ dueWithTime }) => ({ dueWithTime }),
  [ActionType.TASK_SHARED_UNSCHEDULE]: ({ isLeaveInToday, today }) => ({
    dueDay: isLeaveInToday ? today : undefined,
  }),
};

/** A plan made on this device that older ones from elsewhere will overwrite. */
export interface CrossedDayPlan {
  taskId: string;
  op: Operation;
  /** Where the task may be once nothing but the older plans applied. */
  plans: readonly Plan[];
}

const isDayPlan = (op: Operation): boolean =>
  op.actionType in PLAN_BY_ACTION && getOpEntityIds(op).length === 1;

const planOf = (op: Operation): Plan =>
  PLAN_BY_ACTION[op.actionType](extractActionPayload(op.payload));

/**
 * The op to write again. An appointment takes the reminder the task has now, or
 * one that was dismissed since would come back on every device.
 */
const withCurrentReminder = (op: Operation, remindAt: unknown): Operation =>
  isMultiEntityPayload(op.payload) && planOf(op).dueWithTime
    ? {
        ...op,
        payload: {
          ...op.payload,
          actionPayload: { ...op.payload.actionPayload, remindAt },
        },
      }
    : op;

/** A plan for a day may leave a time on the task, so only its day is compared. */
const isPlannedAs = (task: Plan, plan: Plan): boolean =>
  plan.dueDay
    ? task.dueDay === plan.dueDay
    : !task.dueDay && (task.dueWithTime || null) === (plan.dueWithTime || null);

/** Same order on every device, also for two ops of the same millisecond. */
const isNewer = (a: Operation, b: Operation): boolean =>
  a.timestamp > b.timestamp || (a.timestamp === b.timestamp && a.clientId > b.clientId);

/**
 * This device's newest day plan of each task, leaving out refused ones, and the
 * plan each task had when this device created it (also in a refused op).
 */
const getOwnPlans = async (
  store: Pick<OperationLogStoreService, 'getOpsAfterSeq'>,
  clientId: string,
): Promise<{ newestByTask: Map<string, Operation>; createdAs: Map<string, Plan> }> => {
  const newestByTask = new Map<string, Operation>();
  const createdAs = new Map<string, Plan>();
  for (const entry of await store.getOpsAfterSeq(0)) {
    const { op } = entry;
    if (op.clientId !== clientId) continue;
    if (op.entityType === 'TASK' && op.opType === OpType.Create && op.entityId) {
      createdAs.set(
        op.entityId,
        (extractActionPayload(op.payload)['task'] ?? {}) as Plan,
      );
    }
    if (entry.rejectedAt || entry.reducerRejectedAt || !isDayPlan(op)) continue;
    const [taskId] = getOpEntityIds(op);
    const newest = newestByTask.get(taskId);
    if (!newest || !isNewer(newest, op)) newestByTask.set(taskId, op);
  }
  return { newestByTask, createdAs };
};

/** The whole-task row another device sent for a task it kept (LWW), else undefined. */
const wholeTaskRowOf = (op: Operation): string | undefined =>
  op.entityType === 'TASK' &&
  isLwwUpdatePayload(op.payload) &&
  op.payload.lwwUpdateMode === 'replace'
    ? op.entityId
    : undefined;

/**
 * Finds the plans made on this device that a concurrent older one in the
 * download will overwrite (#12623). Clearing a plan counts as one.
 *
 * Planner ops declare `PLANNER`. The plan for today that time tracking adds, an
 * appointment and a cleared plan declare `TASK`. Conflicts are found per
 * declared entity, so the two never meet and every device keeps the plan it
 * received last. Two plans of one declared entity are left to regular conflict
 * detection.
 *
 * One more op overwrites a plan: the row of a device that added the same repeat
 * copy (`rpt_<cfgId>_<day>`) without this one's ops and kept its own (#12926). It
 * counts only while it has the day the copy was created with, so while that device
 * didn't plan it. Only the device that made the plan can answer: the others don't
 * know whether it was changed again since.
 *
 * Reads the whole log, not only the ops since the last snapshot: an app start
 * saves one, and the older plan may arrive days after this one was uploaded.
 * That is slow on a long log, so only for a task that another device moved
 * without knowing everything this one did.
 */
export const findCrossedDayPlans = async (
  remoteOps: readonly Operation[],
  store: Pick<OperationLogStoreService, 'getOpsAfterSeq' | 'getVectorClock'>,
  clientId: string | null,
  getTask: GetTask,
): Promise<CrossedDayPlan[]> => {
  const remoteByTask = new Map<string, Operation[]>();
  for (const op of remoteOps.filter(isDayPlan)) {
    const [taskId] = getOpEntityIds(op);
    remoteByTask.set(taskId, [...(remoteByTask.get(taskId) ?? []), op]);
  }
  const rowsByTask = new Map<string, Operation>();
  for (const op of remoteOps) {
    const taskId = wholeTaskRowOf(op);
    if (taskId && !remoteByTask.has(taskId)) rowsByTask.set(taskId, op);
  }
  if (!clientId || remoteByTask.size + rowsByTask.size === 0) return [];

  const ownCounter = (await store.getVectorClock())?.[clientId] ?? 0;
  const moved: { taskId: string; task: Plan; remotePlans: Operation[] }[] = [];
  for (const [taskId, remotePlans] of remoteByTask) {
    const task = (await getTask(taskId)) as Plan | undefined;
    if (!task) continue;
    const isMoved = remotePlans.some(
      (remote) =>
        (remote.vectorClock[clientId] ?? 0) < ownCounter &&
        !isPlannedAs(task, planOf(remote)),
    );
    if (isMoved) moved.push({ taskId, task, remotePlans });
  }
  const movedByRow: { taskId: string; task: Plan; row: Operation; rowPlan: Plan }[] = [];
  for (const [taskId, row] of rowsByTask) {
    const task = (await getTask(taskId)) as Plan | undefined;
    const rowPlan = extractActionPayload(row.payload) as Plan;
    if (
      task &&
      (row.vectorClock[clientId] ?? 0) < ownCounter &&
      !isPlannedAs(task, rowPlan)
    ) {
      movedByRow.push({ taskId, task, row, rowPlan });
    }
  }
  if (moved.length + movedByRow.length === 0) return [];

  const { newestByTask: newestOwnPlans, createdAs } = await getOwnPlans(store, clientId);
  const crossed: CrossedDayPlan[] = [];
  for (const { taskId, task, row, rowPlan } of movedByRow) {
    const op = newestOwnPlans.get(taskId);
    const created = createdAs.get(taskId);
    if (
      op?.entityType !== 'PLANNER' ||
      !created?.dueDay ||
      rowPlan.dueDay !== created.dueDay ||
      rowPlan.dueWithTime ||
      !isPlannedAs(task, planOf(op)) ||
      compareVectorClocks(op.vectorClock, row.vectorClock) !==
        VectorClockComparison.CONCURRENT
    ) {
      continue;
    }
    crossed.push({ taskId, op, plans: [planOf(op), rowPlan] });
  }
  for (const { taskId, task, remotePlans } of moved) {
    const op = newestOwnPlans.get(taskId);
    // Changed again since: the plan no longer says where the task belongs.
    if (!op || !isPlannedAs(task, planOf(op))) continue;
    const isCrossed = remotePlans.some(
      (remote) =>
        remote.entityType !== op.entityType && !isPlannedAs(task, planOf(remote)),
    );
    const isNewest = remotePlans.every(
      (remote) =>
        isNewer(op, remote) &&
        compareVectorClocks(op.vectorClock, remote.vectorClock) ===
          VectorClockComparison.CONCURRENT,
    );
    if (!isCrossed || !isNewest) continue;
    crossed.push({
      taskId,
      op: withCurrentReminder(op, task.remindAt),
      plans: [op, ...remotePlans].map(planOf),
    });
  }
  return crossed;
};

/**
 * Writes the crossed plans again, now with knowledge of the older ones, so
 * every device applies them last: also one that joins later and replays the
 * server's order, and one on a release without this fix.
 *
 * A resolution row would be the generic answer, but it carries the whole task
 * and so loses a concurrent rename. The timestamp stays that of the user's
 * plan, so a newer one from a third device still wins.
 *
 * shortcut: a plan that compaction already removed from the log (after seven
 * days, one when storage is full) is not seen, and a crash between applying the
 * older plan and this append leaves its day. Store the plan's clock on the task if it shows up.
 *
 * @returns the written ops, for the caller to apply
 */
export const reissueCrossedDayPlans = async (
  crossed: readonly CrossedDayPlan[],
  store: Pick<OperationLogStoreService, 'appendMixedSourceBatchSkipDuplicates'>,
  getTask: GetTask,
): Promise<Operation[]> => {
  const ops: Operation[] = [];
  for (const { taskId, op, plans } of crossed) {
    const task = (await getTask(taskId)) as Plan | undefined;
    // Something else in the download may have moved or removed the task as well.
    if (!task || !plans.some((plan) => isPlannedAs(task, plan))) continue;
    ops.push({ ...op, id: uuidv7() });
  }
  if (ops.length === 0) return [];
  const { written } = await store.appendMixedSourceBatchSkipDuplicates([
    { ops, source: 'local' },
  ]);
  return written.map((entry) => entry.op);
};
