import {
  ActionType,
  EntityConflict,
  extractActionPayload,
  isLwwUpdatePayload,
  Operation,
  OpType,
} from '../core/operation.types';
import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import { isMultiEntityOperation } from '../util/get-op-entity-ids.util';

type CountOnDay = Record<string, number>;

interface Count {
  day: string;
  newVal: number;
  increaseBy: number;
}

/** The count an op made, or undefined when it set a value or is no count. */
const countOf = (op: Operation): Count | undefined => {
  if (
    (op.actionType !== ActionType.COUNTER_SET_TODAY &&
      op.actionType !== ActionType.COUNTER_SET_FOR_DATE) ||
    isMultiEntityOperation(op)
  ) {
    return undefined;
  }
  // Remote input: stay total on a malformed payload.
  const { today, date, newVal, increaseBy } = extractActionPayload(op.payload) ?? {};
  const day = op.actionType === ActionType.COUNTER_SET_TODAY ? today : date;
  return typeof day === 'string' && Number.isFinite(newVal) && Number.isFinite(increaseBy)
    ? { day, newVal: newVal as number, increaseBy: increaseBy as number }
    : undefined;
};

const isRow = (op: Operation): boolean =>
  op.opType === OpType.Update &&
  !isMultiEntityOperation(op) &&
  isLwwUpdatePayload(op.payload);

/** The days a resolution row leaves; a patch without `countOnDay` leaves them as they are. */
const daysAfterRow = (days: CountOnDay, { payload }: Operation): CountOnDay => {
  const rowDays = extractActionPayload(payload)?.['countOnDay'] as CountOnDay | undefined;
  return (
    rowDays ??
    (isLwwUpdatePayload(payload) && payload.lwwUpdateMode === 'patch' ? days : {})
  );
};

/**
 * #12925: two devices counted the same habit without seeing each other. A count
 * is sent as the new total, so whole-entity LWW would keep one side's count.
 * Returns the `countOnDay` to send instead: what the remote side leaves plus what
 * this device counted.
 *
 * Only for counts that say how much they added (`increaseBy`) on both sides. The
 * remote side may also hold resolution rows: a third device's merge is the total
 * without this device's counts. Every other conflict stays with LWW: a value the
 * user set, a count of an older client, a rename beside a count.
 *
 * What this device counted is read from the state, not summed up from the ops:
 * a running stopwatch is ahead of its last op. `localDays` is the state before
 * the remote ops apply.
 */
export const mergeConcurrentCounts = (
  { entityType, localOps: allLocalOps, remoteOps }: EntityConflict,
  localDays: CountOnDay = {},
): CountOnDay | undefined => {
  // An op whose upload response was lost is still pending here, but already in
  // the total of a remote side that has seen it.
  const newestRemote = remoteOps.at(-1);
  const localOps = allLocalOps.filter(
    (op) =>
      !newestRemote ||
      compareVectorClocks(op.vectorClock, newestRemote.vectorClock) !==
        VectorClockComparison.LESS_THAN,
  );
  if (
    entityType !== 'SIMPLE_COUNTER' ||
    localOps.length === 0 ||
    remoteOps.length === 0 ||
    !localOps.every(countOf) ||
    !remoteOps.every((op) => isRow(op) || countOf(op)) ||
    // An older remote op may have seen a local count that the newest has not.
    !localOps.every((local) =>
      remoteOps.every(
        (remote) =>
          compareVectorClocks(local.vectorClock, remote.vectorClock) ===
          VectorClockComparison.CONCURRENT,
      ),
    )
  ) {
    return undefined;
  }

  // Each day this device counted on, as it was before its first pending count.
  const before: CountOnDay = {};
  for (const op of localOps) {
    const { day, newVal, increaseBy } = countOf(op)!;
    before[day] ??= Math.max(0, newVal - increaseBy);
  }

  let merged: CountOnDay = { ...localDays, ...before };
  for (const op of remoteOps) {
    const count = countOf(op);
    merged = count
      ? { ...merged, [count.day]: Math.max(0, count.newVal) }
      : daysAfterRow(merged, op);
  }
  merged = { ...merged };
  for (const [day, value] of Object.entries(before)) {
    const counted = (localDays[day] ?? 0) - value;
    merged[day] = Math.max(0, (merged[day] ?? 0) + counted);
  }
  return merged;
};
