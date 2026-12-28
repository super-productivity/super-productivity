import { EnvironmentInjector, isSignal, ProviderToken } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { EffectsModule } from '@ngrx/effects';
import { Action, ActionReducer, MetaReducer, Store, StoreModule } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { openDB } from 'idb';
import { IDBFactory } from 'fake-indexeddb';
import {
  AsyncSubject,
  BehaviorSubject,
  firstValueFrom,
  Observable,
  of,
  ReplaySubject,
} from 'rxjs';
import { BannerService } from '../../../../core/banner/banner.service';
import { DateService } from '../../../../core/date/date.service';
import { SnackService } from '../../../../core/snack/snack.service';
import { ClientIdService } from '../../../../core/util/client-id.service';
import { SnackParams } from '../../../../core/snack/snack.model';
import { boardsFeature } from '../../../../features/boards/store/boards.reducer';
import {
  CONFIG_FEATURE_NAME,
  globalConfigReducer,
} from '../../../../features/config/store/global-config.reducer';
import { issueProvidersFeature } from '../../../../features/issue/store/issue-provider.reducer';
import {
  menuTreeFeatureKey,
  menuTreeReducer,
} from '../../../../features/menu-tree/store/menu-tree.reducer';
import {
  METRIC_FEATURE_NAME,
  metricReducer,
} from '../../../../features/metric/store/metric.reducer';
import {
  NOTE_FEATURE_NAME,
  noteReducer,
} from '../../../../features/note/store/note.reducer';
import { plannerFeature } from '../../../../features/planner/store/planner.reducer';
import {
  PROJECT_FEATURE_NAME,
  projectReducer,
} from '../../../../features/project/store/project.reducer';
import {
  REMINDER_FEATURE_NAME,
  reminderReducer,
} from '../../../../features/reminder/store/reminder.reducer';
import {
  SECTION_FEATURE_NAME,
  sectionReducer,
} from '../../../../features/section/store/section.reducer';
import {
  SIMPLE_COUNTER_FEATURE_NAME,
  simpleCounterReducer,
} from '../../../../features/simple-counter/store/simple-counter.reducer';
import { TAG_FEATURE_NAME, tagReducer } from '../../../../features/tag/store/tag.reducer';
import {
  TASK_REPEAT_CFG_FEATURE_NAME,
  taskRepeatCfgReducer,
} from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.reducer';
import {
  TASK_FEATURE_NAME,
  taskReducer,
} from '../../../../features/tasks/store/task.reducer';
import { timeTrackingFeature } from '../../../../features/time-tracking/store/time-tracking.reducer';
import { WORK_CONTEXT_FEATURE_NAME } from '../../../../features/work-context/store/work-context.selectors';
import { workContextReducer } from '../../../../features/work-context/store/work-context.reducer';
import {
  PLUGIN_METADATA_FEATURE_NAME,
  pluginMetadataReducer,
} from '../../../../plugins/store/plugin-metadata.reducer';
import {
  PLUGIN_USER_DATA_FEATURE_NAME,
  pluginUserDataReducer,
} from '../../../../plugins/store/plugin-user-data.reducer';
import { AppStateActions } from '../../../../root-store/app-state/app-state.actions';
import { appStateFeature } from '../../../../root-store/app-state/app-state.reducer';
import { META_REDUCERS } from '../../../../root-store/meta/meta-reducer-registry';
import { TaskTimeSyncService } from '../../../../features/tasks/task-time-sync.service';
import { OperationApplierService } from '../../../apply/operation-applier.service';
import { ValidateStateService } from '../../../validation/validate-state.service';
import { CURRENT_SCHEMA_VERSION } from '../../../persistence/schema-migration.service';
import { ActionType, Operation, OpType } from '../../../core/operation.types';
import { ArchiveOperationHandlerEffects } from '../../../apply/archive-operation-handler.effects';
import { ArchiveOperationHandler } from '../../../apply/archive-operation-handler.service';
import { HydrationStateService } from '../../../apply/hydration-state.service';
import {
  AppStateSnapshot,
  StateSnapshotService,
} from '../../../backup/state-snapshot.service';
import {
  clearDeferredActions,
  getDeferredActions,
  setOperationCaptureService,
} from '../../../capture/operation-capture.meta-reducer';
import { OperationCaptureService } from '../../../capture/operation-capture.service';
import { OperationLogEffects } from '../../../capture/operation-log.effects';
import {
  LocalDataConflictError,
  UnsupportedMultiEntityConflictError,
} from '../../../core/errors/sync-errors';
import { MAX_LWW_REUPLOAD_RETRIES } from '../../../core/operation-log.const';
import { PersistentAction } from '../../../core/persistent-action.interface';
import {
  DB_VERSION,
  SINGLETON_KEY,
  STORE_NAMES,
} from '../../../persistence/db-keys.const';
import { runDbUpgrade } from '../../../persistence/db-upgrade';
import { IndexedDbOpLogAdapter } from '../../../persistence/indexed-db-op-log-adapter';
import { OpLogDbAdapter } from '../../../persistence/op-log-db-adapter';
import { OP_LOG_DB_ADAPTER_FACTORY } from '../../../persistence/op-log-db-adapter.token';
import { BackupService } from '../../../backup/backup.service';
import { OperationLogCompactionService } from '../../../persistence/operation-log-compaction.service';
import { OperationLogHydratorService } from '../../../persistence/operation-log-hydrator.service';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { TabSeqFrontierService } from '../../../persistence/tab-seq-frontier.service';
import { ImmediateUploadService } from '../../../sync/immediate-upload.service';
import { OperationLogDownloadService } from '../../../sync/operation-log-download.service';
import { OperationLogSyncService } from '../../../sync/operation-log-sync.service';
import { RemoteStateRebuildService } from '../../../sync/remote-state-rebuild.service';
import { OperationWriteFlushService } from '../../../sync/operation-write-flush.service';
import { RemoteOpsProcessingService } from '../../../sync/remote-ops-processing.service';
import { RejectedOpsHandlerService } from '../../../sync/rejected-ops-handler.service';
import { ServerMigrationService } from '../../../sync/server-migration.service';
import { SyncSessionValidationService } from '../../../sync/sync-session-validation.service';
import { countTransientRejections } from '../../../sync/upload-outcome.util';
import { SyncProviderManager } from '../../../sync-providers/provider-manager.service';
import { CLIENT_ID_PROVIDER } from '../../../util/client-id.provider';
import { RepairOperationService } from '../../../validation/repair-operation.service';
import { REMOTE_APPLY_LISTENER } from '../../../apply/remote-apply-listener.token';
import { RecentlyDeletedService } from '../../../../features/tasks/recently-deleted/recently-deleted.service';
import { RepairSyncContextService } from '../../../validation/repair-sync-context.service';
import {
  FakeSuperSyncClient,
  FakeSuperSyncServer,
  FuzzUnsupportedTransportError,
} from './fake-super-sync-server';
import {
  FileTransport,
  FileTransportOptions,
  FuzzKillError,
  TransportLog,
} from './sync-fuzz-file-transport';
import { OperationSyncCapable } from '../../../sync-providers/provider.interface';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import { CellCore } from './cells-bridge';
import { Archives, SimpleLog } from '../../../../simple-sync/simple-log';

