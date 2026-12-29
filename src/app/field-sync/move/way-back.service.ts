import { inject, Injectable, Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { OpLog } from '../../core/log';
import { promiseTimeout } from '../../util/promise-timeout';
import { SnackService } from '../../core/snack/snack.service';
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
import { updateGlobalConfigSection } from '../../features/config/store/global-config.actions';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import { WrappedProviderService } from '../../op-log/sync-providers/wrapped-provider.service';
import { OperationSyncCapable } from '../../op-log/sync-providers/provider.interface';
import { OperationLogSyncService } from '../../op-log/sync/operation-log-sync.service';
import { DateService } from '../../core/date/date.service';
import { Clock, LocalStore, syncSteps } from '../core/kernel';
import { project } from '../core/project';
import { FieldSyncEngineService } from '../field-sync-engine.service';
import { FieldSyncOpLogSyncService } from '../field-sync-op-log-sync.service';
import { FieldDb, FieldMeta } from '../field-sync.db';
import { FieldSyncProvider } from '../field-sync-transport';
import { MoveStateService } from './move-state.service';
import {
  FolderWentBackError,
  MOVE_ROW,
  MovingFiles,
  movingFilesOf,
} from './moving-files.service';
import { rowsOfState } from './rows-of-state';
import { noteEngine, startWith, whichEngine } from './which-engine';

/** Field sync, on a device whose account may go back to today's sync. */
@Injectable({ providedIn: 'root' })
export class MovedSyncService extends FieldSyncOpLogSyncService {
  private readonly _server = inject(MoveStateService);
  private readonly _fieldEngine = inject(FieldSyncEngineService);
  /** Set by a person whose account is a folder. The next sync goes back. */
  wantsBack = false;

  override async downloadRemoteOps(
    provider: OperationSyncCapable,
    options?: { forceFromSeq0?: boolean },
  ): Promise<DownloadOutcome> {
    const row = this._fieldEngine.noteAboutAccount(MOVE_ROW);
    // Where a device syncs decides which engine it runs.
    const isElsewhere =
      (!!movingFilesOf(provider) && !row) ||
      !!(await (provider as FieldSyncProvider).isOtherAccount?.());
    if (isElsewhere && !(await this._server.hasMoved(provider))) {
      await this._fieldEngine.prepareWayBack();
      await startWith('back');
    }
    if (this.wantsBack || /^(back|wasBrought)$/.test(await this._server.ask(provider)))
      await this._leave(provider);
    const news = await this._server.lookAtOldFiles(provider, row);
    if (news) this._fieldEngine.noteAboutAccount(MOVE_ROW, news);
    try {
      return await super.downloadRemoteOps(provider, options);
    } catch (e) {
      if (e instanceof FolderWentBackError) await this._leave(provider);
      throw e;
    }
  }

  private async _leave(provider: OperationSyncCapable): Promise<void> {
    const ask = await this._server.questionsTo(
      provider,
      new LocalStore(new Clock('', () => 0)),
    );
    await this._fieldEngine.prepareWayBack(ask, this.wantsBack);
    await startWith('back');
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
    if (whichEngine() !== 'back') return;
    const db = new FieldDb();
    const { meta, saved } = await db.start();
    try {
      if (!meta?.wayBack || !saved) throw new Error('Nothing to go back with');
      const { archiveYoung, archiveOld } = await this._archives();
      const mine = { ...saved.state, archiveYoung, archiveOld } as AppStateSnapshot;
      await this._goBack(mine, meta.wayBack);
      await db.clear();
      noteEngine('today');
    } catch (e) {
      OpLog.err('FieldSync: Could not go back yet', { name: (e as Error)?.name });
      this._injector.get(MoveStateService).tryAgainLater();
      // Or the data would say again that this device is on its way back.
      // What the try has written to the old log is nothing that this person did.
      const replayedUpTo = await this._injector
        .get(OperationLogStoreService)
        .getLastSeq();
      if (meta) await db.write([], { ...meta, wayBack: undefined, replayedUpTo });
      await startWith('fields');
    }
  }

  private async _goBack(
    mine: AppStateSnapshot,
    { unsent, isFirst, isAlone }: NonNullable<FieldMeta['wayBack']>,
  ): Promise<void> {
    const log = this._injector.get(OperationLogStoreService);
    // What had not been sent before the move was done again after it.
    const forget = async (): Promise<void> =>
      log.markRejected((await log.getUnsynced()).map(({ op }) => op.id));
    if (isAlone) {
      // Today's sync asks which side to keep, if there is something at the new place.
      await forget();
      return this._import(mine);
    }
    // The app does not know yet which one is active: that comes with the data.
    const { syncProvider } = (mine.globalConfig as GlobalConfigState).sync;
    const provider = (await this._injector
      .get(WrappedProviderService)
      .getOperationSyncCapable(
        (await this._injector
          .get(SyncProviderManager)
          .getProviderById(syncProvider as SyncProviderId)) ?? null,
      ))!;
    const files = movingFilesOf(provider);
    const account = files
      ? isFirst
        ? 'back'
        : 'wasBrought'
      : await this._injector.get(MoveStateService).askServer(provider);
    if (account === 'back') {
      await this._bring(mine, provider);
      return files && this._tellOthers(files);
    }
    if (account !== 'wasBrought') throw new Error('The account does not go back');
    await forget();
    await this._injector.get(OperationLogSyncService).forceDownloadRemoteState(provider);
    // It offers to undo that, and would bring back what was here before the move.
    await log.clearRawRebuildRecovery();
    // It is drawn a moment later.
    await promiseTimeout(300);
    this._injector.get(SnackService).close();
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
    await this._import(state);
    await this._injector.get(OperationLogSyncService).forceUploadLocalState(provider);
  }

  private async _import(state: AppStateSnapshot): Promise<void> {
    await this._injector
      .get(BackupService)
      .importCompleteBackup(state as unknown as AppDataComplete, true, true, true);
    // A backup leaves alone where this device syncs. Here that is as old as the move.
    const { sync } = state.globalConfig as GlobalConfigState;
    this._injector.get(Store).dispatch(
      updateGlobalConfigSection({
        sectionKey: 'sync',
        sectionCfg: sync,
        isSkipSnack: true,
      }),
    );
  }

  /** In a folder, a row says that everybody goes back. */
  private async _tellOthers(files: MovingFiles): Promise<void> {
    const store = new LocalStore(new Clock('way-back', () => Date.now()));
    const pages = files.openNew(() => store.rows);
    for (const isPullOnly of [true, false]) {
      if (!isPullOnly) store.write(MOVE_ROW, { back: true });
      const steps = syncSteps(store, { isPullOnly });
      for (let step = steps.next(); !step.done; )
        step = steps.next(await pages.ask(step.value));
    }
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
