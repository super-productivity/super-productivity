import { EnvironmentInjector, inject, Injectable } from '@angular/core';
import { ActionReducer, ReducerManager, Store } from '@ngrx/store';
import { first } from 'rxjs/operators';
import type { SyncCredentialStorePort } from '@sp/sync-providers/credential-store';
import {
  SUPER_SYNC_DEFAULT_BASE_URL,
  type SuperSyncPrivateCfg,
} from '@sp/sync-providers/super-sync';
import { OpLog } from '../core/log';
import { SnackService } from '../core/snack/snack.service';
import { ClientIdService } from '../core/util/client-id.service';
import { applyLocalOnlySyncSettingsToAppData } from '../features/config/local-only-sync-settings.util';
import { SyncConfig } from '../features/config/global-config.model';
import {
  SimpleCounterState,
  SimpleCounterType,
} from '../features/simple-counter/simple-counter.model';
import { TaskTimeSyncService } from '../features/tasks/task-time-sync.service';
import { syncTimeSpent } from '../features/time-tracking/store/time-tracking.actions';
import { FieldSyncDownloadService } from '../field-sync/field-sync-download.service';
import {
  followTasks,
  liveStateOf,
  NO_ARCHIVE,
  reuse,
  showNews,
  storeStateOf,
  todayOf,
} from '../field-sync/field-sync-state';
import { LiveState } from '../field-sync/field-sync.db';
import { countAllTasks } from '../imex/local-backup/backup-ring.util';
import { RecoveryPointBannerService } from '../imex/local-backup/recovery-point-banner.service';
import { bulkApplyOperations } from '../op-log/apply/bulk-hydration.action';
import { TaskState } from '../features/tasks/task.model';
import { HydrationStateService } from '../op-log/apply/hydration-state.service';
import { BackupService } from '../op-log/backup/backup.service';
import { StateSnapshotService } from '../op-log/backup/state-snapshot.service';
import { getDeferredActions } from '../op-log/capture/operation-capture.meta-reducer';
import {
  DecryptError,
  EncryptNoPasswordError,
  LocalDataConflictError,
} from '../op-log/core/errors/sync-errors';
import { LOCK_NAMES } from '../op-log/core/operation-log.const';
import {
  extractFullStateFromPayload,
  isFullStateOpType,
  isGenesisEntityType,
  Operation,
  OperationLogEntry,
  OpType,
  SyncImportReason,
} from '../op-log/core/operation.types';
import {
  DownloadOutcome,
  RejectedOpInfo,
  UploadOutcome,
} from '../op-log/core/types/sync-results.types';
import type { ImportBackupMeta } from '../op-log/persistence/import-backup-ring.util';
import { RecentlyDeletedService } from '../features/tasks/recently-deleted/recently-deleted.service';
import { OperationSyncCapable } from '../op-log/sync-providers/provider.interface';
import { LockService } from '../op-log/sync/lock.service';
import { OperationLogSyncService } from '../op-log/sync/operation-log-sync.service';
import { OperationWriteFlushService } from '../op-log/sync/operation-write-flush.service';
import { processDeferredActions } from '../op-log/sync/process-deferred-actions-flush.util';
import { SuperSyncStatusService } from '../op-log/sync/super-sync-status.service';
import { ForceUploadResult } from '../op-log/sync/sync-import-conflict-coordinator.service';
import { SyncImportConflictGateService } from '../op-log/sync/sync-import-conflict-gate.service';
import { SyncImportConflictDialogService } from '../op-log/sync/sync-import-conflict-dialog.service';
import { SyncLocalStateService } from '../op-log/sync/sync-local-state.service';
import { isExampleTaskCreateOp } from '../op-log/validation/is-example-task-op.util';
import { ValidateStateService } from '../op-log/validation/validate-state.service';
import { T } from '../t.const';
import { lazyInject } from '../util/lazy-inject';
import { VectorClock } from '../core/util/vector-clock';
import {
  Archives,
  Root,
  Saved,
  SimpleDevice,
  SimpleHost,
  SimpleLog,
  LogWentBackError,
  LOCAL_TASK_FIELDS,
} from './simple-log';
import { Shown, SimpleOpLogStoreService } from './simple-op-log-store.service';
import { SimpleScratch } from './simple-scratch';
import {
  isAboutSync,
  isLocalSetting,
  NewerVersionError,
  simpleTransport,
} from './simple-transport';