/**
 * Multi-device SuperSync harness on ONE Angular injector and ONE NgRx store.
 *
 * Real: the root store with every synced feature reducer and the registered
 * META_REDUCERS, op capture (OperationLogEffects), OperationLogStoreService,
 * the download/upload/conflict/superseded/rejected-ops services and the
 * applier. Faked: the SuperSync transport (FakeSuperSyncServer), UI
 * (snacks, dialogs, translations) and the client-id source.
 *
 * Device isolation is per-device state swapping. `as(device, fn)` swaps in,
 * before `fn`, and back out after it:
 * - the NgRx state (FUZZ_SET_STATE, handled by the outermost meta-reducer);
 * - the op-log database: every OP_LOG_DB_ADAPTER_FACTORY adapter routes to the
 *   device's own IndexedDB (ops, vector clock, state cache, archives);
 * - the client id and the device's SuperSync client (its cursor);
 * - the in-memory service state listed in DEVICE_FIELDS.
 * Every other field of an instantiated app service must be listed in
 * SHARED_FIELDS with the reason it may be shared; the harness checks this
 * after every device turn and throws on an unlisted field. The check counts
 * functions, and Observables other than the Subjects that keep a value
 * (BehaviorSubject, ReplaySubject, AsyncSubject), as stateless, so it misses
 * state held in a `shareReplay` stream or a memoizing closure. Module-level
 * state is outside that check: the capture meta-reducer's deferred-action
 * buffer is drained at every step boundary, and undo-task-delete.meta-reducer.ts
 * keeps the last local task delete for undo, which the fuzz never runs.
 *
 * Known gaps against the app (SyncWrapperService._syncBody and the effects):
 * - no provider-switch detection, lastSyncedProviderId, WebSocket or
 *   immediate upload (stubbed), and no UI sync status;
 * - the track intent copies what starting a task does (TaskInternalEffects
 *   .reopenStartedDoneTask$ and planStartedTaskForToday$) and the tick flush,
 *   as one session that no sync interrupts. So it never needs
 *   autoAddTodayTagOnTracking, which re-plans a task that a remote change
 *   unplanned mid-session (once per task in a row, by its
 *   distinctUntilChanged memory);
 * - state replacements: the force upload and the backup import run the real
 *   services, and a step answers the SYNC_IMPORT conflict dialog and the
 *   whole-dataset conflict dialog after a stop (DialogSyncConflictComponent,
 *   see _answerDataConflict; a stop left unanswered is its cancel). Not run:
 *   cancelling the SYNC_IMPORT dialog as an answer, the
 *   server-migration confirm (closed unanswered), encryption changes and
 *   password changes (they need SyncWrapperService, the provider manager and
 *   deleteAllData), and restoring a SuperSync restore point or a local
 *   auto-backup.
 */

const FUZZ_SET_STATE = '[SyncFuzz] Set device state';
/** The real one, captured before any harness spies on it. */
const getRandomValues = crypto.getRandomValues.bind(crypto);
interface SetStateAction extends Action {
  state: object;
}

const deviceStateMetaReducer: MetaReducer =
  (reducer: ActionReducer<unknown>) =>
  (state: unknown, action: Action): unknown =>
    action.type === FUZZ_SET_STATE
      ? (action as SetStateAction).state
      : reducer(state, action);

/**
 * Per-device in-memory service state. Each entry is checked on start-up, so a
 * rename in production code fails the harness instead of leaking state.
 */
const DEVICE_FIELDS: ReadonlyArray<readonly [ProviderToken<object>, readonly string[]]> =
  [
    [
      OperationLogStoreService,
      [
        '_appliedOpIdsCache',
        '_cacheLastSeq',
        '_unsyncedCache',
        '_unsyncedCacheLastSeq',
        '_vectorClockCache',
      ],
    ],
    [TabSeqFrontierService, ['_frontier', '_hasForeignWrites']],
    [
      OperationLogDownloadService,
      [
        'hasWarnedClockDrift',
        '_hasUnseenRemoteOps',
        '_undecryptableRemoteOps',
        '_lastAnnouncedCheckpointSeq',
        'forcedDownloadCheckpoint',
        'clockDriftTimeoutId',
        'clockDriftRetryServerTimestamp',
      ],
    ],
    [RejectedOpsHandlerService, ['_resolutionAttemptsByEntity']],
    [
      OperationCaptureService,
      [
        'unrecoveredPersistFailure',
        'pendingCount',
        'pendingTaskTimeEntries',
        'hasWarnedAboutPending',
      ],
    ],
    [
      OperationLogEffects,
      ['inMemoryCompactionCounter', 'compactionFailures', 'writeCount'],
    ],
    // Read by compaction; set around each hydration run.
    [HydrationStateService, ['_isHydrationFallbackActive', '_isHydrationInProgress']],
    [SyncSessionValidationService, ['_failed', '_sessionActive']],
    [RepairSyncContextService, ['_baseServerSeqStack']],
    [OperationLogHydratorService, ['_migrationRanDuringHydration']],
    // Once-per-session latches: every device is its own app session.
    [RepairOperationService, ['_hasShownRepairSnackThisSession']],
    [RemoteStateRebuildService, ['_hasWarnedRebuildVersionBlockThisSession']],
    [
      RemoteOpsProcessingService,
      ['_hasWarnedVersionBlockThisSession', '_hasWarnedMigrationFailureThisSession'],
    ],
    [ServerMigrationService, ['_validationFailureNotified']],
  ];

const ROUTED =
  'the routed op-log adapter: every call reaches the current device database';
const SYNC_WINDOW =
  'the sync window gates selector-based feature effects, which the harness does not register';
const APPLY_WINDOW =
  'the remote-apply window, which _settle checks is closed at every step boundary';
const CONSTANT = 'a constant';
const TRASH = 'the write-only device-local Recently deleted trash';
const STORE_SIGNAL =
  'a selector signal over the one Store, whose state is swapped per device';

/**
 * In-memory service state that devices share on purpose, by class name and
 * field, with the reason (SHARED_CLASSES: every field of a class). Injected
 * services, functions and streams that keep no value (Observable, Subject)
 * need no entry; signals, BehaviorSubjects and plain values do.
 */
const SHARED_FIELDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  OperationLogStoreService: { _adapter: ROUTED, _db: ROUTED, _initPromise: ROUTED },
  ArchiveStoreService: { _adapter: ROUTED, _db: ROUTED, _initPromise: ROUTED },
  // The Recently deleted trash is device-local and write-only here: no reducer,
  // sync path or oracle reads it, so devices sharing it changes nothing compared.
  RecentlyDeletedService: {
    _queue: TRASH,
    _isPurgedThisSession: TRASH,
    _taskEntities: STORE_SIGNAL,
    _projectState: STORE_SIGNAL,
  },
  RecentlyDeletedStoreService: { _dbPromise: TRASH },
  OperationLogEffects: {
    isHandlingQuotaExceeded:
      'set only on a storage-quota error, which the fuzz never hits',
    lastStorageQuotaSnackAt:
      'set only on a storage-quota error, which the fuzz never hits',
    STORAGE_QUOTA_SNACK_DEDUPE_MS: CONSTANT,
    hasWarnedStorageOff:
      'set only when the indexedDB global is missing (#11994), which the fuzz never hits',
    _deferredProcessingChain: 'settled at every step boundary: _settle drains it',
  },
  StorageQuotaNoticeService: {
    _lastShownAt: 'set only on a server storage-quota error, which the fuzz never hits',
  },
  ArchiveOperationHandler: {
    _localQueue:
      'settled at every step boundary: _settle waits for every queued local operation',
  },
  OperationCaptureService: { PENDING_WARNING_THRESHOLD: CONSTANT },
  OperationLogMigrationService: { completionDisplayMs: CONSTANT },
  OperationWriteFlushService: {
    MAX_WAIT_TIME: CONSTANT,
    MAX_CUTOFF_ATTEMPTS: CONSTANT,
    POLL_INTERVAL: CONSTANT,
  },
  HydrationStateService: {
    _isApplyingRemoteOps: APPLY_WINDOW,
    _isDirectApplyActive: APPLY_WINDOW,
    _applyingRemoteOpsHoldCount: APPLY_WINDOW,
    _isInPostSyncCooldown: SYNC_WINDOW,
    _isSyncWindowOpen: SYNC_WINDOW,
    _cooldownTimer: SYNC_WINDOW,
    _syncWindowFailsafeTimer: SYNC_WINDOW,
    isInSyncWindow: SYNC_WINDOW,
  },
  LockService: {
    _fallbackLocks: 'unused where Web Locks exist; no lock outlives a step',
    _hasWarnedAboutMissingLocks: 'a log-only warn-once flag',
  },
  TaskTimeSyncService: {
    _accumulator:
      'filled only by TaskService ticks; the track intent dispatches the flush itself',
    _currentTask: STORE_SIGNAL,
    _taskEntities: STORE_SIGNAL,
    // taskChange$ is cold: only TaskService subscribes, and this harness
    // does not instantiate it. Its pairwise history never spans device swaps.
  },
  LegacyPfDbService: { _tabId: 'the identity of the one browser tab' },
  BackupService: {
    _protectedBackupId:
      'set only inside restoreImportBackupById, which the fuzz never runs',
  },
  DateService: {
    startOfNextDayDiff: 'from the start-of-day setting, which the fuzz keeps',
  },
};

