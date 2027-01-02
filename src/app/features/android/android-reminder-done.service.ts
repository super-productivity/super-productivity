import { inject, Injectable } from '@angular/core';
import { filter, firstValueFrom, take, timeout } from 'rxjs';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { DroidLog } from '../../core/log';
import { BackgroundExitSyncService } from '../../imex/sync/background-exit-sync.service';
import { SyncBusyService } from '../../imex/sync/sync-busy.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { OperationCaptureService } from '../../op-log/capture/operation-capture.service';
import { getPhantomChangeRisk } from '../../op-log/capture/phantom-change-guard.util';
import { OperationLogStoreService } from '../../op-log/persistence/operation-log-store.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { TaskArchiveService } from '../archive/task-archive.service';
import type { AndroidInterface } from './android-interface';

type ReminderDoneQueue = Pick<
  AndroidInterface,
  'peekReminderDoneQueue' | 'acknowledgeReminderDone'
>;

type ReminderDoneStoreProbe = Pick<AndroidInterface, 'reminderDoneStorageReady'>;

// Android keeps the service active for up to five minutes. The normal
// pause-sync budget is too short for a slow Dropbox request.
export const REMINDER_DRAIN_BUDGET_MS = 240_000;

interface ReminderDoneEntry {
  id: string;
  taskId: string;
}

export type ReminderDoneResult = 'completed' | 'already-done' | 'missing';

@Injectable({ providedIn: 'root' })
export class AndroidReminderDoneService {
  private readonly _archive = inject(TaskArchiveService);
  private readonly _sync = inject(SyncWrapperService);
  private readonly _busy = inject(SyncBusyService);
  private readonly _flush = inject(OperationWriteFlushService);
  private readonly _capture = inject(OperationCaptureService);
  private readonly _data = inject(DataInitStateService);
  private readonly _opLog = inject(OperationLogStoreService);
  private readonly _backgroundSync = inject(BackgroundExitSyncService);

  async checkStorage(bridge: ReminderDoneStoreProbe, request: string): Promise<void> {
    if (!bridge.reminderDoneStorageReady) return;
    try {
      // A read confirms that the WebView can use IndexedDB after Android
      // wakes it. Run this before it has to wait for any sync in flight.
      await this._opLog.hasOp(request);
      bridge.reminderDoneStorageReady(request);
    } catch {
      DroidLog.warn('Could not read task storage for a reminder action');
    }
  }

  async drain(
    queue: ReminderDoneQueue,
    completeTask: (taskId: string, operationId: string) => Promise<ReminderDoneResult>,
    synced: boolean,
    deadline?: number,
  ): Promise<void> {
    try {
      await firstValueFrom(this._data.isAllDataLoadedInitially$);
      const raw = queue.peekReminderDoneQueue?.();
      const entries: ReminderDoneEntry[] = raw ? JSON.parse(raw) : [];
      if (entries.length === 0) {
        return;
      }

      const config = await firstValueFrom(this._sync.syncCfg$);
      const timeLeft = (): number | undefined =>
        deadline === undefined ? undefined : Math.max(1, deadline - performance.now());
      await firstValueFrom(
        this._busy.isBusy$.pipe(
          filter((busy) => !busy),
          take(1),
          timeout(timeLeft() ?? 10_000),
        ),
      );
      let hasCompletion = false;
      let needsDownload = false;
      for (const entry of entries) {
        if (await this._opLog.hasOp(entry.id)) {
          // A previous drain committed the tap. A later reopen must survive.
          hasCompletion = true;
        } else {
          const result = await completeTask(entry.taskId, entry.id);
          // An archived task has already left the live store. Keeping the tap
          // would complete it again if a later restore reopens the same ID.
          if (
            result === 'missing' &&
            config.isEnabled &&
            !(await this._archive.hasTask(entry.taskId))
          ) {
            // Even a completed sync may predate this particular tap.
            needsDownload ||= !synced;
            continue;
          }
          await this._flush.flushPendingWrites();
          if (
            getPhantomChangeRisk(this._capture) ||
            (result === 'completed' && !(await this._opLog.hasOp(entry.id)))
          ) {
            throw new Error('Task completion is not durable yet');
          }
          hasCompletion ||= result === 'completed';
        }
        if (!queue.acknowledgeReminderDone?.(entry.id)) {
          DroidLog.warn('Could not acknowledge the reminder action');
        }
      }
      if (hasCompletion || needsDownload) {
        // Save known tasks before waiting for the provider. The next successful
        // sync gives the queue another chance to find missing tasks.
        const completedSync = await this._backgroundSync.flushAndPush({
          budgetMs: timeLeft(),
          checkRemote: needsDownload,
        });
        if (needsDownload && completedSync) {
          // Retry while this request still owns the WebView. A successful
          // sync event queued behind this drain would arrive after shutdown.
          await this.drain(queue, completeTask, true, deadline);
        }
      }
    } catch {
      DroidLog.warn('Reminder actions remain queued for the next drain');
    }
  }
}
