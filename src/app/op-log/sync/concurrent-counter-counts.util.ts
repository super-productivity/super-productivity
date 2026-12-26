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

/** The fields a `'patch'` row writes or clears, or undefined for any other op. */
const patchedFieldsOf = (op: Operation): string[] | undefined =>
  op.opType === OpType.Update &&
  !isMultiEntityOperation(op) &&
  isLwwUpdatePayload(op.payload) &&
  op.payload.lwwUpdateMode === 'patch'
    ? [
        ...Object.keys(extractActionPayload(op.payload)),
        ...(op.payload.clearedFields ?? []),
      ].filter((key) => key !== 'id')
    : undefined;

/**
 * The days of a row that added up counts (`_tryMergeCounter`), which holds only
 * `countOnDay`. A row that also holds other fields resolved a rename or a set value
 * by LWW and may have dropped counts of this device already: adding to it would
 * keep that loss.
 */
const mergedDaysOf = (op: Operation): CountOnDay | undefined =>
  patchedFieldsOf(op)?.every((key) => key === 'countOnDay')
    ? (extractActionPayload(op.payload)['countOnDay'] as CountOnDay | undefined)
    : undefined;

/** A row that writes other fields only, such as a kept rename: it dropped no count. */
const isRowWithoutCounts = (op: Operation): boolean =>
  patchedFieldsOf(op)?.includes('countOnDay') === false;

/**
 * #12925: two devices counted the same habit without seeing each other. A count
 * is sent as the new total, so whole-entity LWW would keep one side's count.
 * Returns the `countOnDay` to send instead: what the remote side leaves plus what
 * this device counted.
 *
 * Only for counts that say how much they added (`increaseBy`) on both sides. The
 * remote side may also hold a third device's merge, which is the total without
 * this device's counts, and rows that leave the counts alone. Every other conflict
 * stays with LWW: a value the user set, a stopwatch, a count of an older client, a
 * rename that isn't resolved yet.
 *
 * `localDays` is the state before the remote ops apply. What this device counted
 * is its difference to the value before the first pending count.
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
    !remoteOps.every((op) => countOf(op) || mergedDaysOf(op) || isRowWithoutCounts(op)) ||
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
      : (mergedDaysOf(op) ?? merged);
  }
  merged = { ...merged };
  for (const [day, value] of Object.entries(before)) {
    const counted = (localDays[day] ?? 0) - value;
    merged[day] = Math.max(0, (merged[day] ?? 0) + counted);
  }
  return merged;
};