/** App services whose whole in-memory state devices share on purpose, with the reason. */
const SHARED_CLASSES: Readonly<Record<string, string>> = {
  SuperSyncStatusService: 'a UI indicator the sync path only writes to',
  SyncCatchUpProgressService: 'a UI indicator the sync path only writes to',
  ImexViewService:
    'the data-import flag, set only while a backup import runs in one step',
  UserInputWaitStateService: 'set while a dialog waits; recorded dialogs close at once',
  GlobalConfigService: 'derived from the global config, which the fuzz never edits',
  LanguageService: 'the UI language, which the fuzz never changes',
  DateTimeFormatService: 'the UI locale, which the fuzz never changes',
};

/** Angular, NgRx and test-bed classes: framework machinery, or the store that FUZZ_SET_STATE swaps. */
const FRAMEWORK_CLASSES: ReadonlySet<string> = new Set([
  'ActionsSubject',
  'Actions',
  'AfterRenderManager',
  'ApplicationInitStatus',
  'ApplicationModule',
  'ApplicationRef',
  'BrowserDynamicTestingModule',
  'BrowserModule',
  'BrowserTestingModule',
  'ChangeDetectionSchedulerImpl',
  'CommonModule',
  'ComponentFactoryResolver',
  'DomEventsPlugin',
  'DomRendererFactory2',
  'DynamicTestModule',
  'EffectSources',
  'EffectsFeatureModule',
  'EffectsRootModule',
  'EffectsRunner',
  'ErrorHandler',
  'EventManager',
  'KeyEventsPlugin',
  'NgModuleRef',
  'NoopNgZone',
  'PendingTasksInternal',
  'R3Injector',
  'ReducerManager',
  'RootScopeModule',
  'ScannedActionsSubject',
  'SharedStylesHost',
  'State',
  'Store',
  'StoreFeatureModule',
  'StoreRootModule',
  'TestBedApplicationErrorHandler',
  'ZoneAwareEffectScheduler',
]);

/** True for a value no device owns: a function, or a stream that retains nothing. */
const isStateless = (value: unknown): boolean =>
  (typeof value === 'function' && !isSignal(value)) ||
  (value instanceof Observable &&
    !(
      value instanceof BehaviorSubject ||
      value instanceof ReplaySubject ||
      value instanceof AsyncSubject
    ));

type FieldValues = Map<object, Record<string, unknown>>;

const fieldsOf = (instance: object): Record<string, unknown> =>
  instance as unknown as Record<string, unknown>;

export interface FuzzDevice {
  readonly name: string;
  /**
   * `fuzzDev<name>` until a backup import or clean slate rotates it: then
   * the id OperationLogStoreService.runDestructiveStateReplacement wrote to
   * the device's database, re-read after the store clears the id cache.
   */
  clientId: string;
  clientIdStale?: boolean;
  /** Replaced when a killed device restarts with its adapter state reloaded. */
  client: OperationSyncCapable;
  readonly db: IndexedDbOpLogAdapter;
  state: object;
  fields?: FieldValues;
}

export type FuzzEventKind =
  | 'stop' // UnsupportedMultiEntityConflictError (SYNC_MULTI_ENTITY_UNSUPPORTED)
  | 'sync-error'
  | 'sync-halted'
  | 'full-state' // a full-state upload was deferred, or needed an unmodeled transport
  | 'validation'
  | 'permanent-rejection'
  | 'lww-retries-exhausted'
  | 'dialog'
  | 'import-dialog' // the SYNC_IMPORT conflict dialog, answered by the step (`k`)
  | 'data-conflict' // a local data conflict whose dialog the step answers: counted, not a failure
  | 'stop-dialog' // the whole-dataset dialog after a `stop` or a `data-conflict`, answered by the step (`k`)
  | 'error-snack'
  | 'dev-error';

export interface FuzzEvent {
  step: number;
  device: string;
  kind: FuzzEventKind;
  detail: string;
}

/** Deterministic wall clock: each step starts a minute after the previous one. */
class FuzzClock {
  private _stepBase: number;
  private _offset = 0;
  constructor(start: number) {
    this._stepBase = start;
  }
  /** Regular-day benchmark: how far the active device's own clock is ahead. */
  error = 0;
  /** Experiment: an op of the simple log is replayed at its own time. */
  fixed?: number;
  now(): number {
    return this.fixed ?? this.trueNow() + this.error;
  }
  trueNow(): number {
    return this._stepBase + this._offset++;
  }
  nextStep(): void {
    this._stepBase += 60_000;
    this._offset = 0;
  }
  /** Regular-day benchmark: the script names the time. */
  set(time: number): void {
    this._stepBase = Math.max(time, this._stepBase + this._offset);
    this._offset = 0;
  }
}

/**
 * A class's source name. The esbuild test bundle renames classes it hoists or
 * dedupes (`_State`, `LockService2`), which `name` would otherwise report; a
 * name the tables above list (`DomRendererFactory2`) is kept as is.
 */
const sourceClassName = (name: string): string => {
  const bare = name.replace(/^_/, '');
  const isListed =
    FRAMEWORK_CLASSES.has(bare) || bare in SHARED_CLASSES || bare in SHARED_FIELDS;
  return isListed ? bare : bare.replace(/\d+$/, '');
};

/** A dialog stub: records every dialog and closes it with `onOpen`'s answer. */
const recordingDialog = (onOpen: (name: string) => unknown): Partial<MatDialog> => ({
  open: ((component: { name?: string }) => {
    const answer = onOpen(component?.name ? sourceClassName(component.name) : 'dialog');
    return { afterClosed: () => of(answer), close: () => undefined };
  }) as unknown as MatDialog['open'],
  openDialogs: [],
});

/**
 * The replacing answers of DialogSyncImportConflictComponent
 * (SyncImportConflictResolution) and of DialogSyncConflictComponent after a
 * stop (ConflictResolutionResult); both dialogs use the same two.
 */
export type ImportDialogAnswer = 'USE_LOCAL' | 'USE_REMOTE';

export class SyncFuzzHarness {
  /** Bumped by every new harness: an older one must no longer touch TestBed. */
  private static _generation = 0;
  private readonly _generation = ++SyncFuzzHarness._generation;
  readonly server: FakeSuperSyncServer;
  /** Set for a run that syncs through the file-based adapter instead of `server`. */
  readonly fileTransport?: FileTransport;
  readonly devices: FuzzDevice[] = [];
  readonly events: FuzzEvent[] = [];
  /**
   * Backup files the user exported (FileImexComponent.downloadBackup), by
   * label; any device can import one.
   */
  readonly backups = new Map<
    string,
    Parameters<BackupService['importCompleteBackup']>[0]
  >();
  /**
   * The user's answer to the SYNC_IMPORT conflict dialog while it is set.
   * Unset, the dialog closes like any other: CANCEL, recorded as `dialog`.
   */
  importDialogAnswer?: ImportDialogAnswer;
  /**
   * The user's answer to the whole-dataset conflict dialog
   * (DialogSyncConflictComponent) after a multi-entity stop or a local data
   * conflict, while it is set. Unset, the stop or the conflict's sync error
   * is all that happens, as before the dialog was modeled.
   */
  stopDialogAnswer?: ImportDialogAnswer;
  /**
   * The ops a USE_REMOTE answer discarded, in either dialog: the device's
   * unsynced ops right before each successful rebuild
   * (OperationLogSyncService.forceDownloadRemoteState), by client id and own
   * vector-clock counter. The runner reads and clears it after every sync.
   */
  useRemoteDiscards?: { clientId: string; counter: number }[];
  step = 0;
  private _current?: FuzzDevice;
  private readonly _clock: FuzzClock;
  private _pristineState!: object;
  private _pristineFields!: FieldValues;
  private readonly _deviceFieldNames = new Map<object, ReadonlySet<string>>();

