import { inject, Injectable, Injector } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { PersistentAction } from '../core/persistent-action.interface';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { compressArchive } from '../../features/archive/store/archive.actions';
import { TaskArchiveService } from '../../features/archive/task-archive.service';
import { OpLog } from '../../core/log';
import { lazyInject } from '../../util/lazy-inject';
import { deleteTag, deleteTags } from '../../features/tag/store/tag.actions';
import { TimeTrackingService } from '../../features/time-tracking/time-tracking.service';
import { ArchiveCompressionService } from '../../features/archive/archive-compression.service';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { LockService } from '../sync/lock.service';

/**
 * Action types that affect archive storage and require special handling.
 *
 * INVARIANT: every archive side effect for these actions must be idempotent
 * even when it already fully succeeded once. Crash recovery marks interrupted
 * remote ops `archive_pending` (OperationLogRecoveryService) and the hydrator
 * retry re-runs their archive work with `skipReducerDispatch` — the crash
 * window is between archive completion and `markApplied()`, so a re-run can hit
 * an archive that is already up to date. Use id-keyed writes / overwrites, never
 * additive merges (e.g. `archiveTT[...] = value`, not `+=`); an additive path
 * here would silently double-count time-tracking / counter deltas on this path.
 */
const ARCHIVE_AFFECTING_ACTION_TYPES: string[] = [
  TaskSharedActions.restoreTask.type,
  compressArchive.type,
  TaskSharedActions.deleteProject.type,
  deleteTag.type,
  deleteTags.type,
  TaskSharedActions.deleteTaskRepeatCfg.type,
  TaskSharedActions.deleteIssueProvider.type,
  TaskSharedActions.deleteIssueProviders.type,
];

/**
 * Helper function to check if an action affects archive storage.
 * Used by ArchiveOperationHandlerEffects to filter actions.
 */
export const isArchiveAffectingAction = (action: Action): action is PersistentAction => {
  return ARCHIVE_AFFECTING_ACTION_TYPES.includes(action.type);
};

/**
 * Centralized handler for all archive-specific side effects.
 *
 * This is the SINGLE SOURCE OF TRUTH for archive storage operations. All code paths
 * that need to update archive storage (IndexedDB) should go through this handler.
 *
 * ## Entry Points
 *
 * 1. **Local operations**: Called by ArchiveOperationHandlerEffects after action dispatch,
 *    through the local queue (enqueueLocalOperation)
 * 2. **Remote operations**: Called by OperationApplierService after applying remote operations
 *
 * ## Why This Architecture
 *
 * Archive data is stored in IndexedDB, not in NgRx state. Previously,
 * archive operations were duplicated across multiple effect files. This handler
 * consolidates all archive logic to:
 *
 * 1. Eliminate duplicate code between local effects and remote operation handling
 * 2. Make it easy to add new archive-affecting operations (update one switch statement)
 * 3. Ensure consistent behavior between local and remote operations
 * 4. Provide a clear audit point for all archive writes
 *
 * ## Operations Handled
 *
 * - **moveToArchive**: Writes archived tasks to archiveYoung storage (minus deleted tags)
 * - **restoreTask**: Removes task from archive storage
 * - **flushYoungToOld**: Moves old tasks from archiveYoung to archiveOld
 * - **deleteProject**: Removes all tasks for the deleted project from archive
 * - **deleteTag/deleteTags**: Removes tag references from archive tasks, deletes orphaned tasks
 * - **deleteTaskRepeatCfg**: Removes repeatCfgId from archive tasks
 * - **deleteIssueProvider/deleteIssueProviders**: Unlinks issue data from archive tasks
 *
 * ## Important Notes
 *
 * - Task/archive model writes, full-state archive replacement, flush, and
 *   compression serialize behind the TASK_ARCHIVE mutex (separate from the
 *   OPERATION_LOG lock sync holds)
 * - TimeTrackingService's project/tag cleanup paths are not yet covered by that
 *   mutex (tracked in #8941)
 * - All operations are idempotent - safe to run multiple times
 * - Use `isArchiveAffectingAction()` helper to check if an action needs archive handling
 */
