import { OpLog } from '../log';
import {
  VectorClock as SharedVectorClock,
  compareVectorClocks as sharedCompareVectorClocks,
  mergeVectorClocks as sharedMergeVectorClocks,
  limitVectorClockSize as sharedLimitVectorClockSize,
  MAX_VECTOR_CLOCK_SIZE,
  VectorClockComparison,
} from '@sp/sync-core';
import { MIN_CLIENT_ID_LENGTH } from '../../op-log/core/operation-log.const';
import { Subject } from 'rxjs';

/**
 * Vector Clock implementation for distributed synchronization
 *
 * A vector clock is a data structure used to determine the partial ordering of events
 * in a distributed system and detect causality violations.
 *
 * Each process/device maintains its own component in the vector, incrementing it
 * on local updates. This allows us to determine if two states are:
 * - EQUAL: Same vector values
 * - LESS_THAN: A happened before B
 * - GREATER_THAN: B happened before A
 * - CONCURRENT: Neither happened before the other (true conflict)
 *
 * IMPORTANT: Core comparison logic is shared with the server via @sp/sync-core.
 * This file wraps the shared logic with null handling for client-side use.
 */

/**
 * Vector clock data structure
 * Maps client IDs to their respective clock values
 */
export type VectorClock = SharedVectorClock;

/**
 * Result of comparing two vector clocks (EQUAL | LESS_THAN | GREATER_THAN | CONCURRENT).
 * Re-exported from @sp/sync-core so client and server share one definition.
 */
export { VectorClockComparison } from '@sp/sync-core';

/**
 * Check if a vector clock is empty or uninitialized
 * @param clock The vector clock to check
 * @returns True if the clock is null, undefined, or has no entries
 */
export const isVectorClockEmpty = (clock: VectorClock | null | undefined): boolean => {
  return !clock || Object.keys(clock).length === 0;
};

/**
 * Compare two vector clocks to determine their relationship.
 *
 * Uses the shared implementation from @sp/sync-core to ensure
 * client and server produce identical results. This wrapper adds
 * null/undefined handling for client-side convenience.
 *
 * @param a First vector clock
 * @param b Second vector clock
 * @returns The comparison result
 */
export const compareVectorClocks = (
  a: VectorClock | null | undefined,
  b: VectorClock | null | undefined,
): VectorClockComparison => {
  // Coerce null/undefined to {} and delegate to shared implementation.
  // This ensures parity: shared treats missing keys as 0, so {} and {a:0} are EQUAL.
  const result = sharedCompareVectorClocks(a ?? {}, b ?? {});
  return result;
};

/**
 * Increment a client's component in the vector clock
 * Creates a new vector clock with the incremented value
 *
 * @param clock The current vector clock
 * @param clientId The client ID to increment
 * @returns A new vector clock with the incremented value
 */
export const incrementVectorClock = (
  clock: VectorClock | null | undefined,
  clientId: string,
): VectorClock => {
  if (
    !clientId ||
    typeof clientId !== 'string' ||
    clientId.length < MIN_CLIENT_ID_LENGTH
  ) {
    OpLog.critical('incrementVectorClock: Invalid clientId', {
      clientId,
      type: typeof clientId,
      length: clientId?.length,
      stackTrace: new Error().stack,
    });
    throw new Error(`Invalid clientId for vector clock increment: ${clientId}`);
  }

  const newClock = { ...(clock || {}) };
  const currentValue = newClock[clientId] ?? 0;

  // Log for debugging
  OpLog.verbose('incrementVectorClock', {
    clientId,
    // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
    currentValue,
    allClients: Object.keys(newClock),
  });

  // Handle overflow - throw error instead of silently resetting
  // Resetting to 1 would break causality (new ops appear older than previous ops)
  // User must do a SYNC_IMPORT to properly reset clocks across all clients
  if (currentValue >= Number.MAX_SAFE_INTEGER - 1000) {
    OpLog.critical('Vector clock component overflow detected', {
      clientId,
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      currentValue,
    });
    throw new Error(
      'Vector clock overflow detected. A full sync reset (SYNC_IMPORT) is required. ' +
        'This is extremely rare and indicates very long-term usage.',
    );
  }

  newClock[clientId] = currentValue + 1;

  return newClock;
};

/**
 * Merge two vector clocks by taking the maximum value for each component.
 *
 * Uses the shared implementation from @sp/sync-core to ensure
 * client and server produce identical results. This wrapper adds
 * null/undefined handling for client-side convenience.
 *
 * @param a First vector clock
 * @param b Second vector clock
 * @returns A new merged vector clock
 */
export const mergeVectorClocks = (
  a: VectorClock | null | undefined,
  b: VectorClock | null | undefined,
): VectorClock => {
  // Handle null/undefined cases (shared implementation requires non-null)
  if (isVectorClockEmpty(a)) return { ...(b || {}) };
  if (isVectorClockEmpty(b)) return { ...(a || {}) };

  // Delegate to shared implementation
  return sharedMergeVectorClocks(a!, b!);
};

/**
 * Get a human-readable string representation of a vector clock
 * Useful for debugging and logging
 *
 * @param clock The vector clock
 * @returns A string representation
 */
export const vectorClockToString = (clock: VectorClock | null | undefined): string => {
  if (isVectorClockEmpty(clock)) {
    return '{}';
  }

  const entries = Object.entries(clock!)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, val]) => `${id}:${val}`);

  return `{${entries.join(', ')}}`;
};

/**
 * Emits when vector clock pruning occurs.
 * Subscribe to this to notify the user about the pruning event.
 */
export const vectorClockPruned$ = new Subject<{
  originalSize: number;
  maxSize: number;
}>();

/**
 * Limits the size of a vector clock by keeping only the most active clients.
 * Wraps the shared implementation from @sp/sync-core with client-side logging.
 *
 * @param clock The vector clock to limit
 * @param preserveClientIds Client IDs to always keep when present — the current
 *   client, plus the latest full-state import author so post-import ops keep
 *   proving causal knowledge of the import (#9096)
 * @returns A vector clock with at most MAX_VECTOR_CLOCK_SIZE entries
 */
export const limitVectorClockSize = (
  clock: VectorClock,
  preserveClientIds: string[],
): VectorClock => {
  const entries = Object.entries(clock);
  if (entries.length <= MAX_VECTOR_CLOCK_SIZE) {
    return clock;
  }

  const limited = sharedLimitVectorClockSize(clock, preserveClientIds);
  const prunedIds = Object.keys(clock).filter((id) => !(id in limited));

  // WARN (not info): pruning is meant to be rare, so when it fires it is worth
  // surfacing in the exported log history users share in bug reports (see issue
  // #8696). clientIds are safe to log — they are not user content — and knowing
  // which identities keep churning is the key diagnostic for stale-device
  // accumulation.
  OpLog.warn('Vector clock pruning triggered', {
    originalSize: entries.length,
    maxSize: MAX_VECTOR_CLOCK_SIZE,
    preserveClientIds,
    prunedCount: prunedIds.length,
    prunedIds,
    survivingIds: Object.keys(limited),
  });

  vectorClockPruned$.next({
    originalSize: entries.length,
    maxSize: MAX_VECTOR_CLOCK_SIZE,
  });

  return limited;
};
