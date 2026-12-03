import { DestroyRef, inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { filter, take, timeout } from 'rxjs/operators';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- Electron lifecycle boundary flushes the existing task-time accumulator
import { TaskService } from '../../features/tasks/task.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- Electron lifecycle boundary flushes the existing counter accumulator
import { SimpleCounterService } from '../../features/simple-counter/simple-counter.service';
import { DataInitStateService } from '../data-init/data-init-state.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { OperationCaptureService } from '../../op-log/capture/operation-capture.service';
import { getPhantomChangeRisk } from '../../op-log/capture/phantom-change-guard.util';
import { getIsApplyingRemoteOps } from '../../op-log/capture/operation-capture.meta-reducer';
import { DesktopUpdateBridgeService } from './desktop-update-bridge.service';

/** No new synced actions/model: finish the existing close flow, then cut over. */
@Injectable({ providedIn: 'root' })
export class DesktopUpdateShutdownService {
  private readonly _tasks = inject(TaskService);
  private readonly _bridge = inject(DesktopUpdateBridgeService);
  private readonly _counters = inject(SimpleCounterService);
  private readonly _dataInit = inject(DataInitStateService);
  private readonly _flush = inject(OperationWriteFlushService);
  private readonly _capture = inject(OperationCaptureService);
  private readonly _destroyRef = inject(DestroyRef);
  private _initialized = false;
  private _activeToken: string | undefined;

  init(): void {
    if (this._initialized || !this._bridge.isAvailable()) return;
    this._initialized = true;
    const unsubscribe = this._bridge.onDesktopUpdatePrepare((token) => {
      void this._prepare(token);
    });
    this._destroyRef.onDestroy(unsubscribe);
  }

  cancelPreparation(): void {
    this._activeToken = undefined;
  }

  private async _prepare(token: string): Promise<void> {
    if (this._activeToken === token || this._destroyRef.destroyed) return;
    this._activeToken = token;
    try {
      await firstValueFrom(
        this._dataInit.isAllDataLoadedInitially$.pipe(
          filter(Boolean),
          take(1),
          timeout(15000),
        ),
      );
      if (this._activeToken !== token || this._destroyRef.destroyed) return;
      this._tasks.pauseCurrent();
      this._tasks.flushAccumulatedTimeSpent();
      // Stopwatches may keep ticking while persistence drains. Flush them again
      // at the synchronous cutoff; if that captures an action, release the lock
      // and drain again. Never await a write while holding the non-reentrant lock.
      for (let attempt = 0; attempt < 10; attempt++) {
        if (this._activeToken !== token) return;
        this._counters.flushAccumulatedTime();
        await this._flush.flushThenRunExclusive(async () => {
          if (this._activeToken !== token || this._destroyRef.destroyed)
            throw new Error('UPDATE_ATTEMPT_CANCELED');
          // Editing remains available during the preceding drain. A task can
          // have been restarted since the initial pause: capture its new time
          // and stop it again at the actual synchronous writer cutoff.
          this._tasks.pauseCurrent();
          this._tasks.flushAccumulatedTimeSpent();
          this._counters.flushAccumulatedTime();
          if (this._capture.getPendingCount() > 0) return false;
          if (getPhantomChangeRisk(this._capture) || getIsApplyingRemoteOps())
            throw new Error('UPDATE_LOCAL_STATE_NOT_DURABLE');
          // No await between the guard and this call. Synchronous IPC blocks
          // ALL document entry points until main irreversibly destroys it. On
          // success this call never returns; only a rejected/stale token returns.
          this._bridge.commitDesktopUpdateShutdown(token);
          throw new Error('UPDATE_COMMIT_REJECTED');
        });
      }
      throw new Error('UPDATE_LOCAL_STATE_BUSY');
    } catch {
      // No raw storage errors/user content over IPC. Failed/canceled preparation
      // never invokes an installer, and the existing document stays available.
      if (this._activeToken === token) this._bridge.failDesktopUpdatePreparation(token);
    } finally {
      if (this._activeToken === token) this._activeToken = undefined;
    }
  }
}
