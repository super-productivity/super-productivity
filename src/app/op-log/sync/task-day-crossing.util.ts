import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import { ActionType, Operation, OpType } from '../core/operation.types';
import { toEntityKey } from '../util/entity-key.util';
import { getOpEntityIds } from '../util/get-op-entity-ids.util';

/**
 * Actions that write nothing but which day a task is on (its `dueDay`, the
 * time and reminder a day replaces, and the day lists), so an older one can be
 * dropped whole without losing anything else.
 */
const DAY_ONLY_ACTIONS: ReadonlySet<string> = new Set<string>([
  ActionType.PLANNER_PLAN_TASK_FOR_DAY,
  ActionType.PLANNER_TRANSFER_TASK,
  ActionType.TASK_SHARED_PLAN_FOR_TODAY,
]);

const isDayOnlyOp = (op: Operation): boolean =>
  DAY_ONLY_ACTIONS.has(op.actionType) &&
  op.opType !== OpType.Delete &&
  getOpEntityIds(op).length === 1;

/** Same order on every device, also for two ops of the same millisecond. */
const isNewer = (a: Operation, b: Operation): boolean =>
  a.timestamp > b.timestamp || (a.timestamp === b.timestamp && a.clientId > b.clientId);

/**
 * Drops remote ops that plan a task for a day when a newer concurrent op, from
 * this device's history or earlier in the same download, already planned it
 * (#12623).
 *
 * Planner ops declare `PLANNER`, the plan for today that time tracking adds
 * declares `TASK`. Conflicts are found per declared entity, so the two never
 * met and each device kept the day it received last. Two ops of one declared
 * entity are left to regular conflict detection.
 *
 * A resolution row would be the generic answer, but it carries the whole task
 * and so loses a concurrent rename; dropping an op that writes only the day
 * loses nothing.
 *
 * shortcut: local ops older than the last compaction snapshot are not seen, as
 * for every crossing without pending ops (#9073). Such a plan is applied over
 * the newer day; read the pruned-but-stored ops if that shows up in practice.
 */
export const dropOutdatedDayPlans = (
  remoteOps: Operation[],
  ...localOpsByEntity: ReadonlyMap<string, Operation[]>[]
): Operation[] => {
  const kept: Operation[] = [];
  const keptDayOps: Operation[] = [];
  for (const remoteOp of remoteOps) {
    if (!isDayOnlyOp(remoteOp)) {
      kept.push(remoteOp);
      continue;
    }
    const [taskId] = getOpEntityIds(remoteOp);
    const otherType = remoteOp.entityType === 'TASK' ? 'PLANNER' : 'TASK';
    const key = toEntityKey(otherType, taskId);
    const known = [
      ...localOpsByEntity.flatMap((ops) => ops.get(key) ?? []),
      ...keptDayOps.filter(
        (op) => op.entityType === otherType && getOpEntityIds(op)[0] === taskId,
      ),
    ];
    const isOutdated = known.some(
      (op) =>
        isDayOnlyOp(op) &&
        isNewer(op, remoteOp) &&
        compareVectorClocks(op.vectorClock, remoteOp.vectorClock) ===
          VectorClockComparison.CONCURRENT,
    );
    if (isOutdated) continue;
    kept.push(remoteOp);
    keptDayOps.push(remoteOp);
  }
  return kept;
};