@Injectable({
  providedIn: 'root',
})
export class ArchiveOperationHandler {
  // ═══════════════════════════════════════════════════════════════════════════
  // DEPENDENCY INJECTION NOTES
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // Some services use lazyInject() to break circular dependency chains:
  //   DataInitService -> OperationLogHydratorService -> OperationApplierService
  //   -> ArchiveOperationHandler -> ArchiveService/TaskArchiveService
  //
  // ArchiveDbAdapter is used for direct IndexedDB access for archive operations
  // (_handleFlushYoungToOld, _handleLoadAllData) to avoid potential circular deps.
  //
  // Other services still use lazyInject because they have their own complex
  // dependency chains that would require deeper refactoring.
  // ═══════════════════════════════════════════════════════════════════════════
  private _injector = inject(Injector);
  private _archiveDbAdapter = inject(ArchiveDbAdapter);
  private _lockService = inject(LockService);
  private _getStore = lazyInject<Store>(this._injector, Store);
  private _getTaskArchiveService = lazyInject(this._injector, TaskArchiveService);
  private _getTimeTrackingService = lazyInject(this._injector, TimeTrackingService);
  private _getArchiveCompressionService = lazyInject(
    this._injector,
    ArchiveCompressionService,
  );

  // Tail of the local operation queue. Never rejects, so one failed operation
  // does not block the ones after it.
  private _localQueue: Promise<void> = Promise.resolve();

