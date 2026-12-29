import { inject, Injectable, Injector } from '@angular/core';
import { OpLog } from '../../core/log';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { BackupService } from '../../op-log/backup/backup.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { DownloadOutcome } from '../../op-log/core/types/sync-results.types';
import { AppDataComplete } from '../../op-log/model/model-config';
import { OperationLogHydratorService } from '../../op-log/persistence/operation-log-hydrator.service';
import { OperationLogStoreService } from '../../op-log/persistence/operation-log-store.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import type { GlobalConfigState } from '../../features/config/global-config.model';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import { OperationSyncCapable } from '../../op-log/sync-providers/provider.interface';
import { OperationLogSyncService } from '../../op-log/sync/operation-log-sync.service';
import { DateService } from '../../core/date/date.service';
import { Clock, Row } from '../core/kernel';
import { project } from '../core/project';
import { FieldSyncEngineService } from '../field-sync-engine.service';
import { FieldSyncOpLogSyncService } from '../field-sync-op-log-sync.service';
import { FieldDb } from '../field-sync.db';
import { MoveStateService } from './move-state.service';
import { rowsOfState } from './rows-of-state';
import { startWith } from './which-engine';

/** Field sync, on a device whose account may go back to today's sync. */
@Injectable({ providedIn: 'root' })
export class MovedSyncService extends FieldSyncOpLogSyncService {
  private readonly _server = inject(MoveStateService);
  private readonly _fieldEngine = inject(FieldSyncEngineService);

  override async downloadRemoteOps(
    provider: OperationSyncCapable,
    options?: { forceFromSeq0?: boolean },
  ): Promise<DownloadOutcome> {
    if (/^(back|wasBrought)$/.test(await this._server.ask(provider))) {
      await this._fieldEngine.prepareWayBack(await this._server.questionsTo(provider));
      await startWith(false);
    }
    return super.downloadRemoteOps(provider, options);
  }
}

/**
 * Today's engine, right after a device went back to it. Its own database is as old as the
 * move, so before anything is shown, it gets what the account has now: the first device
 * restores what it had like a backup, and the others take that. If it can't, for example
 * without a network, the device stays with field sync and tries again later.
 */
@Injectable({ providedIn: 'root' })
export class WayBackHydratorService extends OperationLogHydratorService {
  private readonly _injector = inject(Injector);

  override async hydrateStore(): Promise<void> {
    await super.hydrateStore();
    const db = new FieldDb();
    const { meta, saved } = await db.start();
    if (!meta?.wayBack || !saved) return;
    try {
      const { archiveYoung, archiveOld } = await this._archives();
      const mine = { ...saved.state, archiveYoung, archiveOld } as AppStateSnapshot;
      await this._goBack(mine, meta.wayBack.unsent);
      await db.clear();
    } catch (e) {
      OpLog.err('FieldSync: Could not go back yet', { name: (e as Error)?.name });
      this._injector.get(MoveStateService).tryAgainLater();
      await startWith(true);
    }
  }

  private async _goBack(
    mine: AppStateSnapshot,
    unsent: [id: string, row: Row][],
  ): Promise<void> {
    // The app does not know yet which one is active: that comes with the data.
    const provider = (await this._injector
      .get(SyncProviderManager)
      .getProviderById(
        (mine.globalConfig as GlobalConfigState).sync.syncProvider as SyncProviderId,
      )) as unknown as OperationSyncCapable;
    const account = await this._injector.get(MoveStateService).ask(provider);
    if (account === 'back') return this._bring(mine, provider);
    if (account !== 'wasBrought') throw new Error('The account does not go back');
    // What had not been sent before the move was done again after it.
    const log = this._injector.get(OperationLogStoreService);
    await log.markRejected((await log.getUnsynced()).map(({ op }) => op.id));
    await this._injector.get(OperationLogSyncService).forceDownloadRemoteState(provider);
    if (!unsent.length) return;
    const now = await this._injector.get(StateSnapshotService).getStateSnapshotAsync();
    const store = rowsOfState(now, new Clock('way-back', () => Date.now()));
    for (const [id, row] of unsent) store.add(id, row);
    const date = this._injector.get(DateService);
    const all = project(store.rows, now, date.todayStr(), date.getStartOfNextDayDiffMs());
    await this._bring(all, provider);
  }

  /** Like a restored backup, for this device and for the account. */
  private async _bring(
    state: AppStateSnapshot,
    provider: OperationSyncCapable,
  ): Promise<void> {
    await this._injector
      .get(BackupService)
      .importCompleteBackup(state as unknown as AppDataComplete, true, true, true);
    await this._injector.get(OperationLogSyncService).forceUploadLocalState(provider);
  }

  private async _archives(): Promise<
    Pick<AppStateSnapshot, 'archiveYoung' | 'archiveOld'>
  > {
    const db = this._injector.get(ArchiveDbAdapter);
    const [archiveYoung, archiveOld] = await Promise.all([
      db.loadArchiveYoung(),
      db.loadArchiveOld(),
    ]);
    return { archiveYoung, archiveOld } as Pick<
      AppStateSnapshot,
      'archiveYoung' | 'archiveOld'
    >;
  }
}
