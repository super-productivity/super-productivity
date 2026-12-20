import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import { uuidv7 } from '../../util/uuid-v7';
import {
  ActionType,
  EntityType,
  extractActionPayload,
  Operation,
  OpType,
} from '../core/operation.types';
import type { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { toEntityKey } from '../util/entity-key.util';
import { getOpEntityIds } from '../util/get-op-entity-ids.util';

/** Actions that put a task on a day, mapped to the payload field naming it. */
const DAY_FIELD_BY_ACTION: Readonly<Record<string, string>> = {
  [ActionType.PLANNER_PLAN_TASK_FOR_DAY]: 'day',
  [ActionType.PLANNER_TRANSFER_TASK]: 'newDay',
  [ActionType.TASK_SHARED_PLAN_FOR_TODAY]: 'today',
};

type DueDay = string | null | undefined;
type GetTask = (taskId: string) => Promise<unknown>;

/** A plan made on this device that older ones from elsewhere will overwrite. */
export interface CrossedDayPlan {
  taskId: string;
  op: Operation;
  /** The days the task may be on once nothing but the older plans applied. */
  days: readonly DueDay[];
}

const isDayPlan = (op: Operation): boolean =>
  op.actionType in DAY_FIELD_BY_ACTION &&
  op.opType !== OpType.Delete &&
  getOpEntityIds(op).length === 1;

const dayOf = (op: Operation): DueDay =>
  extractActionPayload(op.payload)[DAY_FIELD_BY_ACTION[op.actionType]] as DueDay;

const getDueDay = async (getTask: GetTask, taskId: string): Promise<DueDay> =>
  ((await getTask(taskId)) as { dueDay?: DueDay } | undefined)?.dueDay;

/** Same order on every device, also for two ops of the same millisecond. */
const isNewer = (a: Operation, b: Operation): boolean =>
  a.timestamp > b.timestamp || (a.timestamp === b.timestamp && a.clientId > b.clientId);

/**
 * Finds the days planned on this device that a concurrent older plan in the
 * download will overwrite (#12623).
 *
 * Planner ops declare `PLANNER`, the plan for today that time tracking adds
 * declares `TASK`. Conflicts are found per declared entity, so the two never
 * meet and every device keeps the day it received last. Two plans of one
 * declared entity are left to regular conflict detection.
 */
export const findCrossedDayPlans = async (
  remoteOps: readonly Operation[],
  opsByEntity: ReadonlyMap<string, Operation[]>,
  clientId: string | null,
  getTask: GetTask,
): Promise<CrossedDayPlan[]> => {
  const remoteByTask = new Map<string, Operation[]>();
  for (const op of remoteOps.filter(isDayPlan)) {
    const [taskId] = getOpEntityIds(op);
    remoteByTask.set(taskId, [...(remoteByTask.get(taskId) ?? []), op]);
  }

  const crossed: CrossedDayPlan[] = [];
  for (const [taskId, remotePlans] of remoteByTask) {
    const ownPlans = ['TASK', 'PLANNER']
      .flatMap((type) => opsByEntity.get(toEntityKey(type as EntityType, taskId)) ?? [])
      .filter((own) => own.clientId === clientId && isDayPlan(own));
    if (ownPlans.length === 0) continue;
    const op = ownPlans.reduce((newest, own) => (isNewer(newest, own) ? newest : own));
    const day = dayOf(op);
    const isCrossed = remotePlans.some(
      (remote) => remote.entityType !== op.entityType && dayOf(remote) !== day,
    );
    const isNewest = remotePlans.every(
      (remote) =>
        isNewer(op, remote) &&
        compareVectorClocks(op.vectorClock, remote.vectorClock) ===
          VectorClockComparison.CONCURRENT,
    );
    if (!day || !isCrossed || !isNewest) continue;
    // Changed again since: the plan no longer says where the task belongs.
    if ((await getDueDay(getTask, taskId)) !== day) continue;
    crossed.push({ taskId, op, days: [day, ...remotePlans.map(dayOf)] });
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
 * shortcut: plans older than the last compaction are not seen, as for every
 * crossing without pending ops (#9073), and a crash between applying the older
 * plan and this append leaves its day. Scan the log for both if it shows up.
 *
 * @returns the written ops, for the caller to apply
 */
export const reissueCrossedDayPlans = async (
  crossed: readonly CrossedDayPlan[],
  store: Pick<OperationLogStoreService, 'appendMixedSourceBatchSkipDuplicates'>,
  getTask: GetTask,
): Promise<Operation[]> => {
  const ops: Operation[] = [];
  for (const { taskId, op, days } of crossed) {
    // Something else in the download may have moved the task as well.
    if (!days.includes(await getDueDay(getTask, taskId))) continue;
    ops.push({ ...op, id: uuidv7() });
  }
  if (ops.length === 0) return [];
  const { written } = await store.appendMixedSourceBatchSkipDuplicates([
    { ops, source: 'local' },
  ]);
  return written.map((entry) => entry.op);
};
