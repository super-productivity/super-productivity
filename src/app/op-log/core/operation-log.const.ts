/**
 * Lock names for cross-tab synchronization via LockService.
 *
 * These locks prevent race conditions when multiple tabs or operations
 * try to access shared resources (IndexedDB, sync endpoints) simultaneously.
 *
 * IMPORTANT: These names are also used in tests - update tests if renaming.
 */
export const LOCK_NAMES = {
  /**
   * Serializes archive task read-modify-write cycles across tabs. This stays
   * separate from OPERATION_LOG because remote archive handlers already run
   * while holding that non-reentrant lock.
   */
  TASK_ARCHIVE: 'sp_task_archive',
} as const;

/**
 * Maximum time to wait for lock acquisition before throwing (milliseconds).
 * If a lock holder crashes or stalls, waiters would hang indefinitely without this.
 * Default: 30 seconds - long enough for legitimate operations (compaction can take ~5s),
 * short enough that the user doesn't stare at a frozen spinner for minutes.
 */
export const LOCK_ACQUISITION_TIMEOUT_MS = 30000;

/**
 * Maximum number of operations in a single batchUpdateForProject call.
 * Large batch operations are automatically chunked into smaller batches
 * to prevent oversized operation payloads.
 * Default: 50 operations per batch
 */
export const MAX_BATCH_OPERATIONS_SIZE = 50;

/**
 * Minimum length for client IDs in vector clocks.
 * Short IDs are rejected to prevent accidental collisions.
 */
export const MIN_CLIENT_ID_LENGTH = 5;

/**
 * Duration in milliseconds to suppress selector-based effects after sync completes.
 * This prevents "repair" effects from creating redundant operations based on
 * freshly-synced state that looks like it needs repair.
 *
 * The timing gap problem:
 * 1. Tab gains focus → sync triggers
 * 2. Remote ops applied (isApplyingRemoteOps = true)
 * 3. Sync finishes, isApplyingRemoteOps = false
 * 4. Selectors re-evaluate with new state
 * 5. Effects fire and create operations that conflict with just-synced state
 *
 * This cooldown extends the suppression window to prevent step 5.
 * Default: 2 seconds
 */
export const POST_SYNC_COOLDOWN_MS = 2000;

// ============================================================================
// IndexedDB Open Retry Configuration (Issue #6255)
// ============================================================================

/**
 * Number of retry attempts when opening IndexedDB fails.
 * Total attempts = 1 initial + IDB_OPEN_RETRIES retries.
 * Transient failures (file locks, temporary I/O issues) may resolve on retry.
 * On Linux desktop environments, session logout/login with autostart can leave
 * stale LevelDB locks for 5-15+ seconds, so the total retry window must be long
 * enough to outlast this.
 * @see https://github.com/johannesjo/super-productivity/issues/6255
 * @see https://github.com/super-productivity/super-productivity/issues/7191
 */
export const IDB_OPEN_RETRIES = 5;

/**
 * Number of retry attempts for IndexedDB open errors that do NOT look like
 * session-restart file locks (e.g. generic `AbortError`, `UnknownError`).
 *
 * Matches master's pre-PR retry count (3) so the non-lock path keeps the
 * existing behavior; the new long window is only applied when the error
 * looks lock-related.
 *
 * With 3 retries at a 1000ms base, the non-lock wall-clock ceiling is
 * 1s + 2s + 4s = 7s (delays before attempts 2, 3, 4; no delay after the
 * final attempt). That matters because every op-log read/write awaits
 * `_ensureInit()`, so a 31s retry window on a non-lock error would block
 * the entire op-log subsystem for 31s before the hydrator's alert dialog
 * (`OperationLogHydratorService._showIndexedDBOpenError`) reaches the user.
 * For non-lock errors there is no expectation that waiting helps, so fail
 * fast and let the error surface sooner.
 *
 * @see https://github.com/super-productivity/super-productivity/issues/7191
 */
export const IDB_OPEN_RETRIES_NON_LOCK = 3;

/**
 * Base delay for IndexedDB open retry exponential backoff (milliseconds).
 * Delays follow `BASE * 2^(attempt-1)`; see `IDB_OPEN_RETRIES` and
 * `IDB_OPEN_RETRIES_NON_LOCK` for the resulting windows.
 */
export const IDB_OPEN_RETRY_BASE_DELAY_MS = 1000;