const ME = 'me';
const EMPTY = [NO_ARCHIVE, NO_ARCHIVE] as unknown as Archives;

/** Somebody was asked, and wants to think about it. */
class CancelledError extends Error {}
/** Somebody was asked, and wants only what is on this device, or only the account's. */
class DecidedError extends Error {
  constructor(readonly isOwn: boolean) {
    super();
  }
}

type ServerOps = Awaited<ReturnType<OperationSyncCapable['downloadOps']>>['ops'];
type Session = { s?: number; e?: number };
type Sessions = Record<string, Record<string, Record<string, Session>>>;
/** Two devices worked on the same day: from the first start to the last end. */
const longest = (here: Session, there: Session = {}): Session => ({
  ...there,
  ...here,
  ...(there.s && here.s ? { s: Math.min(here.s, there.s) } : {}),
  ...(there.e && here.e ? { e: Math.max(here.e, there.e) } : {}),
});

/**
 * Stands in for today's engine in the trial build of the simpler log. The sync button, the
 * timers, the WebSocket and the dialogs stay as they are, and so does how changes are noted.
 * What a sync does is in `simple-log.ts`, here it gets a place to work and to store.
 */
@Injectable({ providedIn: 'root' })
export class SimpleOpLogSyncService
  extends OperationLogSyncService
  implements SimpleHost
{
  private readonly _env = inject(EnvironmentInjector);
  private readonly _ngrx = inject(Store);
  private readonly _reducers = inject(ReducerManager);
  private readonly _rows = inject(SimpleOpLogStoreService);
  private readonly _clientIds = inject(ClientIdService);
  private readonly _download = inject(FieldSyncDownloadService);
  private readonly _status = inject(SuperSyncStatusService);
  private readonly _localState = inject(SyncLocalStateService);
  private readonly _snapshot = inject(StateSnapshotService);
  private readonly _validate = inject(ValidateStateService);
  private readonly _hydration = inject(HydrationStateService);
  private readonly _flush = inject(OperationWriteFlushService);
  private readonly _locks = inject(LockService);
  private readonly _time = inject(TaskTimeSyncService);
  private readonly _snacks = inject(SnackService);
  private readonly _deleted = inject(RecentlyDeletedService);
  private readonly _recovery = inject(RecoveryPointBannerService);
  private readonly _dialogs = inject(SyncImportConflictDialogService);
  private readonly _gate = inject(SyncImportConflictGateService);
  /** It asks for the sync itself, so it cannot be injected at the start. */
  private readonly _backup = lazyInject(this._env, BackupService);

  private _log?: SimpleLog;
  private _clientId = '';
  private _scratch!: SimpleScratch;
  private _toShow?: Shown;
  private _refused: RejectedOpInfo[] = [];
  private _sentBefore = 0;
  /** What was here before others replaced it. */
  private _copy: ImportBackupMeta | null = null;
  /** One after the other, whoever asks. */
  private _queue: Promise<unknown> = Promise.resolve();

  // ------------------------------------------------------- what the app asks for

  override async hasSyncedOps(): Promise<boolean> {
    await this._start();
    return this._rows.hasSynced;
  }
  override async isWhollyFreshClient(): Promise<boolean> {
    return false;
  }
  override async offerInterruptedRebuildRecovery(): Promise<void> {
    // Nothing is ever rebuilt step by step.
  }

  /** Goes both ways at once. Without a password it only gets. */
  override async downloadRemoteOps(
    provider: OperationSyncCapable,
    options?: { forceFromSeq0?: boolean },
  ): Promise<DownloadOutcome> {
    try {
      const { received } = await this.run(provider, {
        isOtherAccount: options?.forceFromSeq0,
      });
      return received
        ? { kind: 'ops_processed', newOpsCount: received, localWinOpsCreated: 0 }
        : { kind: 'no_new_ops' };
    } catch (e) {
      if (e instanceof NewerVersionError) return { kind: 'blocked_incompatible' };
      if (e instanceof CancelledError) return { kind: 'cancelled' };
      throw e;
    }
  }

  override async uploadPendingOps(
    provider: OperationSyncCapable,
  ): Promise<UploadOutcome> {
    await this._flush.flushPendingWrites();
    const key = await provider.getEncryptKey?.();
    const isWaiting = !!(await this._rows.getUnsynced()).length;
    let received = 0;
    try {
      // What went out on the way down is not sent again: usually nothing is left.
      if (key && isWaiting) ({ received } = await this.run(provider));
    } catch (e) {
      if (e instanceof NewerVersionError) return { kind: 'blocked_incompatible' };
      if (e instanceof CancelledError) return { kind: 'cancelled' };
      throw e;
    }
    const outcome: UploadOutcome = {
      kind: 'completed',
      uploadedCount: this._sentBefore,
      piggybackedOpsCount: received,
      localWinOpsCreated: 0,
      permanentRejectionCount: this._refused.length,
      hasMorePiggyback: false,
      rejectedOps: this._refused,
      encryptionRequiredKeyMissing: !key && isWaiting,
    };
    this._sentBefore = 0;
    this._refused = [];
    return outcome;
  }

  /** "Use this device's data": it takes the place of everything in the account. */
  override async forceUploadLocalState(
    provider: OperationSyncCapable,
  ): Promise<ForceUploadResult> {
    const key = await provider.getEncryptKey?.();
    if (!key) throw new EncryptNoPasswordError('Nothing is sent without encryption');
    await this.replaceRemote(provider, key, 'FORCE_UPLOAD');
    return { hasUnresolvedOps: false };
  }

  /** "Use the server's data": what is here goes, after a copy of it was kept. */
  override async forceDownloadRemoteState(provider: OperationSyncCapable): Promise<void> {
    await this._backup().captureImportBackup('FORCE_DOWNLOAD');
    await this.run(provider, { isTaking: true });
  }

  /** Fills the account with what is here. `key` may be a new one. */
  async replaceRemote(
    provider: OperationSyncCapable,
    key: string,
    reason: SyncImportReason,
  ): Promise<void> {
    await this.run(provider, { key, replaceFor: reason });
  }

  run(
    provider: OperationSyncCapable,
    options: {
      key?: string;
      replaceFor?: SyncImportReason;
      isTaking?: boolean;
      isOtherAccount?: boolean;
    } = {},
  ): Promise<{ received: number; sent: number }> {
    const result = this._queue.then(() => this._run(provider, options));
    this._queue = result.catch(() => undefined);
    return result;
  }

  private async _run(
    provider: OperationSyncCapable,
    {
      key,
      replaceFor,
      isTaking,
      isOtherAccount,
    }: Parameters<SimpleOpLogSyncService['run']>[1] & object,
  ): Promise<{ received: number; sent: number }> {
    await this._refuseProduction(provider);
    const log = await this._start();
    key ??= await provider.getEncryptKey?.();
    const client = simpleTransport(provider, key, this._env, (time) =>
      this.serverTime(time),
    );
    const device = { name: ME, clientId: this._clientId, client };
    this._copy = null;
    // The server's position is kept per account: with none, this is another one.
    // Unless a backup was just restored, which puts it back as well.
    const isNew =
      this._rows.hasSynced &&
      !(await provider.getLastServerSeq()) &&
      !(await this._rows.getUnsynced()).some((e) => e.op.opType === OpType.BackupImport);
    const wasElsewhere = isOtherAccount || isNew;
    if (wasElsewhere) await this._forget(log);
    try {
      if (replaceFor) {
        // Whoever can't read the account starts over, and was asked. Everybody else has to
        // know what is in it.
        const isKnown =
          this._rows.hasSynced &&
          replaceFor === 'PASSWORD_CHANGED' &&
          !this._download.getUndecryptableRemoteOps();
        await this._replaceAll(log, device, replaceFor, isKnown);
      } else if (isTaking) await this._startWithNothing(log);
      else if (!this._rows.hasSynced)
        await this._meet(log, device, !!wasElsewhere, isNew);
      const result = await log.sync(device, !!key).catch(async (e: unknown) => {
        if (e instanceof DecidedError) {
          await this._startAs(log, device, e.isOwn);
          return log.sync(device, !!key);
        }
        // It got through. What comes back can wait until the next sync.
        if (replaceFor) return { received: 0, sent: 1 };
        if (!(e instanceof LogWentBackError)) throw e;
        // The account is another one now. What is here goes there, if nobody else did it.
        await this._forget(log);
        await this._meet(log, device, true);
        return log.sync(device, !!key);
      });
      this._download.clearUndecryptableRemoteOps();
      const copy = this._copy as ImportBackupMeta | null;
      if (copy)
        this._recovery.showIfShrunk(
          copy.taskCount,
          countAllTasks(await this._snapshot.getStateSnapshotAsync()),
        );
      this._sentBefore += result.sent;
      // What the server refuses for good is no longer waiting.
      const { refused = [] } = log.saved(ME);
      this._status.updatePendingOpsStatus(
        (await this._rows.getUnsynced()).some((e) => !refused.includes(e.op.id)),
      );
      if (key) this._status.markRemoteChecked();
      return result;
    } catch (e) {
      if (e instanceof DecryptError) this._download.noteUnreadable(1);
      throw e;
    }
  }

  /** In a played day the server's clock shows another day than the device's. */
  serverTime(time: number): number {
    return time;
  }

  /** The trial is for test accounts on a server of one's own. */
  private async _refuseProduction(provider: OperationSyncCapable): Promise<void> {
    const { privateCfg } = provider as unknown as {
      privateCfg: SyncCredentialStorePort<string, SuperSyncPrivateCfg>;
    };
    const url = (await privateCfg.load())?.baseUrl || SUPER_SYNC_DEFAULT_BASE_URL;
    if (/(^|\.)super-productivity\.com$/i.test(new URL(url).hostname))
      throw new Error('This trial does not talk to the production server');
  }

  // ------------------------------------------------------------ meeting an account

  private async _start(): Promise<SimpleLog> {
    this._clientId = await this._clientIds.getOrGenerateClientId();
    if (this._log) return this._log;
    const reducer = (): ActionReducer<Root> =>
      this._reducers.value as unknown as ActionReducer<Root>;
    const pristine = reducer()(undefined, { type: '@ngrx/store/init' });
    this._scratch = new SimpleScratch(this._env, reducer, () => this._clientId);
    this._scratch.setState(pristine);
    const log = new SimpleLog(this, pristine, EMPTY, new Set(), () => true);
    const saved = await this._rows.loadBase();
    if (saved) log.start(ME, saved);
    return (this._log = log);
  }

  private async _forget(log: SimpleLog): Promise<void> {
    await this._rows.clearBase();
    log.forget(ME);
  }

  /**
   * The first time. What was done here before goes on top of what the account has, as if
   * this device had been offline. A person decides only if that isn't possible.
   */
  private async _meet(
    log: SimpleLog,
    device: SimpleDevice,
    wasElsewhere: boolean,
    isMoving = false,
  ): Promise<void> {
    await this._flush.flushPendingWrites();
    const rows = await this._rows.getUnsynced();
    log.forget(ME);
    const ownImport = rows.find((e) => e.op.opType === OpType.BackupImport)?.op;
    wasElsewhere ||= this._rows.hasLeft;
    const { latestSeq, ops, hasMore } = await device.client.downloadOps(0);
    const examples = this._examples(rows);
    const isInUse = await this._localState.hasMeaningfulStoreData(examples);
    const isAllInRows =
      !wasElsewhere &&
      !!rows.length &&
      !rows.some((e) => isGenesisEntityType(e.op.entityType));
    if (!latestSeq) {
      if (isInUse && !isAllInRows && !ownImport)
        await this._replaceAll(log, device, 'SERVER_MIGRATION', true);
      return;
    }
    // Everything here is in the account that this device comes from.
    const isSafeElsewhere = isMoving && rows.every((e) => isAboutSync(e.op));
    if (isInUse && !isSafeElsewhere) {
      // An import drops what was done before it.
      const theirImport = [
        ...ops,
        ...(await this._furtherOps(device.client, hasMore, ops)),
      ].find(({ op }) => isFullStateOpType(op.opType as OpType))?.op;
      // Sent before, and only the answer got lost.
      if (theirImport?.id && theirImport.id === this._rows.sentImport) return;
      const either = theirImport ?? ownImport;
      if (either && !wasElsewhere) {
        await this._startAs(
          log,
          device,
          await this._isKeepingOwn(either as Operation, rows, true),
        );
        return;
      }
      if (!isAllInRows)
        throw new LocalDataConflictError(rows.length, null, undefined, null);
      const isExample = (e: OperationLogEntry): boolean =>
        examples.has(e.op.entityId ?? '');
      await this._rows.forget(rows.filter(isExample).map((e) => e.op));
      return;
    }
    await this._keepCopy();
    await this._startWithNothing(log);
  }

  private async _keepCopy(): Promise<void> {
    const backups = this._backup();
    this._copy = await backups.captureRecoveryPointIfMeaningful('REMOTE_IMPORT');
  }

  /** Before somebody is asked: the rest of the log, as far as it can be read. */
  private async _furtherOps(
    client: OperationSyncCapable,
    hasMore: boolean,
    ops: ServerOps,
  ): Promise<ServerOps> {
    const further: ServerOps = [];
    try {
      for (let last = ops.at(-1); hasMore && last; last = further.at(-1)) {
        const page = await client.downloadOps(last.serverSeq);
        further.push(...page.ops);
        hasMore = page.hasMore && !!page.ops.length;
      }
    } catch (e) {
      if (!(e instanceof DecryptError)) throw e;
      this._download.noteUnreadable(1);
    }
    return further;
  }

  /** The question that the app asks today as well. */
  private async _isKeepingOwn(
    either: Operation,
    rows: OperationLogEntry[],
    isNeverSynced: boolean,
    /** So many changes that a backup restored here doesn't know. */
    unknown = 0,
  ): Promise<boolean> {
    const state = extractFullStateFromPayload(either.payload);
    const answer = await this._dialogs.showConflictDialog({
      scenario: unknown ? 'LOCAL_IMPORT_FILTERS_REMOTE' : 'INCOMING_IMPORT',
      filteredOpCount: unknown || rows.length,
      localImportTimestamp: either.timestamp,
      syncImportReason: either.syncImportReason,
      ...(unknown
        ? {}
        : {
            isNeverSynced,
            ...(await this._gate['_buildLocalChanges'](rows)),
            accountTaskCount: countAllTasks(state as Parameters<typeof countAllTasks>[0]),
          }),
    });
    if (answer === 'CANCEL') throw new CancelledError();
    return answer === 'USE_LOCAL';
  }

  /** What somebody decided: everything as it is here, or as it is in the account. */
  private async _startAs(
    log: SimpleLog,
    device: SimpleDevice,
    isOwn: boolean,
  ): Promise<void> {
    if (isOwn) {
      if (!this._localState.confirmOverwriteOfUndecryptableRemoteOps())
        throw new CancelledError();
      return this._replaceAll(log, device, 'FORCE_UPLOAD');
    }
    await this._backup().captureImportBackup('FORCE_DOWNLOAD');
    await this._startWithNothing(log);
  }

  async allowsNews(news: Operation[], theirs?: Operation): Promise<void> {
    if (theirs?.syncImportReason === 'PASSWORD_CHANGED') return;
    await this._flush.flushPendingWrites();
    await this.captured();
    const rows = await this._rows.getUnsynced();
    // Sent by this device, and only the answer got lost.
    const isKnown = ({ id }: Operation): boolean => news.some((op) => op.id === id);
    if (theirs?.id && theirs.id === this._rows.sentImport) return;
    // A backup was restored here, and it doesn't know what is new in the account.
    const own = rows.find(({ op }) => op.opType === OpType.BackupImport && !isKnown(op));
    const isWork = ({ payload, ...op }: Operation): boolean =>
      op.timestamp <= (theirs?.timestamp ?? 0) &&
      !isAboutSync({ ...op, payload }) &&
      !(payload as { actionPayload?: { isAutomatic?: boolean } })?.actionPayload
        ?.isAutomatic;
    const work = own ? rows : rows.filter((e) => isWork(e.op));
    if (!work.length) return theirs && this._keepCopy();
    const isKept = await this._isKeepingOwn(
      theirs ?? own!.op,
      work,
      false,
      theirs ? 0 : news.length,
    );
    if (isKept || own) throw new DecidedError(isKept);
    await this._keepCopy();
  }

  /** A new install starts with a few tasks. If nobody touched them, they don't count. */
  private _examples(rows: OperationLogEntry[]): Set<string> {
    const examples = new Set(
      rows.filter(isExampleTaskCreateOp).map((e) => e.op.entityId!),
    );
    for (const e of rows)
      if (!isExampleTaskCreateOp(e)) examples.delete(e.op.entityId ?? '');
    return examples;
  }

  private async _startWithNothing(log: SimpleLog): Promise<void> {
    await this._forget(log);
    // Which parts of the app are on stays, unless the log says something about it.
    const { appFeatures } = this._root()['globalConfig'] as { appFeatures: unknown };
    log.beginWith((s) => ({
      ...s,
      globalConfig: { ...(s['globalConfig'] as object), appFeatures },
    }));
    await this.exclusive(false, async () =>
      this._rows.forget((await this._rows.getUnsynced()).map((e) => e.op)),
    );
  }

  /** Everything that is here becomes one change: the first or the only one in the log. */
  private _replaceAll(
    log: SimpleLog,
    device: SimpleDevice,
    reason: SyncImportReason,
    isIfNothingNew = false,
  ): Promise<void> {
    const snapshot = (): Promise<object> =>
      this._snapshot.getStateSnapshotForOperationLogAsync();
    const { seq } = log.saved(ME);
    const ifSeq = isIfNothingNew ? seq : undefined;
    return log.replaceAll(device, reason, snapshot, ifSeq).catch((e: unknown) => {
      // Before the account has a password: the app asks for one if something is waiting.
      const isEarly = e instanceof EncryptNoPasswordError;
      if (!isEarly || reason !== 'SERVER_MIGRATION') throw e;
    });
  }

  // ----------------------------------------------------- where the log works

  async state(): Promise<Root> {
    return this._scratch.state;
  }
  setState(state: object): void {
    this._scratch.setState(state as Root);
  }
  async archives(): Promise<Archives | undefined> {
    return this._scratch.archives;
  }
  async setArchives(archives: Archives): Promise<void> {
    this._scratch.setArchives(archives);
  }
  apply(op: Operation): Promise<void> {
    return this._scratch.apply(op);
  }
  atTime(time: number, fn: () => Promise<unknown>): Promise<unknown> {
    return this._scratch.atTime(time, fn);
  }
  /** Only for tests, which close the app there. */
  async at(place: string): Promise<void> {
    await (
      globalThis as { simpleSyncAt?: (place: string) => Promise<void> }
    ).simpleSyncAt?.(place);
  }
  shortClock(clock: Record<string, number>): Promise<Record<string, number>> {
    return this._rows.pruneClockForStorage(clock);
  }
  sending(ops: Operation[], importId?: string): Promise<void> {
    return this._rows.saveSending(ops, importId);
  }
  sentAs(op: Operation): VectorClock {
    return this._rows.sentAs(op);
  }
  /** Only shows that there is still something to send, see `captured`. */
  async failed(op: Operation): Promise<void> {
    if (op.syncImportReason === 'SERVER_MIGRATION') await this._rows.append(op, 'local');
  }
  get sentImport(): string | undefined {
    return this._rows.sentImport;
  }
  async taken(): Promise<void> {
    // They stay where the app wrote them until they are in the log.
  }

  async captured(): Promise<Operation[]> {
    const ops = (await this._rows.getUnsynced()).map((e) => e.op);
    // A repair is about what this device shows, and some settings are its own. What failed
    // to fill an empty account is made anew.
    const isOwn = (op: Operation): boolean =>
      op.opType === OpType.Repair ||
      op.opType === OpType.SyncImport ||
      isGenesisEntityType(op.entityType) ||
      isLocalSetting(op, this._env);
    await this._rows.forget(ops.filter(isOwn));
    return ops.filter((op) => !isOwn(op));
  }

  /**
   * The app goes on noting what a person does, and shows it. If news are coming it is only
   * written afterwards, so that nothing gets in between.
   */
  exclusive<T>(isNews: boolean, fn: () => Promise<T>): Promise<T> {
    return this._flush.flushThenRunExclusive(async () => {
      const release = isNews
        ? this._hydration.acquireApplyingRemoteOpsHold()
        : () => undefined;
      try {
        return await this._locks.request(LOCK_NAMES.TASK_ARCHIVE, () => {
          const { appState, workContext } = this._root();
          this.setState({ ...this._scratch.state, appState, workContext });
          return fn();
        });
      } finally {
        release();
        if (isNews) {
          this._hydration.startPostSyncCooldown();
          await processDeferredActions(this._env, true);
        }
      }
    });
  }

  async save(saved: Saved, why: 'queue' | 'news' | 'sent'): Promise<void> {
    if (why === 'queue') return;
    const top = this._log!.top!;
    const { queue, refused } = this._log!.saved(ME);
    const sent = queue.filter((op) => !refused?.includes(op.id));
    const result = { state: liveStateOf(top.state), archives: top.archives };
    const shown = this._withOwn(await this._repaired(result));
    if (why === 'sent') return this._rows.saveSent(saved, sent, shown);
    this._toShow = shown;
    const back = this._log!.news.find((op) => op.id === this.sentImport);
    await this._rows.saveNews(saved, this._toShow, back);
  }

  /** The app's own check. Nobody has to know of a repair: the base stays what the log says. */
  private async _repaired(shown: Shown): Promise<Shown> {
    const [archiveYoung, archiveOld] = shown.archives;
    const { repairedState, wasRepaired } = await this._validate.validateAndRepair({
      ...shown.state,
      archiveYoung,
      archiveOld,
    });
    if (!wasRepaired || !repairedState) return shown;
    const { archiveYoung: young, archiveOld: old, ...state } = repairedState as Root;
    return { state, archives: [young, old] as Archives };
  }

  /** How this device syncs is its own business. */
  private _withOwn(shown: Shown): Shown {
    const { globalConfig } = liveStateOf(this._root()) as unknown as {
      globalConfig: { sync: SyncConfig };
    };
    const { syncProvider, isEnabled, isEncryptionEnabled, syncInterval } =
      globalConfig.sync;
    const { isManualSyncOnly } = globalConfig.sync;
    return {
      ...shown,
      state: applyLocalOnlySyncSettingsToAppData(shown.state, {
        syncProvider,
        isEnabled,
        isEncryptionEnabled,
        syncInterval,
        isManualSyncOnly,
      }),
    };
  }

  private _root(): Root {
    let root: Root = {};
    this._ngrx.pipe(first()).subscribe((state) => (root = state as Root));
    return root;
  }

  /** All in one go, so that nobody can do anything in between. */
  async show(): Promise<void> {
    const root = this._root();
    const live = liveStateOf(root);
    const next = this._withUnsaved(live, this._toShow!.state as LiveState);
    // What is tracked and what is open here.
    const own = Object.fromEntries(
      LOCAL_TASK_FIELDS.map((k) => [k, (live.task as unknown as Root)[k]]),
    );
    next.task = { ...(next.task as object), ...own } as LiveState['task'];
    this.setState({ ...root, ...storeStateOf(next) });
    const { _accumulator } = this._time as unknown as {
      _accumulator: {
        getPendingEntries(): { id: string; duration: number; date: string }[];
      };
    };
    // A task that got its first subtask hands its time on, see `TaskTimeSyncService`.
    const operations = this._log!.news;
    const heirs = new Map<string, string>();
    const parts = [live, next].map((s) => (s.task as TaskState).entities);
    for (const { id, date, duration } of _accumulator.getPendingEntries()) {
      const [had, has] = parts.map((x) => x[id]?.subTaskIds ?? []);
      const outcome =
        !had.length && has.length
          ? this._time['_getFirstSubTaskOutcome'](
              bulkApplyOperations({ operations }),
              id,
              has,
            )
          : 'kept';
      if (typeof outcome === 'object') heirs.set(id, outcome.heirId);
      const taskId = heirs.get(id) ?? id;
      if (outcome !== 'dropped')
        this._scratch.applyAction(syncTimeSpent({ taskId, date, duration }));
    }
    // What was done since the news came in.
    for (const action of getDeferredActions()) this._scratch.applyAction(action);
    const { state } = this._scratch;
    const heir = heirs.get((live.task as TaskState).currentTaskId ?? '');
    if (heir)
      this.setState({
        ...state,
        tasks: { ...(state['tasks'] as object), currentTaskId: heir },
      });
    const news = followTasks(live, reuse(live, liveStateOf(this._scratch.state)));
    // It looks the deleted tasks up while they are still there.
    const noteDeleted = this._deleted.beforeRemoteApply(operations);
    if (news !== live) this._ngrx.dispatch(showNews(live, news, operations));
    noteDeleted(operations);
    this._toShow = undefined;
  }

  /** What the app only writes now and then: running work sessions and stopwatches. */
  private _withUnsaved(live: LiveState, next: LiveState): LiveState {
    const before = this._log!.before && liveStateOf(this._log!.before);
    if (!before) return { ...next };
    const [was, now, then] = [before, live, next].map(
      (s) => s.timeTracking as unknown as Sessions,
    );
    const timeTracking: Sessions = { ...then };
    for (const type of ['project', 'tag'])
      for (const [id, days] of Object.entries(now[type]))
        for (const [day, session] of Object.entries(days))
          if (JSON.stringify(session) !== JSON.stringify(was[type][id]?.[day]))
            timeTracking[type] = {
              ...timeTracking[type],
              [id]: {
                ...timeTracking[type][id],
                [day]: longest(session, timeTracking[type][id]?.[day]),
              },
            };
    const [today] = todayOf(this._root());
    const [had, has, gets] = [before, live, next].map(
      (s) => s.simpleCounter as SimpleCounterState,
    );
    const entities = { ...gets.entities };
    for (const [id, counter] of Object.entries(entities)) {
      const more =
        (has.entities[id]?.countOnDay[today] ?? 0) -
        (had.entities[id]?.countOnDay[today] ?? 0);
      if (counter?.type === SimpleCounterType.StopWatch && more > 0)
        entities[id] = {
          ...counter,
          countOnDay: {
            ...counter.countOnDay,
            [today]: (counter.countOnDay[today] ?? 0) + more,
          },
        };
    }
    return {
      ...next,
      timeTracking: timeTracking as unknown as LiveState['timeTracking'],
      simpleCounter: { ...gets, entities },
    };
  }

  async refused(_device: SimpleDevice, results: RejectedOpInfo[]): Promise<void> {
    this._refused.push(...results);
    for (const { opId, errorCode } of results)
      OpLog.err('SimpleSync: The server refused a change', { opId, errorCode });
    this._snacks.open({
      type: 'ERROR',
      msg: T.F.SYNC.S.UPLOAD_OPS_REJECTED,
      translateParams: { count: results.length },
    });
  }
}
