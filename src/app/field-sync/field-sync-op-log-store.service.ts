import { inject, Injectable, Injector } from '@angular/core';
import {
  FULL_STATE_OP_TYPES,
  OperationLogEntry,
  OpType,
} from '../op-log/core/operation.types';
import { OperationLogCompactionService } from '../op-log/persistence/operation-log-compaction.service';
import { OperationLogStoreService } from '../op-log/persistence/operation-log-store.service';
import { SuperSyncStatusService } from '../op-log/sync/super-sync-status.service';
import { lazyInject } from '../util/lazy-inject';
import { FieldSyncEngineService } from './field-sync-engine.service';

/**
 * The trial build keeps no operation log. Where the app waits until an operation is
 * written, it waits until the rows are.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncOpLogStoreService extends OperationLogStoreService {
  private readonly _engine = lazyInject(inject(Injector), FieldSyncEngineService);

  override async appendWithVectorClockOverwrite(): Promise<number> {
    await this._engine().flush();
    return 0;
  }

  /** Where the log of the old sync ends. */
  lastOfOldLog(): Promise<number> {
    return super.getLastSeq();
  }

  /** What was done on this device with the old sync, and is not in the rows. */
  async notMoved(upTo: number, isReplayingSent = false): Promise<OperationLogEntry[]> {
    return (await this.getOpsAfterSeq(upTo)).filter(
      ({ op, source, syncedAt, rejectedAt }) =>
        source === 'local' &&
        !rejectedAt &&
        (isReplayingSent || !syncedAt) &&
        // A person can restore a backup. Other full copies are something of the old sync.
        (!FULL_STATE_OP_TYPES.has(op.opType) || op.opType === OpType.BackupImport),
    );
  }

  /** The app only counts them, to know whether something is still waiting to be sent. */
  override async getUnsynced(): Promise<OperationLogEntry[]> {
    return Array.from(
      { length: this._engine().unsentCount },
      (_, seq) =>
        ({
          seq,
          op: { id: `row-${seq}`, opType: OpType.Update, entityType: 'ALL' },
          source: 'local',
        }) as unknown as OperationLogEntry,
    );
  }
}

/**
 * The app notes "something is waiting" once a change is written. By then the sync may have
 * sent it already, and the check mark would be gone until the next one.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncStatusService extends SuperSyncStatusService {
  private readonly _engine = lazyInject(inject(Injector), FieldSyncEngineService);

  override updatePendingOpsStatus(hasPending: boolean): void {
    super.updatePendingOpsStatus(hasPending && this._engine().hasUnsent);
  }
}

/** Without a log there is nothing to compact. */
@Injectable({ providedIn: 'root' })
export class FieldSyncCompactionService extends OperationLogCompactionService {
  override async compact(): Promise<boolean> {
    return true;
  }
  override async compactIfBloated(): Promise<void> {}
  override async emergencyCompact(): Promise<boolean> {
    return false;
  }
}
