import { NOOP_SYNC_LOGGER, SyncLogger } from './sync-logger';

const DEFAULT_MAX_DEEP_EQUAL_DEPTH = 50;

export interface DeepEqualOptions {
  logger?: SyncLogger;
  maxDepth?: number;
}

const deepEqualInner = (
  a: unknown,
  b: unknown,
  logger: SyncLogger,
  maxDepth: number,
  seen: WeakSet<object>,
  depth: number,
): boolean => {
  if (depth > maxDepth) {
    logger.warn('sync-core.deepEqual exceeded max depth, returning false', {
      maxDepth,
    });
    return false;
  }

  if (a === b) return true;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;

  if (typeof a === 'object') {
    // `seen` tracks the objects on the CURRENT path, not everything visited, so
    // it must be unwound on the way back up. A shared sub-object referenced
    // twice (a DAG, not a cycle) is legitimate — `structuredClone` preserves
    // aliasing and module-level defaults are routinely aliased — and leaving it
    // in `seen` made the second visit bail as "circular", so two structurally
    // identical values compared unequal. A real cycle revisits an ANCESTOR,
    // which is still on the path, so it is still caught.
    //
    // shortcut: unwinding also drops the incidental memoisation, so a heavily
    // aliased DAG is re-walked per reference (measured: fan-out 6 x depth 8 =
    // 1.7M visits, ~530ms). No caller is anywhere near that — payloads arrive
    // as JSON (pure trees, no aliasing) and the aliased inputs are small
    // module-level config defaults — so this stays unguarded. If one ever is,
    // add a proven-equal pair cache rather than reverting to a visited set.
    if (seen.has(a as object) || seen.has(b as object)) {
      logger.warn('sync-core.deepEqual detected circular reference, returning false');
      return false;
    }
    seen.add(a as object);
    seen.add(b as object);

    try {
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        return a.every((val, i) =>
          deepEqualInner(val, b[i], logger, maxDepth, seen, depth + 1),
        );
      }

      if (Array.isArray(a) !== Array.isArray(b)) return false;

      const aRecord = a as Record<string, unknown>;
      const bRecord = b as Record<string, unknown>;
      const aKeys = Object.keys(aRecord);
      const bKeys = Object.keys(bRecord);
      if (aKeys.length !== bKeys.length) return false;
      if (!aKeys.every((key) => Object.prototype.hasOwnProperty.call(bRecord, key))) {
        return false;
      }

      return aKeys.every((key) =>
        deepEqualInner(aRecord[key], bRecord[key], logger, maxDepth, seen, depth + 1),
      );
    } finally {
      seen.delete(a as object);
      seen.delete(b as object);
    }
  }

  return false;
};

export const deepEqual = (
  a: unknown,
  b: unknown,
  options: DeepEqualOptions = {},
): boolean =>
  deepEqualInner(
    a,
    b,
    options.logger ?? NOOP_SYNC_LOGGER,
    options.maxDepth ?? DEFAULT_MAX_DEEP_EQUAL_DEPTH,
    new WeakSet(),
    0,
  );