  /** The ops on the wire of whichever transport the run uses. */
  get wire(): TransportLog {
    return this.fileTransport?.log ?? this.server;
  }

  private constructor(fileTransport?: FileTransportOptions) {
    if (fileTransport) this.fileTransport = new FileTransport(fileTransport);
    // Local noon of the real day: a run never crosses midnight, in any time
    // zone, and its "today" matches `new Date()` in app code.
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    this._clock = new FuzzClock(noon.getTime());
    (jasmine.isSpy(Date.now)
      ? (Date.now as jasmine.Spy)
      : spyOn(Date, 'now')
    ).and.callFake(() => this._clock.now());
    this.server = new FakeSuperSyncServer(() => this._clock.trueNow());
    (jasmine.isSpy(crypto.getRandomValues)
      ? (crypto.getRandomValues as jasmine.Spy)
      : spyOn(crypto, 'getRandomValues')
    ).and.callFake((array: Uint8Array<ArrayBuffer>) => {
      const random = this._seededRandom;
      if (!random || !(array instanceof Uint8Array)) return getRandomValues(array);
      for (let i = 0; i < array.length; i++) array[i] = Math.floor(random() * 256);
      return array;
    });
  }

  private _seededRandom?: () => number;

  /**
   * Runs `fn` with crypto.getRandomValues seeded from `seed`. A backup import
   * mints the device's new client id from it (generateClientId), and conflict
   * ties compare client ids, so a replayed trace must mint the same one.
   */
  async withSeededRandom<T>(seed: string, fn: () => Promise<T>): Promise<T> {
    let hash = 0;
    for (const char of seed) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
    let a = hash;
    this._seededRandom = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
      return await fn();
    } finally {
      this._seededRandom = undefined;
    }
  }

  /** Restores the global confirm() default of src/test.ts. */
  static dispose(): void {
    (window.confirm as jasmine.Spy).and.returnValue(true);
  }

  /** Configures TestBed; call from an `it`/`beforeEach` with a fresh module. */
  cells?: CellCore;
  /** Experiment: the op log without conflict handling, on the devices `isIn` names. */
  simple?: SimpleLog;

  useSimpleLog(rules: ReadonlySet<string>, isIn: (device: string) => boolean): void {
    const none = {
      task: { ids: [], entities: {} },
      timeTracking: { project: {}, tag: {} },
      lastTimeTrackingFlush: 0,
    };
    if (this.fileTransport) {
      const { provider } = this.fileTransport;
      provider.uploadFile = this._canHang(
        provider.uploadFile.bind(provider),
        (path) => !path.endsWith('.bak'),
      );
    }
    this.simple = new SimpleLog(
      {
        state: () => this.state(),
        setState: (state) =>
          TestBed.inject(Store).dispatch({ type: FUZZ_SET_STATE, state }),
        archives: async () => {
          const db = TestBed.inject(ArchiveDbAdapter);
          return [
            (await db.loadArchiveYoung()) ?? structuredClone(none),
            (await db.loadArchiveOld()) ?? structuredClone(none),
          ] as Archives;
        },
        setArchives: (archives) =>
          TestBed.inject(ArchiveDbAdapter).saveArchivesAtomic(
            ...structuredClone(archives),
          ),
        apply: async (op) => {
          const { failedOp } = await TestBed.inject(
            OperationApplierService,
          ).applyOperations([op]);
          if (failedOp)
            throw new Error(`could not write the archive for ${op.actionType}`);
        },
        captured: async () =>
          (await TestBed.inject(OperationLogStoreService).getUnsynced()).map((e) => e.op),
        taken: async (ops) => {
          const store = TestBed.inject(OperationLogStoreService);
          const ids = new Set(ops.map((op) => op.id));
          const rows = await store.getUnsynced();
          await store.markSynced(rows.filter((e) => ids.has(e.op.id)).map((e) => e.seq));
        },
        allowsNews: async () => undefined,
        sending: async () => undefined,
        sentAs: () => ({}),
        failed: async () => undefined,
        exclusive: (_isNews, fn) => fn(),
        save: async () => undefined,
        // Shown at the end of the sync: the store is where the log works.
        show: async () => undefined,
        shortClock: (clock) =>
          TestBed.inject(OperationLogStoreService).pruneClockForStorage(clock),
        refused: async (_device, results) => {
          for (const r of results)
            this.record(
              this._current!,
              'permanent-rejection',
              `refused ${r.errorCode}: ${r.error}`,
            );
        },
        at: (place) => this._at(place),
        atTime: async (time, fn) => {
          this._clock.fixed = time;
          try {
            return await fn();
          } finally {
            this._clock.fixed = undefined;
          }
        },
      },
      this._pristineState as Record<string, unknown>,
      [none, none] as never,
      rules,
      isIn,
    );
  }

  /**
   * What a person sees: the base, own unsent changes, and time that is not an op yet. The
   * app's own check and repair are for this only. The base keeps what the log gives, so
   * nobody has to send a repair, and equal bases look equal.
   */
  private async _showSimple(device: FuzzDevice): Promise<void> {
    const rows = await TestBed.inject(OperationLogStoreService).getUnsynced();
    await this.simple!.withQueue(
      device.name,
      rows.map((e) => e.op),
    );
    const shown = await TestBed.inject(StateSnapshotService).getStateSnapshotAsync();
    const { repairedState, wasRepaired } = await TestBed.inject(
      ValidateStateService,
    ).validateAndRepair(shown as unknown as Record<string, unknown>);
    const show = (op: Partial<Operation>): Promise<unknown> =>
      TestBed.inject(OperationApplierService).applyOperations([
        {
          clientId: 'shown',
          vectorClock: {},
          timestamp: Date.now(),
          schemaVersion: CURRENT_SCHEMA_VERSION,
          ...op,
        } as Operation,
      ]);
    if (wasRepaired && repairedState)
      await show({
        id: 'repaired',
        actionType: ActionType.LOAD_ALL_DATA,
        opType: OpType.BackupImport,
        entityType: 'ALL',
        payload: { appDataComplete: repairedState },
      });
    const { _accumulator } = TestBed.inject(TaskTimeSyncService) as unknown as {
      _accumulator: {
        getPendingEntries(): { id: string; duration: number; date: string }[];
      };
    };
    for (const { id, date, duration } of _accumulator.getPendingEntries())
      await show({
        id: 'unflushed',
        actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
        opType: OpType.Update,
        entityType: 'TASK',
        entityId: id,
        payload: { actionPayload: { taskId: id, date, duration }, entityChanges: [] },
      });
  }

  /**
   * Experiment, what goes wrong in the next sync of a device on the simple log.
   * close: the app is closed at the n-th place where that matters.
   * lost: the server has the upload, but its answer never arrives.
   * late: the upload hangs, and arrives right before the next one of another device.
   */
  fault?: { kind: 'close' | 'lost' | 'late'; left: number };
  readonly faults: Record<string, number> = {};
  private _late?: { device: string; send: () => Promise<unknown> };
  private _isFaulty = false;

  private async _at(place: string): Promise<void> {
    const { fault } = this;
    if (place === 'upload' && this._late && this._late.device !== this._current!.name) {
      const { send } = this._late;
      this._late = undefined;
      const arrived = await send().then(
        () => 'arrived late',
        () => 'arrived too late',
      );
      this.faults[arrived] = (this.faults[arrived] ?? 0) + 1;
    }
    if (!fault || fault.kind === 'late') return;
    if (fault.kind === 'lost' ? place !== 'answer' : --fault.left > 0) return;
    this._fail(`${fault.kind} at ${place}`);
  }
  private _fail(what: string): never {
    this.fault = undefined;
    this.faults[what] = (this.faults[what] ?? 0) + 1;
    throw new FuzzKillError(what);
  }
  /** Holds back an upload if this sync is meant to hang there. */
  private _canHang<A extends unknown[], T>(
    send: (...args: A) => Promise<T>,
    isUpload: (...args: A) => boolean,
  ): (...args: A) => Promise<T> {
    return async (...args) => {
      if (this.fault?.kind !== 'late' || !isUpload(...args)) return send(...args);
      const sent = args.map((a) => (typeof a === 'object' ? structuredClone(a) : a)) as A;
      this._late = { device: this._current!.name, send: () => send(...sent) };
      return this._fail('late');
    };
  }

  /**
   * The same three faults for a device on today's sync. `close` counts durable writes
   * here: read-write transactions and uploads, an upload before and after it landed.
   */
  private async _withFault(device: FuzzDevice, sync: () => Promise<void>): Promise<void> {
    const { fault } = this;
    this.fault = undefined;
    const transport = this.fileTransport;
    type Upload = (...args: unknown[]) => Promise<unknown>;
    const target = (transport?.provider ?? device.client) as unknown as Record<
      string,
      Upload
    >;
    const method = transport ? 'uploadFile' : 'uploadOps';
    const upload = target[method];
    const eventCount = this.events.length;
    let left = fault?.kind === 'close' ? fault.left : Infinity;
    let what = '';
    const fail = (message: string): never => {
      what = message;
      throw new FuzzKillError(message);
    };
    const gate = (): void => void (--left <= 0 && fail('today closed'));
    target[method] = async (...args) => {
      if (String(args[0]).endsWith('.bak')) return upload.apply(target, args);
      if (this._late && this._late.device !== device.name) {
        const { send } = this._late;
        this._late = undefined;
        await send().catch(() => undefined);
      }
      if (fault?.kind === 'late' && !what) {
        const sent = structuredClone(args);
        this._late = { device: device.name, send: () => upload.apply(target, sent) };
        fail('today late');
      }
      gate();
      const answer = await upload.apply(target, args);
      if (fault?.kind === 'lost' && !what) fail('today lost');
      gate();
      return answer;
    };
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase['transaction']>
    ): IDBTransaction {
      if (args[1] === 'readwrite') gate();
      return transaction.apply(this, args);
    };
    try {
      await sync();
    } finally {
      IDBDatabase.prototype.transaction = transaction;
      target[method] = upload;
    }
    if (!what) return;
    this.faults[what] = (this.faults[what] ?? 0) + 1;
    // Only what the fault itself caused: a network error is no failure of the sync.
    const kept = this.events.slice(eventCount).filter((e) => e.kind !== 'sync-error');
    this.events.length = eventCount;
    this.events.push(...kept);
    if (fault?.kind !== 'close') return;
    if (transport) device.client = transport.reloadClient(device.client);
    await this.restart(device);
  }

  static async create(
    fileTransport?: FileTransportOptions,
    cells?: CellCore,
  ): Promise<SyncFuzzHarness> {
    const harness = new SyncFuzzHarness(fileTransport);
    harness.cells = cells;
    harness._configure();
    await harness._init();
    return harness;
  }

  get current(): FuzzDevice | undefined {
    return this._current;
  }

  tick(): void {
    this.step++;
    this._clock.nextStep();
  }

  setTime(time: number, clockError = 0): void {
    this.step++;
    this._clock.set(time);
    this._clock.error = clockError;
  }

  /** A cold start on `todayStr`: the app reads the day before it loads its data. */
  setPristineToday(todayStr: string): void {
    const state = this._pristineState as { appState: object };
    this._pristineState = { ...state, appState: { ...state.appState, todayStr } };
  }

  record(device: FuzzDevice | undefined, kind: FuzzEventKind, detail: string): void {
    this.events.push({ step: this.step, device: device?.name ?? '-', kind, detail });
  }

  private _configure(): void {
    // A spec may run several traces (shrinking): start from a fresh module and
    // isolate this harness' databases from any earlier harness.
    TestBed.resetTestingModule();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: new IDBFactory(),
      configurable: true,
      writable: true,
    });
    clearDeferredActions();
    const routed = (): OpLogDbAdapter => {
      if (!this._current) throw new Error('SyncFuzz: op-log access outside a device');
      return this._current.db;
    };
    // The services still open their own SUP_OPS connection; it is ignored.
    const routingAdapter = new Proxy({} as OpLogDbAdapter, {
      get: (_target, prop) =>
        prop === 'adoptConnection' || prop === 'close'
          ? () => undefined
          : (...args: unknown[]) => {
              const target = routed() as unknown as Record<
                string | symbol,
                (...a: unknown[]) => unknown
              >;
              return target[prop](...args);
            },
    });
    const clientId = async (): Promise<string> => {
      const device = this._device();
      if (device.clientIdStale) {
        const stored = await device.db.get<string>(STORE_NAMES.CLIENT_ID, SINGLETON_KEY);
        device.clientId = stored ?? device.clientId;
        device.clientIdStale = false;
      }
      return device.clientId;
    };
    const clientIds = {
      loadClientId: clientId,
      getOrGenerateClientId: clientId,
      clearCache: () => {
        this._device().clientIdStale = true;
      },
    };
    const onDialog = (name: string): unknown => {
      const answer = this.importDialogAnswer;
      if (name === 'DialogSyncImportConflictComponent' && answer) {
        this.record(this._current, 'import-dialog', answer);
        return answer;
      }
      this.record(this._current, 'dialog', `MatDialog.open(${name})`);
      return undefined;
    };
    TestBed.configureTestingModule({
      imports: [
        StoreModule.forRoot(undefined, {
          metaReducers: [deviceStateMetaReducer, ...META_REDUCERS],
        }),
        StoreModule.forFeature(appStateFeature),
        StoreModule.forFeature(CONFIG_FEATURE_NAME, globalConfigReducer),
        StoreModule.forFeature(issueProvidersFeature),
        StoreModule.forFeature(METRIC_FEATURE_NAME, metricReducer),
        StoreModule.forFeature(NOTE_FEATURE_NAME, noteReducer),
        StoreModule.forFeature(PROJECT_FEATURE_NAME, projectReducer),
        StoreModule.forFeature(menuTreeFeatureKey, menuTreeReducer),
        StoreModule.forFeature(SIMPLE_COUNTER_FEATURE_NAME, simpleCounterReducer),
        StoreModule.forFeature(SECTION_FEATURE_NAME, sectionReducer),
        StoreModule.forFeature(TAG_FEATURE_NAME, tagReducer),
        StoreModule.forFeature(TASK_REPEAT_CFG_FEATURE_NAME, taskRepeatCfgReducer),
        StoreModule.forFeature(TASK_FEATURE_NAME, taskReducer),
        StoreModule.forFeature(WORK_CONTEXT_FEATURE_NAME, workContextReducer),
        StoreModule.forFeature(boardsFeature),
        StoreModule.forFeature(timeTrackingFeature),
        StoreModule.forFeature(plannerFeature),
        StoreModule.forFeature(PLUGIN_USER_DATA_FEATURE_NAME, pluginUserDataReducer),
        StoreModule.forFeature(PLUGIN_METADATA_FEATURE_NAME, pluginMetadataReducer),
        StoreModule.forFeature(REMINDER_FEATURE_NAME, reminderReducer),
        EffectsModule.forRoot([]),
        EffectsModule.forFeature([OperationLogEffects, ArchiveOperationHandlerEffects]),
      ],
      providers: [
        { provide: OP_LOG_DB_ADAPTER_FACTORY, useValue: () => routingAdapter },
        { provide: CLIENT_ID_PROVIDER, useValue: clientIds },
        // As in main.ts, so remote applies also run the trash's hook.
        { provide: REMOTE_APPLY_LISTENER, useExisting: RecentlyDeletedService },
        { provide: ClientIdService, useValue: clientIds },
        { provide: ImmediateUploadService, useValue: { trigger: () => undefined } },
        {
          provide: SyncProviderManager,
          useValue: {
            syncEpoch: 0,
            configEpoch: 0,
            isSyncInProgress: false,
            assertSyncEpochUnchanged: () => undefined,
            setSyncStatus: () => undefined,
            bumpSyncEpoch: () => undefined,
          },
        },
        {
          provide: SnackService,
          useValue: {
            open: (params: SnackParams | string) => {
              if (typeof params !== 'string' && params.type === 'ERROR') {
                this.record(this._current, 'error-snack', String(params.msg));
              }
            },
            hasPendingPersistentAction: () => false,
            close: () => undefined,
          },
        },
        { provide: BannerService, useValue: { open: () => undefined } },
        { provide: MatDialog, useValue: recordingDialog(onDialog) },
        {
          provide: TranslateService,
          useValue: {
            instant: (key: string) => key,
            get: (key: string) => of(key),
            stream: (key: string) => of(key),
          },
        },
      ],
    });
  }

  private async _init(): Promise<void> {
    setOperationCaptureService(TestBed.inject(OperationCaptureService));
    // Effects subscribe when the store is created.
    TestBed.inject(OperationLogEffects);
    // Local archive writes (ArchiveOperationHandlerEffects) and triggered or
    // post-hydration compaction run detached from their caller; a step must
    // not end, and the device swap out, before they wrote to this device's
    // database.
    this._trackInFlight(TestBed.inject(ArchiveOperationHandler), 'handleOperation');
    // A queued local archive write is in flight from the moment it is queued,
    // not only once it starts.
    this._trackInFlight(TestBed.inject(ArchiveOperationHandler), 'enqueueLocalOperation');
    this._trackInFlight(TestBed.inject(OperationLogCompactionService), 'compact');
    this._trackInFlight(
      TestBed.inject(OperationLogCompactionService),
      'compactIfBloated',
    );
    this._recordUseRemoteDiscards();
    // Every device starts on the fuzz day, as setStartOfNextDayDiffOnLoad
    // sets it after loadAllData; the store's initial todayStr is the real
    // date when the bundle loaded.
    const dates = TestBed.inject(DateService);
    TestBed.inject(Store).dispatch(
      AppStateActions.setTodayString({
        todayStr: dates.todayStr(),
        startOfNextDayDiffMs: dates.getStartOfNextDayDiffMs(),
      }),
    );
    this._pristineState = await firstValueFrom(TestBed.inject(Store));
    this._pristineFields = new Map();
    for (const [token, names] of DEVICE_FIELDS) {
      const instance = TestBed.inject(token);
      const values: Record<string, unknown> = {};
      for (const name of names) {
        if (!(name in instance)) {
          throw new Error(
            `SyncFuzz: ${sourceClassName(instance.constructor.name)}.${name} is gone`,
          );
        }
        values[name] = structuredClone(fieldsOf(instance)[name]);
      }
      this._pristineFields.set(instance, values);
      this._deviceFieldNames.set(instance, new Set(names));
    }
    this._checkServiceFields();
    // devError() confirms before throwing; answer "no" as production builds do
    // and record it. Every other confirm is the fresh-client prompt: accept.
    (window.confirm as jasmine.Spy).and.callFake((message?: string) => {
      if (message?.startsWith('Throw an error for error?')) {
        this.record(this._current, 'dev-error', message.slice(0, 300));
        return false;
      }
      return true;
    });
  }

  private _device(): FuzzDevice {
    if (!this._current) throw new Error('SyncFuzz: no device swapped in');
    return this._current;
  }

  async addDevice(name: string): Promise<FuzzDevice> {
    const connection = await openDB(`SUP_OPS_FUZZ_${name}`, DB_VERSION, {
      upgrade: (db, oldVersion, _newVersion, transaction) =>
        runDbUpgrade(db, oldVersion, transaction),
    });
    const db = new IndexedDbOpLogAdapter();
    db.adoptConnection(connection);
    const device: FuzzDevice = {
      name,
      clientId: `fuzzDev${name}`,
      client: this.fileTransport
        ? this.fileTransport.createClient(TestBed.inject(EnvironmentInjector))
        : new FakeSuperSyncClient(this.server),
      db,
      state: this._pristineState,
    };
    if (this.simple && !this.fileTransport) {
      const { uploadOps } = device.client;
      const snapshot = device.client.uploadSnapshot.bind(device.client);
      const isAlways = this.simple.rules.has('-alone');
      device.client.uploadSnapshot = async (...args) => {
        const ifSeq = (args as unknown[])[11];
        return ifSeq === undefined || ifSeq === this.server.latestSeq
          ? snapshot(...args)
          : { accepted: false, error: 'news', errorCode: 'INTERNAL_ERROR' };
      };
      device.client.uploadOps = this._canHang(
        // The one small addition to the server that the simple log wants: an upload only
        // counts if nothing has arrived since `seq`. Files work like that already.
        async (ops, clientId, seq) =>
          isAlways || !this.simple!.has(name) || seq === this.server.latestSeq
            ? uploadOps.call(device.client, ops, clientId, seq)
            : {
                results: ops.map(({ id }) => ({
                  opId: id,
                  accepted: false,
                  errorCode: 'CONFLICT_CONCURRENT',
                })),
                latestSeq: this.server.latestSeq,
              },
        (ops) => ops.length > 0,
      );
    }
    this.devices.push(device);
    if (this.cells) {
      await this.as(device, async () =>
        this.cells!.adoptDefaults(
          device.name,
          await TestBed.inject(StateSnapshotService).getStateSnapshotAsync(),
        ),
      );
    }
    return device;
  }

  /** Runs `fn` as `device`: swap in, run, let capture settle, swap out. */
  async as<T>(device: FuzzDevice, fn: () => Promise<T>): Promise<T> {
    this._assertLive();
    if (this._current) {
      throw new Error(`SyncFuzz: ${device.name} while ${this._current.name} is active`);
    }
    this._current = device;
    TestBed.inject(Store).dispatch({ type: FUZZ_SET_STATE, state: device.state });
    this._restoreFields(device.fields);
    try {
      return await fn();
    } finally {
      await this._settle();
      device.state = await firstValueFrom(TestBed.inject(Store));
      device.fields = this._saveFields();
      this._current = undefined;
      this._checkServiceFields();
    }
  }

  /**
   * A spec that timed out can leave its harness running while the next spec
   * builds a new one on the shared TestBed; stop the old one at its next step.
   */
  private _assertLive(): void {
    if (this._generation !== SyncFuzzHarness._generation) {
      throw new Error(
        'SyncFuzz: a stale harness (its spec probably timed out) tried to drive ' +
          'the TestBed of a newer harness',
      );
    }
  }

  /**
   * Fails on in-memory state of an instantiated app service that is neither
   * swapped per device (DEVICE_FIELDS) nor shared on purpose (SHARED_FIELDS),
   * so a new service field cannot leak between devices unnoticed.
   */
  private _checkServiceFields(): void {
    const injector = TestBed.inject(EnvironmentInjector) as unknown as {
      records: Map<unknown, { value: unknown } | null | undefined>;
    };
    const values = [...injector.records.values()].map((record) => record?.value);
    const injected = new Set(
      values.filter(
        (value) =>
          (typeof value === 'object' && value !== null) || typeof value === 'function',
      ),
    );
    const unlisted: string[] = [];
    for (const instance of values) {
      if (!instance || typeof instance !== 'object' || Array.isArray(instance)) continue;
      const rawName = instance.constructor?.name;
      const name = rawName && sourceClassName(rawName);
      if (!name || name === 'Object' || FRAMEWORK_CLASSES.has(name)) continue;
      if (SHARED_CLASSES[name]) continue;
      const device = this._deviceFieldNames.get(instance);
      const shared = SHARED_FIELDS[name];
      for (const [field, value] of Object.entries(instance)) {
        if (device?.has(field) || shared?.[field]) continue;
        if (injected.has(value) || isStateless(value)) continue;
        unlisted.push(`${name}.${field}`);
      }
    }
    if (unlisted.length > 0) {
      throw new Error(
        'SyncFuzz: service state that is neither per device (DEVICE_FIELDS) nor ' +
          `shared on purpose (SHARED_FIELDS): ${unlisted.join(', ')}`,
      );
    }
  }

  /**
   * Restarts the device like an app reload: an empty store and pristine
   * in-memory service state, then the real startup hydration from the
   * device's database (OperationLogHydratorService.hydrateStore).
   */
  async restart(device: FuzzDevice): Promise<void> {
    device.state = this._pristineState;
    device.fields = undefined;
    if (this.cells) {
      this.cells.reload(device.name);
      await this.as(device, () => this._showCells(device));
      return;
    }
    if (this.simple?.has(device.name)) {
      await this.as(device, () => this._showSimple(device));
      return;
    }
    await this.as(device, () =>
      TestBed.inject(OperationLogHydratorService).hydrateStore(),
    );
  }

  /**
   * Syncs `device` (file transport only) and kills the app before the
   * `atWrite`-th durable write of that sync: that write and every later one
   * fails. Durable writes are read-write database transactions, the adapter's
   * cursor state and remote uploads; an upload counts twice, so a kill can
   * fall between its landing and the response. A killed device restarts from
   * what was durable, with the adapter's persisted state reloaded, and the
   * events of the killed sync are dropped (a dead app shows nothing).
   * Returns whether the sync got as far as that write.
   */
  async syncKilled(device: FuzzDevice, atWrite: number): Promise<boolean> {
    const transport = this.fileTransport;
    if (!transport) throw new Error('SyncFuzz: a kill needs the file transport');
    const eventCount = this.events.length;
    let writes = 0;
    const gate = (): void => {
      if (++writes >= atWrite) throw new FuzzKillError('killed mid-sync');
    };
    const openTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase['transaction']>
    ): IDBTransaction {
      if (args[1] === 'readwrite') gate();
      return openTransaction.apply(this, args);
    };
    transport.writeGate = gate;
    transport.hasLanded = false;
    try {
      await this.sync(device);
    } finally {
      IDBDatabase.prototype.transaction = openTransaction;
      transport.writeGate = undefined;
    }
    const isKilled = writes >= atWrite;
    if (isKilled) {
      // A dead process reports no error, but a dialog it answered was answered.
      const kept = this.events.slice(eventCount).filter((e) => e.kind !== 'sync-error');
      this.events.length = eventCount;
      this.events.push(...kept);
      device.client = transport.reloadClient(device.client);
      await this.restart(device);
    }
    return isKilled;
  }

  /** Compacts the device's op log: a state-cache snapshot, then pruning. */
  async compact(device: FuzzDevice): Promise<void> {
    if (this.cells) return;
    await this.as(device, () => TestBed.inject(OperationLogCompactionService).compact());
  }

  /** Dispatches a local user action on the current device and waits for capture. */
  async dispatch(action: Action | PersistentAction): Promise<void> {
    this._assertLive();
    this._device();
    TestBed.inject(Store).dispatch(action);
    await this._settle();
  }

  state(): Promise<Record<string, unknown>> {
    return firstValueFrom(TestBed.inject(Store)) as Promise<Record<string, unknown>>;
  }

  /**
   * Both dialogs' USE_REMOTE rebuild through forceDownloadRemoteState, which
   * drops every unsynced op of the device (the non-resume path keeps none):
   * record them once the rebuild succeeds.
   */
  private _recordUseRemoteDiscards(): void {
    const syncService = TestBed.inject(OperationLogSyncService);
    const original = syncService.forceDownloadRemoteState.bind(syncService);
    syncService.forceDownloadRemoteState = async (...args) => {
      const unsynced = await TestBed.inject(OperationLogStoreService).getUnsynced();
      await original(...args);
      this.useRemoteDiscards = [
        ...(this.useRemoteDiscards ?? []),
        ...unsynced.map(({ op }) => ({
          clientId: op.clientId,
          counter: op.vectorClock[op.clientId] ?? 0,
        })),
      ];
    };
  }

  private readonly _inFlight = new Set<Promise<unknown>>();

  private _trackInFlight<T extends object>(instance: T, method: keyof T & string): void {
    const target = instance as unknown as Record<string, (...a: unknown[]) => unknown>;
    const original = target[method].bind(instance);
    target[method] = (...args: unknown[]) => {
      const result = Promise.resolve(original(...args));
      this._inFlight.add(result);
      void result.finally(() => this._inFlight.delete(result)).catch(() => undefined);
      return result;
    };
  }

  private async _settle(): Promise<void> {
    this._assertLive();
    do {
      await TestBed.inject(OperationWriteFlushService).flushPendingWrites();
      await Promise.allSettled([...this._inFlight]);
    } while (this._inFlight.size > 0);
    if (getDeferredActions().length > 0) {
      await TestBed.inject(OperationLogEffects).processDeferredActions();
    }
    if (TestBed.inject(HydrationStateService).isApplyingRemoteOps()) {
      throw new Error('SyncFuzz: remote apply still open at a step boundary');
    }
  }

  private _saveFields(): FieldValues {
    const saved: FieldValues = new Map();
    for (const instance of this._pristineFields.keys()) {
      const values: Record<string, unknown> = {};
      for (const name of Object.keys(this._pristineFields.get(instance)!)) {
        values[name] = fieldsOf(instance)[name];
      }
      saved.set(instance, values);
    }
    return saved;
  }

  private _restoreFields(saved?: FieldValues): void {
    for (const [instance, pristine] of this._pristineFields) {
      const values = saved?.get(instance) ?? structuredClone(pristine);
      Object.assign(fieldsOf(instance), values);
    }
  }

  /**
   * One sync as SyncWrapperService._syncBody runs it for SuperSync: download,
   * upload, then the bounded re-upload of local-win / transiently rejected ops.
   * Returns false when sync did not complete cleanly (see `events`).
   */
  async sync(
    device: FuzzDevice,
    /** `upload`: ImmediateUploadService. `download`: WsTriggeredDownloadService. */
    path: 'full' | 'upload' | 'download' = 'full',
  ): Promise<boolean> {
    if (this.cells) {
      await this.as(device, async () => {
        this.cells!.sync(device.name, path === 'download');
        await this._showCells(device);
      });
      return true;
    }
    const before = this.events.length;
    if (!this._isFaulty && !this.simple?.has(device.name) && (this.fault || this._late)) {
      this._isFaulty = true;
      let isClean = true;
      await this._withFault(device, async () => {
        isClean = await this.sync(device, path);
      }).finally(() => (this._isFaulty = false));
      return isClean;
    }
    if (this.simple?.has(device.name)) {
      try {
        await this.as(device, async () => {
          try {
            await this.simple!.sync(device, path !== 'download');
          } catch (e) {
            if (e instanceof FuzzKillError) throw e;
            this.record(device, 'sync-error', (e as Error).message);
          }
          await this._showSimple(device);
        });
      } catch (e) {
        if (!(e instanceof FuzzKillError)) throw e;
        if (e.message.startsWith('close')) await this.restart(device);
        else await this.as(device, () => this._showSimple(device));
      }
      return this.events.length === before;
    }
    await this.as(device, async () => {
      const syncService = TestBed.inject(OperationLogSyncService);
      const session = TestBed.inject(SyncSessionValidationService);
      await session.withSession(async () => {
        try {
          if (path === 'full') await this._syncBody(device, syncService, session);
          else await this._shortPath(device, syncService, session, path);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          if (e instanceof UnsupportedMultiEntityConflictError) {
            this.record(device, 'stop', message);
            await this._answerDataConflict(device, syncService, session);
          } else if (e instanceof LocalDataConflictError && this.stopDialogAnswer) {
            // The app raises this one itself, like the stop: a remote
            // snapshot over unsynced changes (file sync), or first remote ops
            // on a never-synced device with data. Answered, it is not a
            // failure: what the answer drops is judged instead.
            this.record(device, 'data-conflict', message);
            await this._answerDataConflict(device, syncService, session);
          } else if (e instanceof FuzzUnsupportedTransportError) {
            this.record(device, 'full-state', message);
          } else {
            this.record(device, 'sync-error', `${(e as Error)?.name}: ${message}`);
          }
        }
      });
    });
    return this.events.length === before;
  }

  /** One upload, or one download, plus the single follow-up upload both services do. */
  private async _shortPath(
    device: FuzzDevice,
    syncService: OperationLogSyncService,
    session: SyncSessionValidationService,
    path: 'upload' | 'download',
  ): Promise<void> {
    let localWins = 0;
    if (path === 'download') {
      const down = await syncService.downloadRemoteOps(device.client, {
        keepDecryptedPrefix: true,
      });
      if (down.kind === 'blocked_incompatible' || down.kind === 'cancelled') {
        this.record(device, 'sync-halted', `download ${down.kind}`);
        return;
      }
      if (down.kind === 'ops_processed') localWins = down.localWinOpsCreated;
    }
    for (let i = 0; i < (path === 'upload' ? 2 : 1); i++) {
      if ((path === 'download' || i === 1) && localWins === 0) break;
      const up = await syncService.uploadPendingOps(device.client, {});
      if (up.kind !== 'completed') {
        if (up.kind !== 'blocked_fresh_client') {
          this.record(device, 'sync-halted', `upload ${up.kind}`);
        }
        return;
      }
      if (up.permanentRejectionCount > 0) {
        this.record(
          device,
          'permanent-rejection',
          `${up.permanentRejectionCount} op(s): ${up.rejectedOps.map((r) => r.errorCode).join(',')}`,
        );
      }
      localWins = up.localWinOpsCreated;
    }
    if (session.hasFailed())
      this.record(device, 'validation', `state invalid after ${path}`);
  }

  private async _syncBody(
    device: FuzzDevice,
    syncService: OperationLogSyncService,
    session: SyncSessionValidationService,
  ): Promise<void> {
    const isNeverSynced = !(await syncService.hasSyncedOps());
    const down = await syncService.downloadRemoteOps(device.client, {
      isNeverSynced,
      keepDecryptedPrefix: true,
    });
    const halt = (phase: string, kind: string): void =>
      this.record(device, 'sync-halted', `${phase} ${kind}`);
    if (
      down.kind === 'cancelled' ||
      down.kind === 'server_migration_skipped' ||
      down.kind === 'blocked_incompatible'
    ) {
      halt('download', down.kind);
      return;
    }
    let up = await syncService.uploadPendingOps(device.client, { isNeverSynced });
    if (up.kind === 'cancelled' || up.kind === 'blocked_incompatible') {
      halt('upload', up.kind);
      return;
    }
    if (up.kind === 'completed' && up.encryptionRequiredKeyMissing) {
      halt('upload', 'encryptionRequiredKeyMissing');
      return;
    }
    const completed: Extract<typeof up, { kind: 'completed' }>[] = [];
    const permanent = (): void => {
      if (up.kind !== 'completed') return;
      completed.push(up);
      if (up.permanentRejectionCount > 0) {
        this.record(
          device,
          'permanent-rejection',
          `${up.permanentRejectionCount} op(s): ` +
            up.rejectedOps.map((r) => r.errorCode).join(','),
        );
      }
    };
    permanent();
    let pending =
      (down.kind === 'ops_processed' ? down.localWinOpsCreated : 0) +
      (up.kind === 'completed'
        ? up.localWinOpsCreated + countTransientRejections(up)
        : 0);
    for (let retry = 0; pending > 0 && retry < MAX_LWW_REUPLOAD_RETRIES; retry++) {
      up = await syncService.uploadPendingOps(device.client, { isNeverSynced });
      if (up.kind === 'cancelled' || up.kind === 'blocked_incompatible') {
        halt('re-upload', up.kind);
        return;
      }
      permanent();
      pending =
        up.kind === 'completed'
          ? up.localWinOpsCreated + countTransientRejections(up)
          : 0;
    }
    if (completed.some((result) => result.blockedByRejectedFullState)) {
      halt('upload', 'blockedByRejectedFullState');
    }
    if (pending > 0) {
      this.record(device, 'lww-retries-exhausted', `${pending} op(s) still pending`);
    }
    if (completed.some((result) => result.fullStateUploadDeferred)) {
      this.record(device, 'full-state', 'full-state upload deferred');
    }
    if (session.hasFailed())
      this.record(device, 'validation', 'state invalid after sync');
  }

  /**
   * The whole-dataset conflict dialog, answered as
   * SyncWrapperService._handleDataConflict acts on it, inside the same sync
   * session, after a multi-entity stop or a local data conflict
   * (LocalDataConflictError). A background sync only offers the
   * dialog through a snack whose button runs a user-triggered sync, which
   * opens the dialog if it stops again; the harness answers at the first
   * stop, so it never sees another device upload in between. Unset, the
   * dialog stays unanswered: the device keeps its stop.
   */
  private async _answerDataConflict(
    device: FuzzDevice,
    syncService: OperationLogSyncService,
    session: SyncSessionValidationService,
  ): Promise<void> {
    const answer = this.stopDialogAnswer;
    if (!answer) return;
    this.record(device, 'stop-dialog', answer);
    try {
      if (answer === 'USE_LOCAL') {
        // The app reports UNKNOWN_OR_CHANGED and leaves the rejected ops
        // pending for the next sync; the pending oracle sees any left over.
        await syncService.forceUploadLocalState(device.client);
      } else {
        session.reset();
        await syncService.forceDownloadRemoteState(device.client);
        if (session.hasFailed()) {
          this.record(device, 'validation', 'state invalid after use-remote');
        }
      }
    } catch (e) {
      // The app shows an error snack (FORCE_UPLOAD_FAILED for a force upload).
      const message = e instanceof Error ? e.message : String(e);
      this.record(
        device,
        'sync-error',
        `stop-dialog ${answer} ${(e as Error)?.name}: ${message}`,
      );
    }
  }

  /** Prototype: shows the state the device's rows mean. */
  private async _showCells(device: FuzzDevice): Promise<void> {
    const base = await TestBed.inject(StateSnapshotService).getStateSnapshotAsync();
    const root = (await this.state()) as Record<string, Record<string, unknown>>;
    const view = this.cells!.view(
      device.name,
      base,
      root['appState']['todayStr'] as string,
    ) as unknown as Record<string, Record<string, unknown>>;
    const {
      ids,
      entities,
      dismissedCalendarAutoImportEventIdsByProvider = undefined,
    } = view['task'];
    TestBed.inject(Store).dispatch({
      type: FUZZ_SET_STATE,
      state: {
        ...root,
        [TASK_FEATURE_NAME]: {
          ...root[TASK_FEATURE_NAME],
          ids,
          entities,
          ...(dismissedCalendarAutoImportEventIdsByProvider
            ? { dismissedCalendarAutoImportEventIdsByProvider }
            : {}),
        },
        [PROJECT_FEATURE_NAME]: view['project'],
        [TAG_FEATURE_NAME]: view['tag'],
        [NOTE_FEATURE_NAME]: view['note'],
        [SIMPLE_COUNTER_FEATURE_NAME]: view['simpleCounter'],
        [TASK_REPEAT_CFG_FEATURE_NAME]: view['taskRepeatCfg'],
        [SECTION_FEATURE_NAME]: view['section'],
        [menuTreeFeatureKey]: view['menuTree'],
        [CONFIG_FEATURE_NAME]: view['globalConfig'],
        [METRIC_FEATURE_NAME]: view['metric'],
        [PLUGIN_USER_DATA_FEATURE_NAME]: view['pluginUserData'],
        [PLUGIN_METADATA_FEATURE_NAME]: view['pluginMetadata'],
        [boardsFeature.name]: view['boards'],
        [issueProvidersFeature.name]: view['issueProvider'],
        planner: view['planner'],
        timeTracking: view['timeTracking'],
      },
    });
    await TestBed.inject(ArchiveDbAdapter).saveArchivesAtomic(
      view['archiveYoung'] as never,
      view['archiveOld'] as never,
    );
  }

  /** Synced state (the snapshot sync ships, archives included). */
  async syncedState(device: FuzzDevice): Promise<AppStateSnapshot> {
    return this.as(device, () =>
      TestBed.inject(StateSnapshotService).getStateSnapshotAsync(),
    );
  }

  async pendingOpCount(device: FuzzDevice): Promise<number> {
    if (this.cells) return this.cells.of(device.name).store.dirty.size;
    return this.as(
      device,
      async () => (await TestBed.inject(OperationLogStoreService).getUnsynced()).length,
    );
  }
}