  /**
   * Queue a local action's archive side effects behind every local action
   * queued before it. ArchiveOperationHandlerEffects calls this synchronously
   * on dispatch, so a caller that dispatches and then awaits
   * whenLocalOperationsSettled() knows the archive reflects its action (#9952).
   *
   * @returns Promise that settles with this action's own outcome
   */
  enqueueLocalOperation(action: PersistentAction): Promise<void> {
    const run = this._localQueue.then(() => this.handleOperation(action));
    this._localQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Resolves once every local operation queued so far has finished,
   * whether it succeeded or failed.
   */
  whenLocalOperationsSettled(): Promise<void> {
    return this._localQueue;
  }

  /**
   * Process an action and handle any archive-related side effects.
   *
   * This method handles both local and remote operations. Remote operations
   * run while sync holds the OPERATION_LOG lock. Archive mutations performed by
   * the task archive, direct adapter, and compression paths additionally
   * serialize behind the separate TASK_ARCHIVE mutex (the legacy
   * isIgnoreDBLock option no longer bypasses it). Time-tracking cleanup remains
   * a documented exception (#8941).
   *
   * @param action The action that was dispatched
   * @returns Promise that resolves when archive operations are complete
   */
  async handleOperation(action: PersistentAction): Promise<void> {
    switch (action.type) {
      case TaskSharedActions.restoreTask.type:
        await this._handleRestoreTask(action);
        break;

      case compressArchive.type:
        await this._handleCompressArchive(action);
        break;

      case TaskSharedActions.deleteProject.type:
        await this._handleDeleteProject(action);
        break;

      case deleteTag.type:
      case deleteTags.type:
        await this._handleDeleteTags(action);
        break;

      case TaskSharedActions.deleteTaskRepeatCfg.type:
        await this._handleDeleteTaskRepeatCfg(action);
        break;

      case TaskSharedActions.deleteIssueProvider.type:
        await this._handleDeleteIssueProvider(action);
        break;

      case TaskSharedActions.deleteIssueProviders.type:
        await this._handleDeleteIssueProviders(action);
        break;
    }
  }

  /**
   * Removes a restored task from archive storage.
   *
   * @localBehavior Executes normally (acquires DB lock)
   * @remoteBehavior Executes under the TASK_ARCHIVE mutex
   */
  private async _handleRestoreTask(action: PersistentAction): Promise<void> {
    const task = (action as ReturnType<typeof TaskSharedActions.restoreTask>).task;
    const taskIds = [task.id, ...task.subTaskIds];
    await this._getTaskArchiveService().deleteTasks(taskIds);
  }

  /**
   * Compresses archive data by:
   * 1. Deleting subtask entities and merging their time data to parent tasks
   * 2. Clearing notes from tasks older than the threshold
   * 3. Clearing non-essential issue fields (keeps issueId and issueType)
   *
   * This operation is deterministic - given the same timestamp, it produces
   * the same result on all clients.
   *
   * Uses ArchiveDbAdapter which directly accesses IndexedDB.
   */
  private async _handleCompressArchive(action: PersistentAction): Promise<void> {
    const { oneYearAgoTimestamp } = action as ReturnType<typeof compressArchive>;

    await this._getArchiveCompressionService().compressArchive(oneYearAgoTimestamp);

    OpLog.log(`Archive compressed `);
  }

  /**
   * Removes all archived tasks for a deleted project.
   *
   * @localBehavior Executes (cleans up archive for deleted project)
   * @remoteBehavior Task archive cleanup uses the mutex; time-tracking cleanup is separate (#8941)
   */
  private async _handleDeleteProject(action: PersistentAction): Promise<void> {
    const projectId = (action as ReturnType<typeof TaskSharedActions.deleteProject>)
      .projectId;
    await this._getTaskArchiveService().removeAllArchiveTasksForProject(projectId);
    await this._getTimeTrackingService().cleanupDataEverywhereForProject(projectId);
  }

  /**
   * Removes tag references from archived tasks and deletes orphaned tasks.
   *
   * @localBehavior Executes (cleans up archive for deleted tags)
   * @remoteBehavior Task archive cleanup uses the mutex; time-tracking cleanup is separate (#8941)
   */
  private async _handleDeleteTags(action: PersistentAction): Promise<void> {
    const tagIdsToRemove =
      action.type === deleteTags.type
        ? (action as ReturnType<typeof deleteTags>).ids
        : [(action as ReturnType<typeof deleteTag>).id];

    await this._getTaskArchiveService().removeTagsFromAllTasks(tagIdsToRemove);

    for (const tagId of tagIdsToRemove) {
      await this._getTimeTrackingService().cleanupArchiveDataForTag(tagId);
    }
  }

  /**
   * Removes repeatCfgId from archived tasks.
   *
   * @localBehavior Executes (cleans up archive for deleted repeat config)
   * @remoteBehavior Executes under the TASK_ARCHIVE mutex
   */
  private async _handleDeleteTaskRepeatCfg(action: PersistentAction): Promise<void> {
    const repeatCfgId = (
      action as ReturnType<typeof TaskSharedActions.deleteTaskRepeatCfg>
    ).taskRepeatCfgId;
    await this._getTaskArchiveService().removeRepeatCfgFromArchiveTasks(repeatCfgId);
  }

  /**
   * Unlinks issue data from archived tasks for a deleted issue provider.
   *
   * @localBehavior Executes (cleans up archive for deleted provider)
   * @remoteBehavior Executes under the TASK_ARCHIVE mutex
   */
  private async _handleDeleteIssueProvider(action: PersistentAction): Promise<void> {
    const issueProviderId = (
      action as ReturnType<typeof TaskSharedActions.deleteIssueProvider>
    ).issueProviderId;
    await this._getTaskArchiveService().unlinkIssueProviderFromArchiveTasks(
      issueProviderId,
    );
  }

  /**
   * Unlinks issue data from archived tasks for multiple deleted issue providers.
   *
   * @localBehavior Executes (cleans up archive for deleted providers)
   * @remoteBehavior Executes under the TASK_ARCHIVE mutex
   */
  private async _handleDeleteIssueProviders(action: PersistentAction): Promise<void> {
    const ids = (action as ReturnType<typeof TaskSharedActions.deleteIssueProviders>).ids;
    for (const issueProviderId of ids) {
      await this._getTaskArchiveService().unlinkIssueProviderFromArchiveTasks(
        issueProviderId,
      );
    }
  }
}
