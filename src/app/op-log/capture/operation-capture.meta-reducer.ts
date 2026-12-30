import { Action, ActionReducer } from '@ngrx/store';
import {
  isPersistentAction,
  PersistentAction,
} from '../core/persistent-action.interface';
import { OperationCaptureService } from './operation-capture.service';
import { OpLog } from '../../core/log';
import { devError } from '../../util/dev-error';
import { markReducerRejectedAction } from '../../root-store/meta/reducer-failure-guard.meta-reducer';

// ═══════════════════════════════════════════════════════════════════════════
// ARCHITECTURAL DEBT: Module-Level State for Meta-Reducer Service Injection
// ═══════════════════════════════════════════════════════════════════════════
//
// Meta-reducers in NgRx are pure functions that cannot use Angular's dependency
// injection directly. To enable the capture service to be called from within
// the meta-reducer, we use module-level mutable state.
//
// This pattern has tradeoffs:
// PROS:
// - Works with NgRx's pure function requirement
// - Service is initialized once, used synchronously
// - Simple to understand and debug
//
// CONS:
// - Breaks pure function convention (hidden side effect)
// - Requires explicit initialization in app bootstrap
// - Test setup must call setOperationCaptureService()
// - If actions dispatch before init, operations are lost (with warning logged)
//
// POTENTIAL REFACTORING APPROACHES:
// 1. Use NgRx's META_REDUCERS token with a factory provider that creates a
//    closure over the injected service. This would require structural changes
//    to how metaReducers are registered in StoreModule.forRoot().
// 2. Use Angular's APP_INITIALIZER to guarantee service is set before any
//    actions dispatch (currently done, but coupling is implicit).
// 3. Store before-state in action metadata instead of capturing in meta-reducer
//    (would require changes to all persistent actions).
//
// Current implementation is stable and well-tested. Refactoring should be
// considered only if significant architectural changes are planned.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Reference to the consolidated service needed by the meta-reducer.
 * Set during app initialization via `setOperationCaptureService()`.
 *
 * We use this pattern because meta-reducers are pure functions and cannot
 * use Angular's dependency injection directly.
 */
let operationCaptureService: OperationCaptureService | null = null;

/**
 * Track consecutive capture failures to detect persistent issues.
 * If failures accumulate, something is seriously wrong with sync.
 */
let consecutiveCaptureFailures = 0;
const MAX_CONSECUTIVE_FAILURES_BEFORE_WARNING = 3;

/**
 * Flag indicating whether remote operations are currently being applied.
 * When true, local user interactions are buffered instead of immediately captured.
 *
 * This prevents the "slow device cascade" problem where:
 * 1. User syncs after a long time, many operations need to be applied
 * 2. User interacts with the app during sync (creates a task, clicks done, etc.)
 * 3. These interactions would be captured with superseded vector clocks
 * 4. When uploaded, these ops would conflict with the remote ops just downloaded
 *
 * Instead, actions are buffered and processed after sync completes with fresh
 * vector clocks that include the newly-applied remote operations.
 *
 * Set by HydrationStateService via setIsApplyingRemoteOps().
 */
let isApplyingRemoteOps = false;

/**
 * Buffer for actions that arrive during sync replay.
 * These are processed after sync completes to ensure they get fresh vector clocks.
 */
let deferredActions: PersistentAction[] = [];

/**
 * Tracks actions that were deferred (buffered) during sync replay.
 * The effect uses this to skip deferred actions — they will be processed
 * later by processDeferredActions() with fresh vector clocks.
 *
 * Without this, deferred actions would be double-written: once by the effect
 * (which sees them on the Actions observable) and again by processDeferredActions().
 * The effect's dequeue() would also desync the queue since nothing was enqueued.
 */
const deferredActionSet = new WeakSet<PersistentAction>();

/**
 * Checks whether an action was deferred (buffered for post-sync processing).
 * Used by the effect to skip deferred actions in the normal persistence path.
 */
export const isDeferredAction = (action: PersistentAction): boolean => {
  return deferredActionSet.has(action);
};

/**
 * Sets the service instance for the meta-reducer.
 * Must be called during app initialization before any persistent actions are dispatched.
 */
