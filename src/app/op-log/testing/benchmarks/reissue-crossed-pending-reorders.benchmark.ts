/**
 * Benchmark for issue #12383:
 * Cost of SupersededOperationResolverService.reissueCrossedPendingReorders()
 * when a cross-section task move is pending alongside a large retained op log.
 *
 * Run with:
 *   npm run test:file src/app/op-log/testing/benchmarks/reissue-crossed-pending-reorders.benchmark.ts
 *
 * Uses strictly synthetic data and real IndexedDB + real NgRx reducers + real
 * OperationLogStoreService compact encoding/decoding.
 */
import { TestBed } from '@angular/core/testing';
import { Action, ActionReducer, provideStore, Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { SnackService } from '../../../core/snack/snack.service';
import {
  compareVectorClocks,
  VectorClockComparison,
} from '../../../core/util/vector-clock';
import { IssueProviderState } from '../../../features/issue/issue.model';
import {
  issueProviderInitialState,
  issueProviderReducer,
} from '../../../features/issue/store/issue-provider.reducer';
import {
  boardsReducer,
  initialBoardsState,
} from '../../../features/boards/store/boards.reducer';
import { initialNoteState, noteReducer } from '../../../features/note/store/note.reducer';
import { projectReducer } from '../../../features/project/store/project.reducer';
import {
  addSection,
  addTaskToSection,
  deleteSection,
} from '../../../features/section/store/section.actions';
import {
  initialSectionState,
  sectionReducer,
} from '../../../features/section/store/section.reducer';
import { SectionState } from '../../../features/section/section.model';
import { SimpleCounterState } from '../../../features/simple-counter/simple-counter.model';
import {
  initialSimpleCounterState,
  simpleCounterReducer,
} from '../../../features/simple-counter/store/simple-counter.reducer';
import { WorkContextType } from '../../../features/work-context/work-context.model';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { lwwUpdateMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/lww-update.meta-reducer';
import { createBaseState } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { RootState } from '../../../root-store/root-state';
import { ArchiveOperationHandler } from '../../apply/archive-operation-handler.service';
import { bulkOperationsMetaReducer } from '../../apply/bulk-hydration.meta-reducer';
import { OperationApplierService } from '../../apply/operation-applier.service';
import { StateSnapshotService } from '../../backup/state-snapshot.service';
import { OperationCaptureService } from '../../capture/operation-capture.service';
import { OperationLogEffects } from '../../capture/operation-log.effects';
import { buildEntityRegistry, ENTITY_REGISTRY } from '../../core/entity-registry';
import { ActionType, Operation, OpType, VectorClock } from '../../core/operation.types';
import { PersistentAction } from '../../core/persistent-action.interface';
import { AppDataComplete } from '../../model/model-config';
import { STORE_NAMES } from '../../persistence/db-keys.const';
import { IndexedDbOpLogAdapter } from '../../persistence/indexed-db-op-log-adapter';
import {
  DbCursorVisitor,
  DbIndexQuery,
  DbIterateOptions,
  DbKey,
  DbKeyRange,
  DbTxMode,
  OpLogDbAdapter,
  OpLogTx,
} from '../../persistence/op-log-db-adapter';
import { OP_LOG_DB_ADAPTER_FACTORY } from '../../persistence/op-log-db-adapter.token';
import { OperationLogStoreService } from '../../persistence/operation-log-store.service';
import { CURRENT_SCHEMA_VERSION } from '../../persistence/schema-migration.service';
import { ConflictResolutionService } from '../../sync/conflict-resolution.service';
import { SupersededOperationResolverService } from '../../sync/superseded-operation-resolver.service';
import { CLIENT_ID_PROVIDER } from '../../util/client-id.provider';
import { ValidateStateService } from '../../validation/validate-state.service';
import { resetTestUuidCounter } from '../integration/helpers/test-client.helper';

const BENCH_TIMEOUT_MS = 120000;
const PROJECT_ID = 'project1';
const SECTION_A = 'sec-a';
const SECTION_B = 'sec-b';
const SECTION_C = 'sec-c';
const MOVED_TASK_ID = 'moved-task-1';

type TestState = RootState & {
  section: SectionState;
  simpleCounter: SimpleCounterState;
  issueProvider: IssueProviderState;
};

interface ReadMetrics {
  opsReadQueries: number;
  opsRowsRead: number;
  getOpsAfterSeqCalls: number;
  getOpsAfterSeqRows: number;
}

class CountingOpLogAdapter implements OpLogDbAdapter {
  private readonly inner = new IndexedDbOpLogAdapter();
  counting = false;
  opsReadQueries = 0;
  opsRowsRead = 0;

  resetCounters(): void {
    this.opsReadQueries = 0;
    this.opsRowsRead = 0;
  }

  adoptConnection(db: Parameters<IndexedDbOpLogAdapter['adoptConnection']>[0]): void {
    this.inner.adoptConnection(db);
  }

  close(): void {
    this.inner.close();
  }

  add(store: string, value: unknown): Promise<number> {
    return this.inner.add(store, value);
  }

  put(store: string, value: unknown, key?: DbKey): Promise<void> {
    return this.inner.put(store, value, key);
  }

  async get<T>(store: string, key: DbKey): Promise<T | undefined> {
    const res = await this.inner.get<T>(store, key);
    if (this.counting && store === STORE_NAMES.OPS) {
      this.opsReadQueries++;
      if (res !== undefined) this.opsRowsRead++;
    }
    return res;
  }

  async getAll<T>(store: string, range?: DbKeyRange): Promise<T[]> {
    const res = await this.inner.getAll<T>(store, range);
    if (this.counting && store === STORE_NAMES.OPS) {
      this.opsReadQueries++;
      this.opsRowsRead += res.length;
    }
    return res;
  }

  delete(store: string, key: DbKey): Promise<void> {
    return this.inner.delete(store, key);
  }

  clear(store: string): Promise<void> {
    return this.inner.clear(store);
  }

  count(store: string, range?: DbKeyRange): Promise<number> {
    return this.inner.count(store, range);
  }

  async getFromIndex<T>(
    store: string,
    index: string,
    key: DbKey | DbKey[],
  ): Promise<T | undefined> {
    const res = await this.inner.getFromIndex<T>(store, index, key);
    if (this.counting && store === STORE_NAMES.OPS) {
      this.opsReadQueries++;
      if (res !== undefined) this.opsRowsRead++;
    }
    return res;
  }

  getKeyFromIndex(
    store: string,
    index: string,
    key: DbKey | DbKey[],
  ): Promise<DbKey | undefined> {
    return this.inner.getKeyFromIndex(store, index, key);
  }

  async getAllFromIndex<T>(
    store: string,
    index: string,
    query?: DbIndexQuery,
  ): Promise<T[]> {
    const res = await this.inner.getAllFromIndex<T>(store, index, query);
    if (this.counting && store === STORE_NAMES.OPS) {
      this.opsReadQueries++;
      this.opsRowsRead += res.length;
    }
    return res;
  }

  countFromIndex(store: string, index: string, query?: DbIndexQuery): Promise<number> {
    return this.inner.countFromIndex(store, index, query);
  }

  async iterate<T>(
    store: string,
    options: DbIterateOptions,
    visit: DbCursorVisitor<T>,
  ): Promise<void> {
    const shouldCount = this.counting && store === STORE_NAMES.OPS;
    if (shouldCount) {
      this.opsReadQueries++;
    }
    await this.inner.iterate<T>(store, options, (value, key) => {
      if (shouldCount) {
        this.opsRowsRead++;
      }
      return visit(value, key);
    });
  }

  transaction<T>(
    stores: string[],
    mode: DbTxMode,
    fn: (tx: OpLogTx) => Promise<T>,
  ): Promise<T> {
    return this.inner.transaction(stores, mode, (innerTx) => {
      const wrappedTx: OpLogTx = {
        add: (s, v) => innerTx.add(s, v),
        put: (s, v, k) => innerTx.put(s, v, k),
        delete: (s, k) => innerTx.delete(s, k),
        clear: (s) => innerTx.clear(s),
        getKeyFromIndex: (s, i, k) => innerTx.getKeyFromIndex(s, i, k),
        get: async <U>(s: string, k: DbKey) => {
          const res = await innerTx.get<U>(s, k);
          if (this.counting && s === STORE_NAMES.OPS) {
            this.opsReadQueries++;
            if (res !== undefined) this.opsRowsRead++;
          }
          return res;
        },
        getAll: async <U>(s: string, range?: DbKeyRange) => {
          const res = await innerTx.getAll<U>(s, range);
          if (this.counting && s === STORE_NAMES.OPS) {
            this.opsReadQueries++;
            this.opsRowsRead += res.length;
          }
          return res;
        },
        getFromIndex: async <U>(s: string, i: string, k: DbKey | DbKey[]) => {
          const res = await innerTx.getFromIndex<U>(s, i, k);
          if (this.counting && s === STORE_NAMES.OPS) {
            this.opsReadQueries++;
            if (res !== undefined) this.opsRowsRead++;
          }
          return res;
        },
        getAllFromIndex: async <U>(s: string, i: string, q?: DbIndexQuery) => {
          const res = await innerTx.getAllFromIndex<U>(s, i, q);
          if (this.counting && s === STORE_NAMES.OPS) {
            this.opsReadQueries++;
            this.opsRowsRead += res.length;
          }
          return res;
        },
        iterate: async <U>(
          s: string,
          opts: DbIterateOptions,
          visit: DbCursorVisitor<U>,
        ) => {
          const shouldCount = this.counting && s === STORE_NAMES.OPS;
          if (shouldCount) {
            this.opsReadQueries++;
          }
          await innerTx.iterate<U>(s, opts, (value, key) => {
            if (shouldCount) {
              this.opsRowsRead++;
            }
            return visit(value, key);
          });
        },
      };
      return fn(wrappedTx);
    });
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
};

const buildSyntheticOp = (
  index: number,
  clientId: string,
  vectorClock: VectorClock,
  timestamp: number,
  idPrefix = 'hist',
): Operation => {
  const bucket = index % 20;
  if (bucket < 12) {
    // 60%: typical task update (~550 B)
    const taskId = `synth-task-${index % 200}`;
    return {
      id: `${idPrefix}-op-${index}`,
      actionType: ActionType.TASK_SHARED_UPDATE,
      opType: OpType.Update,
      entityType: 'TASK',
      entityId: taskId,
      payload: {
        actionPayload: {
          task: {
            id: taskId,
            changes: {
              title: `Synthetic task ${index % 200} rev ${index}`,
              notes:
                `Synthetic task notes for item ${index}. ` +
                'Detailed synthetic checklist line item. '.repeat(8),
              timeSpent: (index % 120) * 60000,
              modified: timestamp,
            },
          },
        },
        entityChanges: [],
      },
      clientId,
      vectorClock: { ...vectorClock },
      timestamp,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
  }
  if (bucket < 17) {
    // 25%: time-tracking delta (~250 B)
    const taskId = `synth-task-${index % 200}`;
    return {
      id: `${idPrefix}-op-${index}`,
      actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
      opType: OpType.Update,
      entityType: 'TASK',
      entityId: taskId,
      payload: {
        actionPayload: {
          taskId,
          date: '2026-12-15',
          duration: 30000,
        },
        entityChanges: [],
      },
      clientId,
      vectorClock: { ...vectorClock },
      timestamp,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
  }
  if (bucket < 19) {
    // 10%: markdown note update (~2 KB)
    const noteId = `synth-note-${index % 25}`;
    return {
      id: `${idPrefix}-op-${index}`,
      actionType: ActionType.NOTE_UPDATE,
      opType: OpType.Update,
      entityType: 'NOTE',
      entityId: noteId,
      payload: {
        actionPayload: {
          note: {
            id: noteId,
            changes: {
              content:
                `# Synthetic Note ${index}\n` +
                '- Synthetic bullet point content line for benchmark payload.\n'.repeat(
                  32,
                ),
              modified: timestamp,
            },
          },
        },
        entityChanges: [],
      },
      clientId,
      vectorClock: { ...vectorClock },
      timestamp,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
  }
  // 5%: section metadata update (~300 B)
  const sectionId = `hist-sec-${index % 6}`;
  return {
    id: `${idPrefix}-op-${index}`,
    actionType: ActionType.SECTION_UPDATE,
    opType: OpType.Update,
    entityType: 'SECTION',
    entityId: sectionId,
    payload: {
      actionPayload: {
        section: {
          id: sectionId,
          changes: {
            title: `Synthetic Section ${index % 6}`,
            isCollapsed: index % 2 === 0,
          },
        },
      },
      entityChanges: [],
    },
    clientId,
    vectorClock: { ...vectorClock },
    timestamp,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  };
};

describe('Issue #12383 Benchmark: reissueCrossedPendingReorders', () => {
  let store: Store<TestState>;
  let db: OperationLogStoreService;
  let resolver: SupersededOperationResolverService;
  let conflictResolution: ConflictResolutionService;
  let applier: OperationApplierService;
  let captureService: OperationCaptureService;
  let adapter: CountingOpLogAdapter;
  let baselineState: TestState;
  let countGetOpsAfterSeq = false;
  let getOpsAfterSeqCalls = 0;
  let getOpsAfterSeqRows = 0;

  const getState = (): Promise<TestState> => firstValueFrom(store);

  const resetProjection = (value: TestState): void => {
    store.dispatch(
      loadAllData({
        appDataComplete: {
          ...value,
          project: value.projects,
        } as unknown as AppDataComplete,
      }),
    );
  };

  const makeActionOp = (
    action: PersistentAction,
    id: string,
    clientId: string,
    vectorClock: VectorClock,
    timestamp: number,
  ): Operation => {
    const { type, meta, ...actionPayload } = action;
    return {
      id,
      actionType: type as ActionType,
      opType: meta.opType,
      entityType: meta.entityType,
      entityId: meta.entityId ?? meta.entityIds![0],
      entityIds: meta.entityIds ?? (meta.entityId ? [meta.entityId] : undefined),
      payload: {
        actionPayload,
        entityChanges: captureService.extractEntityChanges(action),
      },
      clientId,
      vectorClock: { ...vectorClock },
      timestamp,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
  };

  const seedHistory = async (
    historyCount: number,
    baseTs: number,
  ): Promise<{ clock: VectorClock; lastTs: number }> => {
    const clock: VectorClock = { local: 0, remoteA: 0, remoteB: 0 };
    const BATCH_SIZE = 500;
    let localBatch: Operation[] = [];
    let remoteBatch: Operation[] = [];

    const flushBatches = async (): Promise<void> => {
      if (localBatch.length > 0) {
        const { seqs } = await db.appendBatchSkipDuplicates(localBatch, 'local');
        await db.markSynced(seqs);
        localBatch = [];
      }
      if (remoteBatch.length > 0) {
        await db.appendBatchSkipDuplicates(remoteBatch, 'remote');
        remoteBatch = [];
      }
    };

    for (let i = 0; i < historyCount; i++) {
      // Interleave 55% local synced ops and 45% applied remote ops
      const isLocal = i % 20 < 11;
      const clientId = isLocal ? 'local' : i % 3 === 0 ? 'remoteB' : 'remoteA';
      clock[clientId] = (clock[clientId] ?? 0) + 1;
      const offsetMs = i * 1000;
      const op = buildSyntheticOp(i, clientId, clock, baseTs + offsetMs);
      if (isLocal) {
        localBatch.push(op);
      } else {
        remoteBatch.push(op);
      }
      if (localBatch.length + remoteBatch.length >= BATCH_SIZE) {
        await flushBatches();
      }
    }
    await flushBatches();
    await db.setVectorClock(clock);
    const totalSpanMs = historyCount * 1000;
    return { clock, lastTs: baseTs + totalSpanMs };
  };

  const measureSingleCall = async <T>(
    fn: () => Promise<T>,
  ): Promise<{ result: T; durationMs: number; metrics: ReadMetrics }> => {
    getOpsAfterSeqCalls = 0;
    getOpsAfterSeqRows = 0;
    adapter.resetCounters();
    countGetOpsAfterSeq = true;
    adapter.counting = true;
    const t0 = performance.now();
    try {
      const result = await fn();
      const durationMs = performance.now() - t0;
      adapter.counting = false;
      countGetOpsAfterSeq = false;
      return {
        result,
        durationMs,
        metrics: {
          opsReadQueries: adapter.opsReadQueries,
          opsRowsRead: adapter.opsRowsRead,
          getOpsAfterSeqCalls,
          getOpsAfterSeqRows,
        },
      };
    } catch (e) {
      adapter.counting = false;
      countGetOpsAfterSeq = false;
      throw e;
    }
  };

  beforeEach(async () => {
    jasmine.DEFAULT_TIMEOUT_INTERVAL = BENCH_TIMEOUT_MS;
    resetTestUuidCounter();
    adapter = new CountingOpLogAdapter();

    let initial: TestState = {
      ...createBaseState(),
      note: initialNoteState,
      boards: initialBoardsState,
      section: initialSectionState,
      simpleCounter: initialSimpleCounterState,
      issueProvider: issueProviderInitialState,
    };
    const featureReducer: ActionReducer<TestState> = (s = initial, a: Action) => ({
      ...s,
      projects: projectReducer(s.projects, a),
      note: noteReducer(s.note, a),
      boards: boardsReducer(s.boards, a),
      section: sectionReducer(s.section, a),
      simpleCounter: simpleCounterReducer(s.simpleCounter, a),
      issueProvider: issueProviderReducer(s.issueProvider, a),
    });
    const reducer = bulkOperationsMetaReducer(lwwUpdateMetaReducer(featureReducer));
    for (const id of [SECTION_A, SECTION_B, SECTION_C]) {
      initial = reducer(
        initial,
        addSection({
          section: {
            id,
            title: id,
            contextId: PROJECT_ID,
            contextType: WorkContextType.PROJECT,
            taskIds: [],
          },
        }),
      );
    }
    initial = reducer(
      initial,
      addTaskToSection({
        sectionId: SECTION_A,
        taskId: MOVED_TASK_ID,
        afterTaskId: null,
        sourceSectionId: null,
      }),
    );
    baselineState = reducer(
      initial,
      loadAllData({
        appDataComplete: {
          ...initial,
          project: initial.projects,
        } as unknown as AppDataComplete,
      }),
    );

    const effects = jasmine.createSpyObj<OperationLogEffects>('effects', [
      'processDeferredActions',
    ]);
    effects.processDeferredActions.and.resolveTo();
    const validation = jasmine.createSpyObj<ValidateStateService>('validation', [
      'validateAndRepairCurrentState',
    ]);
    validation.validateAndRepairCurrentState.and.resolveTo(true);

    TestBed.configureTestingModule({
      providers: [
        provideStore(
          {
            projects: projectReducer,
            note: noteReducer,
            boards: boardsReducer,
            section: sectionReducer,
            simpleCounter: simpleCounterReducer,
            issueProvider: issueProviderReducer,
          },
          {
            initialState: baselineState,
            metaReducers: [bulkOperationsMetaReducer, lwwUpdateMetaReducer],
          },
        ),
        { provide: OP_LOG_DB_ADAPTER_FACTORY, useValue: () => adapter },
        { provide: OperationLogEffects, useValue: effects },
        { provide: ValidateStateService, useValue: validation },
        {
          provide: ArchiveOperationHandler,
          useValue: { handleOperation: async () => {} },
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('snack', [
            'open',
            'hasPendingPersistentAction',
            'cancelPendingPersistentAction',
          ]),
        },
        {
          provide: CLIENT_ID_PROVIDER,
          useValue: {
            loadClientId: () => Promise.resolve('local'),
            getOrGenerateClientId: () => Promise.resolve('local'),
            clearCache: () => {},
          },
        },
        { provide: ENTITY_REGISTRY, useValue: buildEntityRegistry() },
        {
          provide: StateSnapshotService,
          useValue: {
            getStateSnapshotForOperationLog: () => {
              let current!: TestState;
              store
                .subscribe((s) => {
                  current = s;
                })
                .unsubscribe();
              return { ...current, project: current.projects };
            },
          },
        },
      ],
    });

    store = TestBed.inject(Store);
    db = TestBed.inject(OperationLogStoreService);
    resolver = TestBed.inject(SupersededOperationResolverService);
    conflictResolution = TestBed.inject(ConflictResolutionService);
    applier = TestBed.inject(OperationApplierService);
    captureService = TestBed.inject(OperationCaptureService);
    await db.init();
    await db._clearAllDataForTesting();
    const origGetOpsAfterSeq = db.getOpsAfterSeq.bind(db);
    spyOn(db, 'getOpsAfterSeq').and.callFake(async (seq: number) => {
      const rows = await origGetOpsAfterSeq(seq);
      if (countGetOpsAfterSeq) {
        getOpsAfterSeqCalls++;
        getOpsAfterSeqRows += rows.length;
      }
      return rows;
    });
  });

  afterEach(async () => {
    await db._clearAllDataForTesting();
    TestBed.resetTestingModule();
  });

  const runReadOnlyScenario = async (opts: {
    scenario: string;
    historyCount: number;
    postPendingRemoteCount: number;
    pendingKind: 'cross-section-move' | 'non-reissuable-task-update';
    callsPerMeasurement: number;
    iterations: number;
  }): Promise<void> => {
    const baseTs = 1_765_000_000_000;
    const { clock, lastTs } = await seedHistory(opts.historyCount, baseTs);

    const pendingClock: VectorClock = { ...clock, local: (clock['local'] ?? 0) + 1 };
    const pendingOp =
      opts.pendingKind === 'cross-section-move'
        ? makeActionOp(
            addTaskToSection({
              sectionId: SECTION_B,
              taskId: MOVED_TASK_ID,
              afterTaskId: null,
              sourceSectionId: SECTION_A,
            }) as PersistentAction,
            `pending-move-${opts.scenario}`,
            'local',
            pendingClock,
            lastTs + 1000,
          )
        : buildSyntheticOp(
            opts.historyCount + 1,
            'local',
            pendingClock,
            lastTs + 1000,
            'pending-task',
          );

    if (opts.pendingKind === 'cross-section-move') {
      store.dispatch(
        addTaskToSection({
          sectionId: SECTION_B,
          taskId: MOVED_TASK_ID,
          afterTaskId: null,
          sourceSectionId: SECTION_A,
        }),
      );
    }
    await db.append(pendingOp, 'local');

    // Append post-pending non-crossing applied remote ops (concurrent with pendingOp)
    const remoteClock: VectorClock = { ...clock };
    const remoteTail: Operation[] = [];
    for (let i = 0; i < opts.postPendingRemoteCount; i++) {
      remoteClock['remoteA'] = (remoteClock['remoteA'] ?? 0) + 1;
      const tailOffsetMs = i * 1000;
      remoteTail.push(
        buildSyntheticOp(
          opts.historyCount + 10 + i,
          'remoteA',
          remoteClock,
          lastTs + 2000 + tailOffsetMs,
          'tail-remote',
        ),
      );
    }
    if (remoteTail.length > 0) {
      await db.appendBatchSkipDuplicates(remoteTail, 'remote');
    }
    await db.setVectorClock({
      ...pendingClock,
      remoteA: remoteClock['remoteA'],
    });

    // Warm getUnsynced cache (mirrors real sync path where getUnsynced ran before reissue)
    const initialUnsynced = await db.getUnsynced();
    expect(initialUnsynced.map((e) => e.op.id)).toEqual([pendingOp.id]);
    const totalRowsInDb = await db.countOps();

    // 1 warmup call (untimed)
    const warmup = await resolver.reissueCrossedPendingReorders();
    expect(warmup).toEqual({ created: 0, deferredOpIds: [] });

    const durationsMs: number[] = [];
    let lastMetrics!: ReadMetrics;
    for (let iter = 0; iter < opts.iterations; iter++) {
      const m = await measureSingleCall(async () => {
        for (let c = 0; c < opts.callsPerMeasurement; c++) {
          const res = await resolver.reissueCrossedPendingReorders();
          expect(res).toEqual({ created: 0, deferredOpIds: [] });
        }
        return { created: 0, deferredOpIds: [] };
      });
      durationsMs.push(m.durationMs);
      lastMetrics = m.metrics;
    }

    // Verify no mutation occurred
    expect((await db.getUnsynced()).map((e) => e.op.id)).toEqual([pendingOp.id]);

    console.log(
      'BENCH_RESULT_JSON:' +
        JSON.stringify({
          scenario: opts.scenario,
          totalRowsInDb,
          historyCount: opts.historyCount,
          postPendingRemoteCount: opts.postPendingRemoteCount,
          callsPerMeasurement: opts.callsPerMeasurement,
          iterations: opts.iterations,
          medianMs: Number(median(durationsMs).toFixed(3)),
          minMs: Number(Math.min(...durationsMs).toFixed(3)),
          maxMs: Number(Math.max(...durationsMs).toFixed(3)),
          samplesMs: durationsMs.map((v) => Number(v.toFixed(3))),
          opsReadQueries: lastMetrics.opsReadQueries,
          opsRowsRead: lastMetrics.opsRowsRead,
          getOpsAfterSeqCalls: lastMetrics.getOpsAfterSeqCalls,
          getOpsAfterSeqRows: lastMetrics.getOpsAfterSeqRows,
        }),
    );
  };

  it('control: 5k history + non-reissuable pending task update (fast exit)', async () => {
    await runReadOnlyScenario({
      scenario: 'control_non_reissuable_5k',
      historyCount: 5000,
      postPendingRemoteCount: 5,
      pendingKind: 'non-reissuable-task-update',
      callsPerMeasurement: 1,
      iterations: 10,
    });
  });

  it('pending cross-section move, no crossing: 1k history (1 call)', async () => {
    await runReadOnlyScenario({
      scenario: 'pending_move_no_crossing_1k',
      historyCount: 1000,
      postPendingRemoteCount: 5,
      pendingKind: 'cross-section-move',
      callsPerMeasurement: 1,
      iterations: 10,
    });
  });

  it('pending cross-section move, no crossing: 5k history (1 call)', async () => {
    await runReadOnlyScenario({
      scenario: 'pending_move_no_crossing_5k',
      historyCount: 5000,
      postPendingRemoteCount: 5,
      pendingKind: 'cross-section-move',
      callsPerMeasurement: 1,
      iterations: 10,
    });
  });

  it('pending cross-section move, no crossing: 5k history (sync-cycle pair: download + upload)', async () => {
    await runReadOnlyScenario({
      scenario: 'pending_move_sync_pair_5k',
      historyCount: 5000,
      postPendingRemoteCount: 5,
      pendingKind: 'cross-section-move',
      callsPerMeasurement: 2,
      iterations: 10,
    });
  });

  it('pending cross-section move, no crossing: 10k history (1 call)', async () => {
    await runReadOnlyScenario({
      scenario: 'pending_move_no_crossing_10k',
      historyCount: 10000,
      postPendingRemoteCount: 5,
      pendingKind: 'cross-section-move',
      callsPerMeasurement: 1,
      iterations: 10,
    });
  });

  it('pending cross-section move, large post-pending tail: 4.5k history + 500 remote tail', async () => {
    await runReadOnlyScenario({
      scenario: 'pending_move_tail500_5k',
      historyCount: 4500,
      postPendingRemoteCount: 500,
      pendingKind: 'cross-section-move',
      callsPerMeasurement: 1,
      iterations: 10,
    });
  });

  it('pending cross-section move crossed by remote section delete: 5k history (full reissue + convergence check)', async () => {
    const historyCount = 5000;
    const iterations = 5;
    const baseTs = 1_765_000_000_000;
    const durationsMs: number[] = [];
    let lastMetrics!: ReadMetrics;
    let totalRowsInDb = 0;

    // 1 warmup + N measured runs on clean seeded state so every iteration is identical
    for (let run = 0; run <= iterations; run++) {
      await db._clearAllDataForTesting();
      resetProjection(baselineState);

      const { clock, lastTs } = await seedHistory(historyCount, baseTs);
      const moveAction = addTaskToSection({
        sectionId: SECTION_B,
        taskId: MOVED_TASK_ID,
        afterTaskId: null,
        sourceSectionId: SECTION_A,
      }) as PersistentAction;
      const moveClock: VectorClock = { ...clock, local: (clock['local'] ?? 0) + 1 };
      const localMove = makeActionOp(
        moveAction,
        `pending-move-crossed-${run}`,
        'local',
        moveClock,
        lastTs + 2000,
      );
      store.dispatch(moveAction);
      await db.append(localMove, 'local');

      const remoteDeleteClock: VectorClock = {
        ...clock,
        remoteA: (clock['remoteA'] ?? 0) + 1,
      };
      const remoteDelete = makeActionOp(
        deleteSection({ id: SECTION_A }) as PersistentAction,
        `remote-delete-crossed-${run}`,
        'remoteA',
        remoteDeleteClock,
        lastTs + 1000,
      );
      await conflictResolution.autoResolveConflictsLWW([], [remoteDelete]);

      // Add 4 extra non-crossing remote ops after the delete
      const extraRemote: Operation[] = [];
      let rCounter = remoteDeleteClock['remoteA'];
      for (let i = 0; i < 4; i++) {
        rCounter++;
        const extraOffsetMs = i * 1000;
        extraRemote.push(
          buildSyntheticOp(
            historyCount + 100 + i,
            'remoteA',
            { ...clock, remoteA: rCounter },
            lastTs + 3000 + extraOffsetMs,
            `tail-crossed-${run}`,
          ),
        );
      }
      await db.appendBatchSkipDuplicates(extraRemote, 'remote');
      await db.setVectorClock({ ...moveClock, remoteA: rCounter });

      // Warm getUnsynced cache
      expect((await db.getUnsynced()).map((e) => e.op.id)).toEqual([localMove.id]);
      totalRowsInDb = await db.countOps();

      const m = await measureSingleCall(() => resolver.reissueCrossedPendingReorders());
      expect(m.result).toEqual({ created: 1, deferredOpIds: [] });

      // Verify identical sync outcome & causality invariants
      expect((await db.getOpById(localMove.id))?.rejectedAt).toBeDefined();
      const pendingAfter = (await db.getUnsynced()).map((e) => e.op);
      expect(pendingAfter.length).toBe(1);
      const [reissue] = pendingAfter;
      expect(reissue.actionType).toBe(ActionType.SECTION_ADD_TASK);
      expect(reissue.entityIds).toEqual([SECTION_A, SECTION_B]);
      expect(compareVectorClocks(reissue.vectorClock, localMove.vectorClock)).toBe(
        VectorClockComparison.GREATER_THAN,
      );
      expect(compareVectorClocks(reissue.vectorClock, remoteDelete.vectorClock)).toBe(
        VectorClockComparison.GREATER_THAN,
      );

      // Verify receiver convergence on last iteration
      if (run === iterations) {
        const moverSection = (await getState()).section;
        resetProjection(baselineState);
        await applier.applyOperations([remoteDelete, reissue], {
          isLocalHydration: true,
        });
        const receiverSection = (await getState()).section;
        expect(receiverSection.ids).toEqual(moverSection.ids);
        expect(receiverSection.entities).toEqual(moverSection.entities);
        expect(receiverSection.entities[SECTION_A]).toBeUndefined();
        expect(receiverSection.entities[SECTION_B]?.taskIds).toEqual([MOVED_TASK_ID]);
      }

      if (run > 0) {
        durationsMs.push(m.durationMs);
        lastMetrics = m.metrics;
      }
    }

    console.log(
      'BENCH_RESULT_JSON:' +
        JSON.stringify({
          scenario: 'pending_move_crossed_delete_5k',
          totalRowsInDb,
          historyCount,
          postPendingRemoteCount: 5,
          callsPerMeasurement: 1,
          iterations,
          medianMs: Number(median(durationsMs).toFixed(3)),
          minMs: Number(Math.min(...durationsMs).toFixed(3)),
          maxMs: Number(Math.max(...durationsMs).toFixed(3)),
          samplesMs: durationsMs.map((v) => Number(v.toFixed(3))),
          opsReadQueries: lastMetrics.opsReadQueries,
          opsRowsRead: lastMetrics.opsRowsRead,
          getOpsAfterSeqCalls: lastMetrics.getOpsAfterSeqCalls,
          getOpsAfterSeqRows: lastMetrics.getOpsAfterSeqRows,
        }),
    );
  });
});
