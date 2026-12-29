import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { first } from 'rxjs/operators';
import { ClientUpdateRequiredSPError } from '../../op-log/core/errors/sync-errors';
import { OpLog } from '../../core/log';
import { ClientIdService } from '../../core/util/client-id.service';
import { BackupService } from '../../op-log/backup/backup.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import {
  DownloadOutcome,
  UploadOutcome,
} from '../../op-log/core/types/sync-results.types';
import { OperationLogStoreService } from '../../op-log/persistence/operation-log-store.service';
import { OperationSyncCapable } from '../../op-log/sync-providers/provider.interface';
import { OperationLogSyncService } from '../../op-log/sync/operation-log-sync.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { TaskTimeSyncService } from '../../features/tasks/task-time-sync.service';
import { flatten, INBOX } from '../core/flatten';
import { Answer, Clock, LocalStore, Question, syncSteps } from '../core/kernel';
import { FieldRows } from '../field-sync-rows';
import { StoreState, todayOf } from '../field-sync-state';
import { LiveState } from '../field-sync.db';
import {
  askServer,
  FieldSyncProvider,
  MAX_ROWS,
  refuseProduction,
} from '../field-sync-transport';
import { lostInRows, rowsOfState } from './rows-of-state';
import { startWith } from './which-engine';

type MoveState = 'wait' | 'ready' | 'moved' | 'back';
const ASK_AGAIN_AFTER_MS = 60 * 60 * 1000;

interface Cut {
  state: AppStateSnapshot;
  /** The last change that is in the state. */
  logSeq: number;
  unsent: number;
}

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
  private readonly _device = inject(ClientIdService);
  private readonly _backups = inject(BackupService);
  private _account: MoveState = 'wait';
  private _askedAt = 0;

  override async downloadRemoteOps(
    provider: OperationSyncCapable,
    options?: Parameters<OperationLogSyncService['downloadRemoteOps']>[1],
  ): Promise<DownloadOutcome> {
    await this._askWhetherToMove(provider);
    // The old log to its end, also if the account has moved: what was done there and what
    // was done here meet as they always did.
    const outcome = await super.downloadRemoteOps(provider, options);
    const isDone = !/cancelled|skipped|blocked/.test(outcome.kind);
    if (isDone && this._account === 'moved') await this._take(provider);
    return outcome;
  }

  override async uploadPendingOps(
    provider: OperationSyncCapable,
    options?: Parameters<OperationLogSyncService['uploadPendingOps']>[1],
  ): Promise<UploadOutcome> {
    try {
      const outcome = await super.uploadPendingOps(provider, options);
      if (this._account === 'ready' && outcome.kind === 'completed')
        await this._bring(provider);
      return outcome;
    } catch (e) {
      // Another device was faster. The next sync finds out more.
      if (e instanceof ClientUpdateRequiredSPError) this._askedAt = 0;
      throw e;
    }
  }

  private async _askWhetherToMove(provider: FieldSyncProvider): Promise<void> {
    const isKnown = this._askedAt > Date.now() - ASK_AGAIN_AFTER_MS;
    if (!provider.askFieldMove || (isKnown && this._account === 'wait')) return;
    try {
      this._account = ((await provider.askFieldMove()) as { state: MoveState }).state;
      this._askedAt = Date.now();
    } catch {
      // Offline, or a server that knows nothing of it.
      this._account = 'wait';
    }
    if (!(await provider.getEncryptKey?.())) this._account = 'wait';
  }

  /** This device's data and how far its log is in it, with nothing in between. */
  private _cut(): Promise<Cut> {
    this._times.flush();
    return this._writes.flushThenRunExclusive(async () => ({
      logSeq: await this._log.getLastSeq(),
      unsent: (await this._log.getUnsynced()).length,
      state: await this._snapshots.getStateSnapshotForOperationLogAsync(),
    }));
  }

  private async _questionsTo(
    provider: FieldSyncProvider,
    endsLogAt?: number,
  ): Promise<(question: Question) => Promise<Answer>> {
    await refuseProduction(provider);
    const clientId = await this._device.getOrGenerateClientId();
    const key = await provider.getEncryptKey?.();
    const nextLife = nanoid();
    return (question) =>
      askServer(question, { provider, clientId, key, nextLife, endsLogAt });
  }

  /** The first device: its data becomes the account's rows, if it has all of the account. */
  private async _bring(provider: OperationSyncCapable): Promise<void> {
    const { state, logSeq, unsent } = await this._cut();
    if (unsent) return;
    const ask = await this._questionsTo(provider, await provider.getLastServerSeq());
    const store = rowsOfState(state, new Clock(nanoid(6), () => Date.now()));
    const lost = lostInRows(state, store, todayOf(this._root()));
    if (lost.length) {
      OpLog.err('FieldSync: Not moving, the rows do not say the same', {
        count: lost.length,
        kinds: [...new Set(lost.map((x) => x.slice(0, x.indexOf(' ('))))].slice(0, 20),
      });
      this._account = 'wait';
      return;
    }
    const steps = syncSteps(store, { isReplacing: true, maxRows: MAX_ROWS });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    await new FieldRows().begin(store, this._liveOf(state), logSeq);
    await startWith(true);
  }

  /** Every other device: it takes the account as it is. */
  private async _take(provider: OperationSyncCapable): Promise<void> {
    const ask = await this._questionsTo(provider);
    const store = new LocalStore(new Clock(nanoid(6), () => Date.now()));
    const steps = syncSteps(store, { isPullOnly: true });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    if (!store.rows.has(`project:${INBOX}`))
      throw new Error('FieldSync: There is nothing in the account that has moved');
    await this._backups.captureRecoveryPointIfMeaningful('REMOTE_IMPORT');
    const { state } = await this._cut();
    const flat = flatten(state);
    const toArchive = [
      ...store.rows.keys(),
      ...flat.cells.keys(),
      ...flat.counters.keys(),
    ];
    await new FieldRows().begin(store, this._liveOf(state), 0, {
      isBehind: true,
      toArchive: [...new Set(toArchive.filter((id) => /^(task|tt):/.test(id)))],
    });
    await startWith(true);
  }

  /** Part A only: the new sync as one more provider. Its rows are this device's data. */
  async pickAsProvider(): Promise<void> {
    const { state, logSeq } = await this._cut();
    const store = rowsOfState(state, new Clock(nanoid(6), () => Date.now()));
    await new FieldRows().begin(store, this._liveOf(state), logSeq);
    await startWith(true);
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
