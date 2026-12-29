import { describe, expect, it, vi } from 'vitest';
import { deepEqual } from '../src/index';
import type { SyncLogger } from '../src/index';

const createLogger = (): SyncLogger => ({
  log: vi.fn(),
  error: vi.fn(),
  err: vi.fn(),
  normal: vi.fn(),
  verbose: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  critical: vi.fn(),
  debug: vi.fn(),
});

describe('deepEqual', () => {
  it('compares primitives, objects, and arrays', () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual('hello', 'hello')).toBe(true);
    expect(deepEqual(true, true)).toBe(true);
    expect(deepEqual(null, null)).toBe(true);
    expect(deepEqual(1, 2)).toBe(false);
    expect(deepEqual(true, false)).toBe(false);
    expect(deepEqual('a', 'b')).toBe(false);
    expect(deepEqual([{ a: 1 }], [{ a: 1 }])).toBe(true);
    expect(deepEqual({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2] } })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqual([1, 2, 3], [1, 3, 2])).toBe(false);
  });

  it('requires matching object keys even when values are undefined', () => {
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(deepEqual({ nested: { a: undefined } }, { nested: { b: undefined } })).toBe(
      false,
    );
  });

  it('returns false and logs for circular references', () => {
    const logger = createLogger();
    const a: Record<string, unknown> = { value: 1 };
    const b: Record<string, unknown> = { value: 1 };
    a['self'] = a;
    b['self'] = b;

    expect(deepEqual(a, b, { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual detected circular reference, returning false',
    );
  });

  it('returns false and logs for circular arrays', () => {
    const logger = createLogger();
    const a: unknown[] = [1, 2];
    const b: unknown[] = [1, 2];
    a.push(a);
    b.push(b);

    expect(deepEqual(a, b, { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual detected circular reference, returning false',
    );
  });

  /**
   * A DAG — the same object referenced twice — is not a cycle. `structuredClone`
   * preserves aliasing and module-level defaults are routinely aliased (see
   * `hasServerMigrationStateData`, which compares live state against
   * `MODEL_CONFIGS[key].defaultData`), so treating one as circular made
   * structurally identical values compare unequal and minted a full-state
   * SYNC_IMPORT that had no reason to exist.
   */
  it('compares a shared (non-circular) sub-object referenced twice as equal', () => {
    const logger = createLogger();
    const shared = { weekDays: { mon: true, sat: false } };
    const a = { first: { cfg: shared }, second: { cfg: shared } };
    const b = structuredClone(a);

    // structuredClone preserves the aliasing, so both sides are identical in
    // shape AND in sharing.
    expect(b.first.cfg).toBe(b.second.cfg);

    expect(deepEqual(a, b, { logger })).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();

    const unaliased = {
      first: { cfg: { weekDays: { mon: true, sat: false } } },
      second: { cfg: { weekDays: { mon: true, sat: false } } },
    };
    expect(deepEqual(unaliased, structuredClone(unaliased))).toBe(true);

    // Aliasing on ONE side only must not change the answer either: a
    // JSON-sourced state carries no aliasing and is compared against defaults
    // that do.
    expect(deepEqual(unaliased, a)).toBe(true);
    expect(deepEqual(a, unaliased)).toBe(true);
  });

  it('still detects a cycle reached through a shared sub-object', () => {
    const logger = createLogger();
    const makeCyclicViaDag = (): Record<string, unknown> => {
      const shared: Record<string, unknown> = { value: 1 };
      const root: Record<string, unknown> = { first: shared, second: shared };
      shared['root'] = root;
      return root;
    };

    expect(deepEqual(makeCyclicViaDag(), makeCyclicViaDag(), { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual detected circular reference, returning false',
    );
  });

  it('returns false and logs when the default max depth is exceeded', () => {
    const logger = createLogger();
    let a: Record<string, unknown> = { value: 'deep' };
    let b: Record<string, unknown> = { value: 'deep' };
    for (let i = 0; i < 60; i++) {
      a = { nested: a };
      b = { nested: b };
    }

    expect(deepEqual(a, b, { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual exceeded max depth, returning false',
      { maxDepth: 50 },
    );
  });

  it('returns false and logs when max depth is exceeded', () => {
    const logger = createLogger();
    expect(deepEqual({ a: { b: 1 } }, { a: { b: 1 } }, { logger, maxDepth: 1 })).toBe(
      false,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual exceeded max depth, returning false',
      { maxDepth: 1 },
    );
  });
});
