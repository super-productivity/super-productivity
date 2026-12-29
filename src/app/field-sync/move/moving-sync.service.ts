import { inject, Injectable, Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { first } from 'rxjs/operators';
import {
  ClientUpdateRequiredSPError,
  LocalDataConflictError,
} from '../../op-log/core/errors/sync-errors';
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
import { ForceUploadResult } from '../../op-log/sync/sync-import-conflict-coordinator.service';
import { promiseTimeout } from '../../util/promise-timeout';
import { REPLACEMENT_ROW } from '../field-sync-engine.service';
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
  private _isOldLogRead = true;

  override async downloadRemoteOps(
    provider: OperationSyncCapable,
    options?: Parameters<OperationLogSyncService['downloadRemoteOps']>[1],
  ): Promise<DownloadOutcome> {
    const files = movingFilesOf(provider);
    const ask = (): Promise<MoveState> =>
      this._server.ask(provider, () => void this._wrapper().sync(true));
    this._account = await ask();
    // This folder has moved, and this device waits for the tap: it leaves the old files alone.
    if (/^(left|back)$/.test(this._account)) return { kind: 'cancelled' };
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
    this._isOldLogRead = true;
    const outcome = await download.catch(async (e: unknown): Promise<DownloadOutcome> => {
      if (isTransientNetworkError(e)) throw e;
      if (files && this._account !== 'moved') {
        // Another device may have moved the folder just now.
        this._server.forget();
        this._account = await ask();
      }
      if (this._account === 'left') return { kind: 'cancelled' };
      // Somebody comes back to this account from elsewhere, and has to say what counts.
      const isQuestion = !files && e instanceof LocalDataConflictError;
      if (this._account !== 'moved' || isQuestion) throw e;
      this._isOldLogRead = false;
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

  /** "Replace my account", if it has moved: today's sync could not send it any more. */
  override async forceUploadLocalState(
    provider: OperationSyncCapable,
  ): Promise<ForceUploadResult> {
    if (this._account !== 'moved') return super.forceUploadLocalState(provider);
    const { state, logSeq } = await this._cut();
    const store = rowsOfState(state, new Clock(nanoid(6), () => Date.now()), Date.now());
    store.write(REPLACEMENT_ROW, { at: store.clock.device });
    await this._send(provider, store, state, logSeq);
    return { hasUnresolvedOps: false };
  }

  /** "Use my account's tasks": without anything that was done here. */
  override async forceDownloadRemoteState(
    ...args: Parameters<OperationLogSyncService['forceDownloadRemoteState']>
  ): Promise<void> {
    if (this._account !== 'moved') return super.forceDownloadRemoteState(...args);
    await this._take(args[0], true);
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
    await this._send(
      provider,
      store,
      state,
      logSeq,
      files ? undefined : await provider.getLastServerSeq(),
    );
  }

  private async _send(
    provider: OperationSyncCapable,
    store: LocalStore,
    state: AppStateSnapshot,
    logSeq: number,
    endsLogAt?: number,
  ): Promise<void> {
    const ask = await this._server.questionsTo(provider, store, endsLogAt);
    const maxRows = movingFilesOf(provider) ? Infinity : MAX_ROWS;
    const steps = syncSteps(store, { isReplacing: true, maxRows });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    await new FieldRows().begin(store, this._liveOf(state), logSeq);
    await this._restart();
  }

  /** Every other device: it takes the account as it is. */
  private async _take(
    provider: OperationSyncCapable,
    isWithoutMine = false,
  ): Promise<void> {
    const store = new LocalStore(new Clock(nanoid(6), () => Date.now()));
    const ask = await this._server.questionsTo(provider, store);
    const steps = syncSteps(store, { isPullOnly: true });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    if (!store.rows.has(`project:${INBOX}`))
      throw new Error('FieldSync: There is nothing in the account that has moved');
    await this._backups.captureRecoveryPointIfMeaningful('REMOTE_IMPORT');
    const isFolder = !!movingFilesOf(provider);
    if (!isFolder) await this._noteWhatArrived(provider);
    const cut = await this._cut();
    const { state } = cut;
    const upTo = isWithoutMine
      ? cut.logSeq
      : isFolder
        ? await this._addFromFolder(store, cut)
        : 0;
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

  /** The answer to an upload can get lost. Then it is there, but this device does not know. */
  private async _noteWhatArrived(provider: OperationSyncCapable): Promise<void> {
    const unsent = new Map((await this._log.getUnsynced()).map((e) => [e.op.id, e.seq]));
    const arrived: number[] = [];
    for (let since = 0, isMore = unsent.size > 0; isMore; ) {
      const { ops, hasMore } = await provider.downloadOps(since, undefined, 1000);
      for (const { op, serverSeq } of ops) {
        const seq = unsent.get(op.id);
        if (seq !== undefined) arrived.push(seq);
        since = Math.max(since, serverSeq);
      }
      isMore = hasMore && ops.length > 0;
    }
    if (arrived.length) await this._log.markSynced(arrived);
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
    const isWhole = next?.op.vectorClock[me] === known + 1;
    // Without the old files, what this device lacks would look like something it deleted.
    if (next && (isWhole || !this._isOldLogRead)) return next.seq - 1;
    if (!this._isOldLogRead) return logSeq;
    // Sent and cleared away weeks ago.
    addDifference(store, state, todayOf(this._root()), sumOf(clock));
    return logSeq;
  }

  private async _restart(): Promise<never> {
    // What is done until then is in the old log, and is done again after it.
    while (isBusy()) await promiseTimeout(500);
    this._times.flush();
    await this._writes.flushPendingWrites();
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
