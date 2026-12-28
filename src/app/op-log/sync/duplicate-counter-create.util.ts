import {
  EntityConflict,
  extractActionPayload,
  isLwwUpdatePayload,
  Operation,
  OpType,
} from '../core/operation.types';
import { isMultiEntityOperation } from '../util/get-op-entity-ids.util';
import { clearedFieldsOf } from './conflict-disjoint-merge.util';
import { replayUpdateOnRecreatedEntity } from './replay-update-on-recreated-entity.util';

type Entity = Record<string, unknown>;
type CountOnDay = Record<string, number>;

const isCreate = (op: Operation): boolean => op.opType === OpType.Create;

/** The counter as the remote ops leave it, starting from their create. */
const foldRemoteCounter = (remoteOps: Operation[]): Entity | undefined => {
  let counter: Entity | undefined;
  for (const op of remoteOps) {
    const payload = extractActionPayload(op.payload);
    if (isCreate(op)) {
      counter ??= payload['simpleCounter'] as Entity | undefined;
    } else if (isLwwUpdatePayload(op.payload)) {
      counter =
        op.payload.lwwUpdateMode === 'patch' ? { ...counter, ...payload } : payload;
      for (const field of clearedFieldsOf(op)) {
        counter = { ...counter, [field]: undefined };
      }
    } else if (counter) {
      counter = replayUpdateOnRecreatedEntity(counter, op) ?? counter;
    }
  }
  return counter;
};

const maxPerDay = (a: CountOnDay = {}, b: CountOnDay = {}): CountOnDay => {
  const merged = { ...a };
  for (const [day, count] of Object.entries(b)) {
    merged[day] = Math.max(merged[day] ?? 0, count);
  }
  return merged;
};

/**
 * Two devices created the same counter without seeing each other. Only plugins
 * do that: they name their counters themselves (`setCounter('daily-commits')`),
 * while a habit from the UI gets a random id.
 *
 * Whole-entity LWW would keep one side's `countOnDay`, so two counts on a
 * device that starts later would replace every day the other one collected.
 * The result is instead the winner's counter with the higher count of each day.
 * The maximum is the same on every device, in any order and any number of
 * times; a sum would count a day twice when a third device merges again.
 *
 * Both creates must be in the conflict. A count that crosses an already sent
 * merge is an ordinary habit conflict, where one side's `countOnDay` wins.
 *
 * Returns undefined when this is not such a conflict: whole-entity LWW decides.
 */
export const mergeDuplicateCounterCreate = (
  { entityType, localOps, remoteOps }: EntityConflict,
  localCounter: Entity,
  winner: 'local' | 'remote',
): Entity | undefined => {
  const allOps = [...localOps, ...remoteOps];
  if (
    entityType !== 'SIMPLE_COUNTER' ||
    !localOps.some(isCreate) ||
    !remoteOps.some(isCreate) ||
    allOps.some((op) => op.opType === OpType.Delete || isMultiEntityOperation(op))
  ) {
    return undefined;
  }
  const remoteCounter = foldRemoteCounter(remoteOps);
  if (!remoteCounter) return undefined;
  return {
    ...(winner === 'local' ? localCounter : remoteCounter),
    countOnDay: maxPerDay(
      localCounter['countOnDay'] as CountOnDay,
      remoteCounter['countOnDay'] as CountOnDay,
    ),
  };
};