export const setOperationCaptureService = (service: OperationCaptureService): void => {
  operationCaptureService = service;
  OpLog.normal('operationCaptureMetaReducer: Service initialized');
};

/**
 * Gets the current OperationCaptureService instance.
 */
export const getOperationCaptureService = (): OperationCaptureService | null => {
  return operationCaptureService;
};

/**
 * Sets the flag indicating whether remote operations are being applied.
 * Called by HydrationStateService.startApplyingRemoteOps() and endApplyingRemoteOps().
 *
 * When true, local user interactions will not be captured as operations.
 * This prevents superseded vector clocks and conflicts during sync.
 */
export const setIsApplyingRemoteOps = (value: boolean): void => {
  isApplyingRemoteOps = value;
};

/**
 * Gets the current state of the isApplyingRemoteOps flag.
 */
export const getIsApplyingRemoteOps = (): boolean => {
  return isApplyingRemoteOps;
};

/**
 * Soft-warning threshold for the deferred actions buffer.
 * If exceeded, sync may be stuck or taking too long.
 */
const DEFERRED_ACTIONS_SOFT_WARNING_THRESHOLD = 10;

/**
 * Reload-warning threshold: a devError advises the user to reload, but
 * NOTHING is dropped. Every buffered action's state change was already
 * accepted into NgRx; dropping it would mean no operation ever represents
 * it — a permanent, unsyncable local divergence.
 * Exported for tests.
 */
export const DEFERRED_ACTIONS_RELOAD_WARNING_THRESHOLD = 100;

/**
 * Highest threshold already warned about in the current stuck window; each
 * warning fires once per crossing instead of on every buffered action (in dev
 * builds devError opens a blocking dialog, so per-action firing would freeze
 * the session exactly when sync is stuck). Reset when the buffer drains.
 */
let highestWarnedThreshold = 0;

/**
 * Raised with the reload warning. devError only logs in production, so
 * OperationLogEffects consumes this after the reducer pass and tells the user
 * that their changes are piling up unsaved (#8297).
 */
let isDeferredBufferStuckNoticePending = false;

/** Returns whether a stuck-buffer notice is pending, and clears it. */
export const consumeDeferredBufferStuckNotice = (): boolean => {
  const isPending = isDeferredBufferStuckNoticePending;
  isDeferredBufferStuckNoticePending = false;
  return isPending;
};

/**
 * Buffers an action for processing after sync completes.
 * Called by the meta-reducer when a persistent action arrives during sync.
 *
 * Never drops an accepted persistent action: its reducer mutation already
 * exists in NgRx, so removal here would create permanent unsyncable state.
 */
export const bufferDeferredAction = (action: PersistentAction): void => {
  // Warn BEFORE buffering: devError throws in dev builds when the developer
  // confirms, and reducerFailureGuardMetaReducer then rejects the action and
  // keeps the pre-dispatch state (#10195). Buffered first, it would still be
  // turned into an op for a change NgRx never committed.
  const nextLength = deferredActions.length + 1;
  if (
    nextLength >= DEFERRED_ACTIONS_RELOAD_WARNING_THRESHOLD &&
    highestWarnedThreshold < DEFERRED_ACTIONS_RELOAD_WARNING_THRESHOLD
  ) {
    highestWarnedThreshold = DEFERRED_ACTIONS_RELOAD_WARNING_THRESHOLD;
    isDeferredBufferStuckNoticePending = true;
    devError(
      `[operationCaptureMetaReducer] Deferred actions buffer has ${nextLength} items. ` +
        `Sync may be stuck - consider reloading the app. Nothing is dropped; actions remain buffered.`,
    );
  } else if (
    nextLength > DEFERRED_ACTIONS_SOFT_WARNING_THRESHOLD &&
    highestWarnedThreshold < DEFERRED_ACTIONS_SOFT_WARNING_THRESHOLD
  ) {
    highestWarnedThreshold = DEFERRED_ACTIONS_SOFT_WARNING_THRESHOLD;
    devError(
      `[operationCaptureMetaReducer] Deferred actions buffer has ${nextLength} items - sync may be stuck or taking too long`,
    );
  }

  deferredActions.push(action);
  deferredActionSet.add(action);
};

/**
 * Returns a stable snapshot of the deferred actions buffer. Entries remain queued
 * until their operation is durably written and explicitly acknowledged.
 */
