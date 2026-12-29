import { inject, Injectable, Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { first } from 'rxjs/operators';
import { ClientUpdateRequiredSPError } from '../../op-log/core/errors/sync-errors';
import { OpLog } from '../../core/log';
import { ClientIdService } from '../../core/util/client-id.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { lazyInject } from '../../util/lazy-inject';
import { BackupService } from '../../op-log/backup/backup.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import {
  DownloadOutcome,
  UploadOutcome,
} from '../../op-log/core/types/sync-results.types';
import { OpType } from '../../op-log/core/operation.types';
import { OperationLogStoreService } from '../../op-log/persistence/operation-log-store.service';
import { OperationSyncCapable } from '../../op-log/sync-providers/provider.interface';
import { OperationLogSyncService } from '../../op-log/sync/operation-log-sync.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { TaskTimeSyncService } from '../../features/tasks/task-time-sync.service';
import { flatten, INBOX } from '../core/flatten';
import { Clock, LocalStore, read, syncSteps } from '../core/kernel';
import { FieldRows } from '../field-sync-rows';
import { StoreState, todayOf } from '../field-sync-state';
import { LiveState } from '../field-sync.db';
import { MAX_ROWS } from '../field-sync-transport';
import { isTransientNetworkError } from '@sp/sync-providers/http';
import { MoveState, MoveStateService } from './move-state.service';
import { MOVE_ROW, movingFilesOf } from './moving-files.service';
import { addDifference, lostInRows, rowsOfState } from './rows-of-state';
import { isBusy, keepTracking, startWith } from './which-engine';
import { TASK_FEATURE_NAME } from '../../features/tasks/store/task.reducer';
import { TaskState } from '../../features/tasks/task.model';

interface Cut {
  state: AppStateSnapshot;
  /** The last change that is in the state. */
  logSeq: number;
  unsent: number;
  clock: Record<string, number>;
}
const sumOf = (clock: Record<string, number>): number =>
  Object.values(clock).reduce((sum, n) => sum + n, 1);

/**
 * Today's sync, on a device that will move to field sync. When the server says that the
 * account is ready, the first device that has all of it brings it over. The others take it,
 * and do again what they had not sent. This database stays as it is.
 */
@Injectable({ providedIn: 'root' })
export class MovingSyncService extends OperationLogSyncService {
  private readonly _ngrx = inject(Store);
  private readonly _log = inject(OperationLogStoreService);
  private readonly _writes = inject(OperationWriteFlushService);
  private readonly _snapshots = inject(StateSnapshotService);
  private readonly _times = inject(TaskTimeSyncService);
  private readonly _backups = inject(BackupService);
  private readonly _server = inject(MoveStateService);
  private readonly _device = inject(ClientIdService);
  private readonly _wrapper = lazyInject(inject(Injector), SyncWrapperService);
  private _account: MoveState = 'wait';
  private _oldFiles = '';

  override async downloadRemoteOps(
    provider: OperationSyncCapable,
    options?: Parameters<OperationLogSyncService['downloadRemoteOps']>[1],
  ): Promise<DownloadOutcome> {
    const files = movingFilesOf(provider);
    const ask = (): Promise<MoveState> =>
      this._server.ask(provider, () => void this._wrapper().sync(true));
    this._account = await ask();
    // This folder has moved, and this device waits for the tap: it leaves the old files alone.
    if (this._account === 'left') return { kind: 'cancelled' };
    // From here on, somebody else's change to the old files is one too late.
    if (files && this._account !== 'wait') this._oldFiles = await files.hashOfOld();
    // The old log to its end, also if the account has moved: what was done there and what
    // was done here meet as they always did. If they can't, the new sync puts them together.
    // Except below a restored backup: that replaces what was there, and needs no question.
    const isRestored =
      this._account === 'moved' &&
      (await this._log.getUnsynced()).some(({ op }) => op.opType === OpType.BackupImport);
    const download = isRestored
      ? Promise.resolve<DownloadOutcome>({ kind: 'no_new_ops' })
      : super.downloadRemoteOps(provider, options);
    const outcome = await download.catch(async (e: unknown): Promise<DownloadOutcome> => {
      if (isTransientNetworkError(e)) throw e;
      if (files && this._account !== 'moved') {
        // Another device may have moved the folder just now.
        this._server.forget();
        this._account = await ask();
      }
      if (this._account === 'left') return { kind: 'cancelled' };
      if (this._account !== 'moved') throw e;
      return { kind: 'no_new_ops' };
    });
    const isDone = !/cancelled|skipped|blocked/.test(outcome.kind);
    if (this._account === 'moved' && isDone && !isBusy()) await this._take(provider);
    return outcome;
  }

  override async uploadPendingOps(
    provider: OperationSyncCapable,
    options?: Parameters<OperationLogSyncService['uploadPendingOps']>[1],
  ): Promise<UploadOutcome> {
    try {
      const outcome = await super.uploadPendingOps(provider, options);
      if (this._account === 'ready' && outcome.kind === 'completed' && !isBusy())
        await this._bring(provider);
      return outcome;
    } catch (e) {
      // Another device was faster. The next sync finds out more.
      if (e instanceof ClientUpdateRequiredSPError) this._server.forget();
      throw e;
    }
  }