export const getDeferredActions = (): PersistentAction[] => {
  return [...deferredActions];
};

export const acknowledgeDeferredAction = (action: PersistentAction): void => {
  const index = deferredActions.indexOf(action);
  if (index === -1) {
    return;
  }
  deferredActions.splice(index, 1);
  deferredActionSet.delete(action);
  if (deferredActions.length === 0) {
    highestWarnedThreshold = 0;
    isDeferredBufferStuckNoticePending = false;
  }
};

/**
 * Clears the deferred actions buffer without processing.
 * Used for cleanup during testing or error recovery.
 *
 * WeakSet has no clear(), so delete the known buffered references individually.
 */
export const clearDeferredActions = (): void => {
  for (const action of deferredActions) {
    deferredActionSet.delete(action);
  }
  deferredActions = [];
  highestWarnedThreshold = 0;
  isDeferredBufferStuckNoticePending = false;
};

/**
 * Meta-reducer that enqueues actions for operation logging.
 *
 * PERFORMANCE OPTIMIZATION: This meta-reducer no longer performs state diffing.
 * It simply enqueues the action for the effect to process.
 *
 * Flow:
 * 1. Call inner reducer to get after-state
 * 2. Enqueue action for effect processing (no expensive diffing)
 *
 * The effect dequeues and creates operations from action payloads.
 *
 * Note: This meta-reducer can be registered at any position in the metaReducers
 * array since it no longer needs before/after state comparison.
 */
export const operationCaptureMetaReducer = <S, A extends Action = Action>(
  reducer: ActionReducer<S, A>,
): ActionReducer<S, A> => {
  return (state: S | undefined, action: A): S => {
    const isLocalWrite =
      isPersistentAction(action) && !(action as PersistentAction).meta.isRemote;
    if (isLocalWrite && operationCaptureService?.allowLocalWrite?.() === false) {
      // The stopped Android WebView is handing its database to a new page.
      markReducerRejectedAction(action);
      return state as S;
    }

    // Call inner reducer first
    const afterState = reducer(state, action);

    // Only process persistent, non-remote actions
    if (isLocalWrite) {
      // Buffer actions during sync replay - they'll be processed after sync completes
      // with fresh vector clocks that include the newly-applied remote operations.
      // This prevents superseded operations that would immediately conflict.
      if (isApplyingRemoteOps) {
        OpLog.verbose(
          'operationCaptureMetaReducer: Buffering action for post-sync processing',
          { actionType: action.type },
        );
        bufferDeferredAction(action as PersistentAction);
        return afterState;
      }

      // Warn if service not initialized - this means we'll lose the operation
      if (!operationCaptureService) {
        OpLog.warn(
          'operationCaptureMetaReducer: Service not initialized - operation will not be captured!',
          { actionType: action.type },
        );
      } else {
        try {
          const persistentAction = action as PersistentAction;

          // Record the action as pending; the persist effect decrements the
          // counter after writing it. No state diffing needed.
          operationCaptureService.incrementPending(persistentAction);

          // Reset failure counter on success
          consecutiveCaptureFailures = 0;

          OpLog.verbose(
            'operationCaptureMetaReducer: Captured action for operation persistence',
            {
              actionType: persistentAction.type,
            },
          );
        } catch (e) {
          consecutiveCaptureFailures++;

          // Log with increasing severity based on failure count
          if (consecutiveCaptureFailures >= MAX_CONSECUTIVE_FAILURES_BEFORE_WARNING) {
            OpLog.err(
              `operationCaptureMetaReducer: CRITICAL - ${consecutiveCaptureFailures} consecutive capture failures! ` +
                'Sync data may be inconsistent. Consider triggering a full sync.',
              { actionType: action.type, error: e },
            );
          } else {
            OpLog.err('operationCaptureMetaReducer: Failed to capture operation', {
              actionType: action.type,
              error: e,
              failureCount: consecutiveCaptureFailures,
            });
          }
          // Don't block the reducer - state change already happened.
          // Note: If capture fails, local state diverges from other clients until a
          // SYNC_IMPORT (full state sync) is triggered. This is a known limitation.
        }
      }
    }

    return afterState;
  };
};