  /** This device's data and how far its log is in it, with nothing in between. */
  private _cut(): Promise<Cut> {
    this._times.flush();
    return this._writes.flushThenRunExclusive(async () => ({
      logSeq: await this._log.getLastSeq(),
      unsent: (await this._log.getUnsynced()).length,
      clock: (await this._log.getVectorClock()) ?? {},
      state: await this._snapshots.getStateSnapshotForOperationLogAsync(),
    }));
  }

  /** The first device: its data becomes the account's rows, if it has all of the account. */
  private async _bring(provider: OperationSyncCapable): Promise<void> {
    const files = movingFilesOf(provider);
    if (files) {
      // Its own upload has changed the old files. Not downloaded once more: if another
      // device has just overwritten them, what this one has sent would be gone here, too.
      this._oldFiles = await files.hashOfOld();
      if (await files.hasNew()) return;
    }
    const { state, logSeq, unsent, clock } = await this._cut();
    if (unsent) return;
    const store = rowsOfState(
      state,
      new Clock(nanoid(6), () => Date.now()),
      sumOf(clock),
    );
    if (files) {
      const seen = Object.entries(clock).map(([id, n]) => [`clock/${id}`, n]);
      store.write(MOVE_ROW, { old: this._oldFiles, ...Object.fromEntries(seen) });
    }
    const ask = await this._server.questionsTo(
      provider,
      store,
      files ? undefined : await provider.getLastServerSeq(),
    );
    // Lists are worked out: a day plan that names a task which is not planned for that day
    // is no reason to stay.
    const lost = lostInRows(state, store, todayOf(this._root())).filter(
      (line) => !line.startsWith('list '),
    );
    if (lost.length) {
      OpLog.err('FieldSync: Not moving, the rows do not say the same', {
        count: lost.length,
        kinds: [...new Set(lost.map((x) => x.slice(0, x.indexOf(' ('))))].slice(0, 20),
      });
      this._account = 'wait';
      return;
    }
    const steps = syncSteps(store, {
      isReplacing: true,
      maxRows: files ? Infinity : MAX_ROWS,
    });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    await new FieldRows().begin(store, this._liveOf(state), logSeq);
    await this._restart();
  }

  /** Every other device: it takes the account as it is. */
  private async _take(provider: OperationSyncCapable): Promise<void> {
    const store = new LocalStore(new Clock(nanoid(6), () => Date.now()));
    const ask = await this._server.questionsTo(provider, store);
    const steps = syncSteps(store, { isPullOnly: true });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    if (!store.rows.has(`project:${INBOX}`))
      throw new Error('FieldSync: There is nothing in the account that has moved');
    await this._backups.captureRecoveryPointIfMeaningful('REMOTE_IMPORT');
    const cut = await this._cut();
    const { state } = cut;
    const isFolder = !!movingFilesOf(provider);
    const upTo = isFolder ? await this._addFromFolder(store, cut) : 0;
    const flat = flatten(state);
    const toArchive = [
      ...store.rows.keys(),
      ...flat.cells.keys(),
      ...flat.counters.keys(),
    ];
    await new FieldRows().begin(store, this._liveOf(state), upTo, {
      isBehind: true,
      isReplayingSent: isFolder,
      toArchive: [...new Set(toArchive.filter((id) => /^(task|tt):/.test(id)))],
    });
    await this._restart();
  }

  /**
   * Nobody could stop this device from sending to the old files after the account had moved.
   * Returns from where its log has to be done again: from what the account knew of it.
   */
  private async _addFromFolder(
    store: LocalStore,
    { state, logSeq, clock }: Cut,
  ): Promise<number> {
    const me = await this._device.getOrGenerateClientId();
    const known = Number(read(store.rows.get(MOVE_ROW) ?? {}, `clock/${me}`) ?? 0);
    store.write(MOVE_ROW, { old: this._oldFiles });
    if ((clock[me] ?? 0) <= known) return logSeq;
    const next = (await this._log.getOpsAfterSeq(0)).find(
      ({ source, op }) => source === 'local' && op.vectorClock[me] > known,
    );
    if (next?.op.vectorClock[me] === known + 1) return next.seq - 1;
    // Sent and cleared away weeks ago.
    addDifference(store, state, todayOf(this._root()), sumOf(clock));
    return logSeq;
  }

  private _restart(): Promise<never> {
    keepTracking((this._root()[TASK_FEATURE_NAME] as TaskState).currentTaskId);
    return startWith('fields');
  }

  private _root(): StoreState {
    let root: StoreState = {};
    this._ngrx.pipe(first()).subscribe((state) => (root = state as StoreState));
    return root;
  }

  /** Without the archive: that stays where it is. */
  private _liveOf(state: AppStateSnapshot): LiveState {
    const live: Partial<AppStateSnapshot> = { ...state };
    delete live.archiveYoung;
    delete live.archiveOld;
    return live as LiveState;
  }
}
