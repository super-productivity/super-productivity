import { TestBed } from '@angular/core/testing';
import { OperationLogUploadService } from './operation-log-upload.service';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { LockService } from './lock.service';
import {
  SyncProviderBase,
  OperationSyncCapable,
} from '../sync-providers/provider.interface';
import { SyncProviderId } from '../sync-providers/provider.const';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import {
  AuthFailSPError,
  ClientUpdateRequiredSPError,
  EncryptNoPasswordError,
  MissingCredentialsSPError,
} from '../core/errors/sync-errors';
import { ActionType, OpType, OperationLogEntry } from '../core/operation.types';
import { SupersededOperationResolverService } from './superseded-operation-resolver.service';
import { SnackService } from '../../core/snack/snack.service';
import { provideMockStore } from '@ngrx/store/testing';
import { StateSnapshotService } from '../backup/state-snapshot.service';
import { ArchiveModel } from '../../features/time-tracking/time-tracking.model';
import { RepairOperationService } from '../validation/repair-operation.service';
import { LS } from '../../core/persistence/storage-keys.const';

describe('OperationLogUploadService', () => {
  const DEFAULT_ARCHIVE: ArchiveModel = {
    task: { ids: [], entities: {} },
    timeTracking: { project: {}, tag: {} },
    lastTimeTrackingFlush: 0,
  };
  let service: OperationLogUploadService;
  let mockOpLogStore: jasmine.SpyObj<OperationLogStoreService>;
  let mockLockService: jasmine.SpyObj<LockService>;
  let mockStateSnapshotService: jasmine.SpyObj<StateSnapshotService>;
  let mockResolver: jasmine.SpyObj<SupersededOperationResolverService>;
  let mockRepairOperationService: jasmine.SpyObj<RepairOperationService>;

  const createMockEntry = (
    seq: number,
    id: string,
    clientId: string,
    timestamp: number = Date.now(),
  ): OperationLogEntry => ({
    seq,
    op: {
      id,
      clientId,
      actionType: '[Task] Add' as ActionType,
      opType: OpType.Create,
      entityType: 'TASK',
      entityId: `task-${id}`,
      payload: {},
      vectorClock: { [clientId]: 1 },
      timestamp,
      schemaVersion: 1,
    },
    appliedAt: Date.now(),
    source: 'local',
  });

  beforeEach(() => {
    mockOpLogStore = jasmine.createSpyObj('OperationLogStoreService', [
      'getUnsynced',
      'getLatestFullStateOpEntry',
      'getLatestRejectedFullStateOpEntry',
      'markSynced',
      'markRejected',
      'deleteOpsWhere',
    ]);
    mockLockService = jasmine.createSpyObj('LockService', ['request']);
    mockStateSnapshotService = jasmine.createSpyObj('StateSnapshotService', [
      'getStateSnapshotForOperationLog',
      'getStateSnapshotWithArchiveIntegrity',
    ]);
    mockStateSnapshotService.getStateSnapshotForOperationLog.and.returnValue({
      task: { ids: [], entities: {} },
    } as any);
    mockStateSnapshotService.getStateSnapshotWithArchiveIntegrity.and.callFake(
      async () => ({
        snapshot: {
          ...mockStateSnapshotService.getStateSnapshotForOperationLog(),
          archiveYoung: DEFAULT_ARCHIVE,
          archiveOld: DEFAULT_ARCHIVE,
        },
        taskDataUnmodified: true,
      }),
    );

    // Default mock implementations
    mockLockService.request.and.callFake(async <T>(_name: string, fn: () => Promise<T>) =>
      fn(),
    );
    mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([]));
    mockOpLogStore.getLatestFullStateOpEntry.and.resolveTo(undefined);
    mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(undefined);
    mockOpLogStore.markSynced.and.returnValue(Promise.resolve());
    mockOpLogStore.deleteOpsWhere.and.returnValue(Promise.resolve());

    mockResolver = jasmine.createSpyObj('SupersededOperationResolverService', [
      'reissueCrossedPendingReorders',
    ]);
    mockResolver.reissueCrossedPendingReorders.and.resolveTo({
      created: 0,
      deferredOpIds: [],
    });

    mockRepairOperationService = jasmine.createSpyObj('RepairOperationService', [
      'rebaseStaleRepair',
    ]);
    mockRepairOperationService.rebaseStaleRepair.and.resolveTo(100);

    TestBed.configureTestingModule({
      providers: [
        OperationLogUploadService,
        { provide: SupersededOperationResolverService, useValue: mockResolver },
        { provide: RepairOperationService, useValue: mockRepairOperationService },
        provideMockStore(),
        { provide: OperationLogStoreService, useValue: mockOpLogStore },
        { provide: LockService, useValue: mockLockService },
        { provide: StateSnapshotService, useValue: mockStateSnapshotService },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          // Narrow stub: without a fenceEpoch the #9074 assert is a no-op.
          provide: SyncProviderManager,
          useValue: { assertSyncEpochUnchanged: () => undefined },
        },
      ],
    });

    service = TestBed.inject(OperationLogUploadService);
  });

  describe('uploadPendingOps', () => {
    it('should return empty result when no sync provider', async () => {
      const result = await service.uploadPendingOps(null as any);

      expect(result).toEqual({
        uploadedCount: 0,
        rejectedCount: 0,
        piggybackedOps: [],
        rejectedOps: [],
      });
    });

    describe('API-based sync', () => {
      let mockApiProvider: jasmine.SpyObj<
        SyncProviderBase<SyncProviderId> & OperationSyncCapable
      >;

      beforeEach(() => {
        mockApiProvider = jasmine.createSpyObj('ApiSyncProvider', [
          'getLastServerSeq',
          'uploadOps',
          'downloadOps',
          'setLastServerSeq',
          'supportsCausalRepairSnapshots',
        ]);
        mockApiProvider.supportsOperationSync = true;
        mockApiProvider.providerMode = 'superSyncOps';
        // Add privateCfg mock for E2E encryption support
        (mockApiProvider as any).privateCfg = {
          load: jasmine
            .createSpy('privateCfg.load')
            .and.returnValue(Promise.resolve(null)),
        };

        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [],
            latestSeq: 0,
            newOps: [],
          }),
        );
        mockApiProvider.setLastServerSeq.and.returnValue(Promise.resolve());
        (mockApiProvider.supportsCausalRepairSnapshots as jasmine.Spy).and.returnValue(
          true,
        );
      });

      describe('time delta upload receipts', () => {
        for (const receiptKind of [
          'matching',
          'different-content',
          'absent',
          'failed',
        ] as const) {
          it(`handles a ${receiptKind} receipt without weakening id collision rejection`, async () => {
            const entry = createMockEntry(1, 'delta', 'client1');
            entry.op = {
              ...entry.op,
              actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
              opType: OpType.Update,
              payload: { taskId: entry.op.entityId, duration: 3000, date: '2026-10-03' },
              vectorClock: { client1: 3, remote: 2 },
            };
            const original = { ...entry.op, vectorClock: { client1: 1 } };
            mockOpLogStore.getUnsynced.and.resolveTo([entry]);
            mockApiProvider.uploadOps.and.resolveTo({
              results: [
                { opId: entry.op.id, accepted: false, errorCode: 'INVALID_OP_ID' },
              ],
              latestSeq: 1,
            });
            if (receiptKind === 'failed') {
              mockApiProvider.downloadOps.and.rejectWith(new Error('offline'));
              await expectAsync(
                service.uploadPendingOps(mockApiProvider),
              ).toBeRejectedWithError('offline');
              expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
              return;
            }
            mockApiProvider.downloadOps.and.resolveTo({
              ops:
                receiptKind === 'absent'
                  ? []
                  : [
                      {
                        serverSeq: 1,
                        receivedAt: 1,
                        op:
                          receiptKind === 'matching'
                            ? original
                            : { ...original, payload: { duration: 9000 } },
                      },
                    ],
              hasMore: false,
              latestSeq: 1,
            });
            const result = await service.uploadPendingOps(mockApiProvider);
            if (receiptKind === 'matching') {
              expect(result.uploadedCount).toBe(1);
              expect(result.rejectedOps).toEqual([]);
              expect(mockOpLogStore.markSynced.calls.first().args[0]).toEqual([1]);
              expect(
                mockOpLogStore.markSynced.calls.first().args[1]?.get(original.id),
              ).toEqual(jasmine.objectContaining(original));
              mockOpLogStore.markSynced.calls.reset();
              const deferred = await service.uploadPendingOps(mockApiProvider, {
                deferAcknowledgement: true,
              });
              expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
              expect(deferred.pendingAcknowledgementSeqs).toEqual([1]);
              expect(deferred.pendingAcknowledgementOriginals?.get(original.id)).toEqual(
                jasmine.objectContaining(original),
              );
            } else {
              expect(result.uploadedCount).toBe(0);
              expect(result.rejectedOps[0].errorCode).toBe('INVALID_OP_ID');
              expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
            }
          });
        }
      });

      describe('crossed pending orders (#10377)', () => {
        const orderEntry = (seq: number, id: string): OperationLogEntry => ({
          ...createMockEntry(seq, id, 'client-1'),
          op: {
            ...createMockEntry(seq, id, 'client-1').op,
            actionType: ActionType.NOTE_UPDATE_ORDER,
            opType: OpType.Move,
            entityType: 'NOTE',
            entityId: 'n1',
            entityIds: ['n1', 'n2'],
            payload: {
              actionPayload: {
                ids: ['n1', 'n2'],
                activeContextType: 'PROJECT',
                activeContextId: 'p1',
              },
              entityChanges: [],
            },
          },
        });

        it('reissues first and holds back an order whose reissue must wait', async () => {
          mockOpLogStore.getUnsynced.and.resolveTo([
            orderEntry(1, 'order-1'),
            createMockEntry(2, 'op-2', 'client-1'),
          ]);
          mockResolver.reissueCrossedPendingReorders.and.resolveTo({
            created: 0,
            deferredOpIds: ['order-1'],
          });

          await service.uploadPendingOps(mockApiProvider);

          expect(mockResolver.reissueCrossedPendingReorders).toHaveBeenCalledTimes(1);
          const uploaded = mockApiProvider.uploadOps.calls
            .allArgs()
            .flatMap(([ops]) => ops.map((op) => op.id));
          expect(uploaded).toEqual(['op-2']);
        });

        // #11139: a section delete can cross a pending cross-section move.
        it('reissues first when a cross-section move is pending', async () => {
          const moveEntry: OperationLogEntry = {
            ...createMockEntry(1, 'move-1', 'client-1'),
            op: {
              ...createMockEntry(1, 'move-1', 'client-1').op,
              actionType: ActionType.SECTION_ADD_TASK,
              opType: OpType.Move,
              entityType: 'SECTION',
              entityId: 's1',
              entityIds: ['s1', 's2'],
              payload: {
                actionPayload: {
                  sectionId: 's2',
                  taskId: 't1',
                  afterTaskId: null,
                  sourceSectionId: 's1',
                },
                entityChanges: [],
              },
            },
          };
          mockOpLogStore.getUnsynced.and.resolveTo([moveEntry]);
          mockResolver.reissueCrossedPendingReorders.and.resolveTo({
            created: 0,
            deferredOpIds: ['move-1'],
          });

          await service.uploadPendingOps(mockApiProvider);

          expect(mockResolver.reissueCrossedPendingReorders).toHaveBeenCalledTimes(1);
          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        });

        it('does not look for crossings without a pending order', async () => {
          mockOpLogStore.getUnsynced.and.resolveTo([
            createMockEntry(1, 'op-1', 'client-1'),
          ]);

          await service.uploadPendingOps(mockApiProvider);

          expect(mockResolver.reissueCrossedPendingReorders).not.toHaveBeenCalled();
        });
      });

      it('should use API upload for operation-sync-capable providers', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 1,
            newOps: [],
          }),
        );

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadOps).toHaveBeenCalled();
      });

      // Regression guard for GHSA-9v8x-68pf-p5x7: a provider that mandates E2E
      // encryption (SuperSync) must never upload plaintext ops. During first-time
      // setup the config has no encryption key yet, so the initial sync used to
      // push all local ops to the server in cleartext.
      describe('encryption-mandatory provider without a key (GHSA-9v8x-68pf-p5x7)', () => {
        beforeEach(() => {
          (mockApiProvider as any).isEncryptionMandatory = true;
          (mockApiProvider as any).getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve(undefined));
          mockOpLogStore.getUnsynced.and.returnValue(
            Promise.resolve([
              createMockEntry(1, 'op-1', 'client-1'),
              createMockEntry(2, 'op-2', 'client-1'),
            ]),
          );
        });

        it('does NOT upload any ops when no key is configured yet', async () => {
          await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        });

        it('leaves pending ops unsynced (does NOT mark them synced)', async () => {
          await service.uploadPendingOps(mockApiProvider);

          // Must stay unsynced so they upload (encrypted) once encryption is set up.
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
        });

        it('returns a result flagged encryptionRequiredKeyMissing (so the caller does not claim IN_SYNC)', async () => {
          const result = await service.uploadPendingOps(mockApiProvider);

          // Pending ops remained unsynced. The flag distinguishes this from a genuine
          // "nothing to upload" so the wrapper reports an honest not-in-sync status.
          expect(result).toEqual({
            uploadedCount: 0,
            rejectedCount: 0,
            piggybackedOps: [],
            rejectedOps: [],
            encryptionRequiredKeyMissing: true,
          });
        });

        it('uploads (encrypted) once a key becomes available', async () => {
          (mockApiProvider as any).getEncryptKey.and.returnValue(
            Promise.resolve('the-key'),
          );
          mockApiProvider.uploadOps.and.returnValue(
            Promise.resolve({
              results: [
                { opId: 'op-1', accepted: true },
                { opId: 'op-2', accepted: true },
              ],
              latestSeq: 2,
              newOps: [],
            }),
          );

          await service.uploadPendingOps(mockApiProvider);

          // Guard no longer blocks once a usable key exists; the ops are uploaded
          // (encrypted by the encryption service, covered by its own specs).
          expect(mockApiProvider.uploadOps).toHaveBeenCalled();
        });
      });

      // Regression guard for GHSA-9544-hjjr-fg8h: file-based providers encrypt
      // inside the adapter (no getEncryptKey), so the mandatory-encryption guard
      // above cannot see their missing key. When encryption is enabled for the
      // provider but the key is gone (dropped credentials), the upload must fail
      // CLOSED before either loop — never plaintext, never a permanent reject.
      describe('file-based provider with encryption enabled but key missing (GHSA-9544-hjjr-fg8h)', () => {
        beforeEach(() => {
          // File-based: no getEncryptKey, not mandatory; exposes the intent hooks.
          delete (mockApiProvider as any).getEncryptKey;
          (mockApiProvider as any).isEncryptionMandatory = undefined;
          (mockApiProvider as any).isEncryptionKeyMissing = jasmine
            .createSpy('isEncryptionKeyMissing')
            .and.returnValue(Promise.resolve(true));
          mockOpLogStore.getUnsynced.and.returnValue(
            Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
          );
        });

        it('throws EncryptNoPasswordError and uploads nothing', async () => {
          await expectAsync(
            service.uploadPendingOps(mockApiProvider),
          ).toBeRejectedWithError(EncryptNoPasswordError);

          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        });

        it('does NOT permanently reject the pending ops', async () => {
          await expectAsync(service.uploadPendingOps(mockApiProvider)).toBeRejected();

          // Left unsynced for retry once the key is restored — not markRejected.
          expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
        });

        it('uploads normally once the key is restored', async () => {
          (mockApiProvider as any).isEncryptionKeyMissing.and.returnValue(
            Promise.resolve(false),
          );
          mockApiProvider.uploadOps.and.returnValue(
            Promise.resolve({
              results: [{ opId: 'op-1', accepted: true }],
              latestSeq: 1,
              newOps: [],
            }),
          );

          await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.uploadOps).toHaveBeenCalled();
        });
      });

      it('still uploads plaintext for providers that do NOT mandate encryption', async () => {
        // File-based providers leave isEncryptionMandatory unset — unencrypted
        // sync is a legitimate user choice there, so the guard must not fire.
        (mockApiProvider as any).getEncryptKey = jasmine
          .createSpy('getEncryptKey')
          .and.returnValue(Promise.resolve(undefined));
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 1,
            newOps: [],
          }),
        );

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadOps).toHaveBeenCalled();
      });

      it('should acquire lock before uploading', async () => {
        await service.uploadPendingOps(mockApiProvider);

        expect(mockLockService.request).toHaveBeenCalledWith(
          'sp_op_log_upload',
          jasmine.any(Function),
        );
      });

      it('should capture and pass file state under the operation-log lock', async () => {
        const heldLocks: string[] = [];
        mockLockService.request.and.callFake(
          async <T>(name: string, fn: () => Promise<T>) => {
            heldLocks.push(name);
            try {
              return await fn();
            } finally {
              heldLocks.pop();
            }
          },
        );
        mockStateSnapshotService.getStateSnapshotWithArchiveIntegrity.and.callFake(
          async () => {
            expect(heldLocks).toEqual([
              'sp_op_log_upload',
              'sp_op_log',
              'sp_task_archive',
            ]);
            return {
              snapshot: {
                ...mockStateSnapshotService.getStateSnapshotForOperationLog(),
                archiveYoung: DEFAULT_ARCHIVE,
                archiveOld: DEFAULT_ARCHIVE,
              },
              taskDataUnmodified: true,
            };
          },
        );
        mockApiProvider.providerMode = 'fileSnapshotOps';
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 1,
            newOps: [],
          }),
        );

        await service.uploadPendingOps(mockApiProvider);

        const operationLockCall = mockLockService.request.calls
          .allArgs()
          .find(([name]) => name === 'sp_op_log');
        expect(operationLockCall).toBeDefined();
        expect(
          mockStateSnapshotService.getStateSnapshotWithArchiveIntegrity,
        ).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps.calls.mostRecent().args[3]).toEqual({
          kind: 'capturedFileState',
          taskArchiveSnapshotVersion: 1,
          state: { task: { ids: [], entities: {} } },
          archiveYoung: DEFAULT_ARCHIVE,
          archiveOld: DEFAULT_ARCHIVE,
        });
      });

      it('skips file state and archive capture when there are no pending ops', async () => {
        mockApiProvider.providerMode = 'fileSnapshotOps';

        await service.uploadPendingOps(mockApiProvider);

        expect(
          mockStateSnapshotService.getStateSnapshotForOperationLog,
        ).not.toHaveBeenCalled();
        expect(
          mockStateSnapshotService.getStateSnapshotWithArchiveIntegrity,
        ).not.toHaveBeenCalled();
        expect(
          mockLockService.request.calls.allArgs().map(([name]) => name),
        ).not.toContain('sp_task_archive');
      });

      it('keeps the raw active cutoff without reading archives for a split upload hint', async () => {
        mockApiProvider.providerMode = 'fileSnapshotOps';
        Object.assign(mockApiProvider, { requiresTaskArchiveSnapshot: () => false });
        mockOpLogStore.getUnsynced.and.resolveTo([
          createMockEntry(1, 'op-1', 'client-1'),
        ]);
        const raw = mockStateSnapshotService.getStateSnapshotForOperationLog();
        mockStateSnapshotService.getStateSnapshotForOperationLog.calls.reset();
        mockStateSnapshotService.getStateSnapshotForOperationLog.and.callFake(() => {
          expect(mockLockService.request.calls.mostRecent().args[0]).toBe('sp_op_log');
          return raw;
        });

        await service.uploadPendingOps(mockApiProvider);

        expect(
          mockStateSnapshotService.getStateSnapshotWithArchiveIntegrity,
        ).not.toHaveBeenCalled();
        expect(
          mockStateSnapshotService.getStateSnapshotForOperationLog,
        ).toHaveBeenCalledTimes(1);
        expect(mockApiProvider.uploadOps.calls.mostRecent().args[3]).toBe(raw);
      });

      it('keeps coherent capture when the file upload hint explicitly requires it', async () => {
        mockApiProvider.providerMode = 'fileSnapshotOps';
        Object.assign(mockApiProvider, { requiresTaskArchiveSnapshot: () => true });
        mockOpLogStore.getUnsynced.and.resolveTo([
          createMockEntry(1, 'op-1', 'client-1'),
        ]);

        await service.uploadPendingOps(mockApiProvider);

        expect(
          mockStateSnapshotService.getStateSnapshotWithArchiveIntegrity,
        ).toHaveBeenCalledTimes(1);
        expect(mockApiProvider.uploadOps.calls.mostRecent().args[3]).toEqual(
          jasmine.objectContaining({
            kind: 'capturedFileState',
            taskArchiveSnapshotVersion: 1,
          }),
        );
      });

      it('should return empty result when no pending ops', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([]));

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result).toEqual({
          uploadedCount: 0,
          rejectedCount: 0,
          piggybackedOps: [],
          rejectedOps: [],
        });
      });

      it('should upload pending operations', async () => {
        const pendingOps = [
          createMockEntry(1, 'op-1', 'client-1'),
          createMockEntry(2, 'op-2', 'client-1'),
        ];
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [
              { opId: 'op-1', accepted: true },
              { opId: 'op-2', accepted: true },
            ],
            latestSeq: 10,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result.uploadedCount).toBe(2);
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1, 2]);
      });

      describe('genesis ops are never uploaded (#9921)', () => {
        const createGenesisEntry = (
          seq: number,
          entityType: 'MIGRATION' | 'RECOVERY',
        ): OperationLogEntry => {
          const entry = createMockEntry(seq, `genesis-${seq}`, 'client-1');
          return {
            ...entry,
            op: {
              ...entry.op,
              actionType: ActionType.MIGRATION_GENESIS_IMPORT,
              opType: OpType.Batch,
              entityType,
              entityId: '*',
            },
          };
        };

        it('marks genesis ops synced locally and uploads only the ordinary ops', async () => {
          const genesis = createGenesisEntry(1, 'MIGRATION');
          const regular = createMockEntry(2, 'op-2', 'client-1');
          mockOpLogStore.getUnsynced.and.resolveTo([genesis, regular]);
          mockApiProvider.uploadOps.and.resolveTo({
            results: [{ opId: 'op-2', accepted: true }],
            latestSeq: 10,
            newOps: [],
          });

          const result = await service.uploadPendingOps(mockApiProvider);

          const uploadedIds = (
            mockApiProvider.uploadOps.calls.mostRecent().args[0] as { id: string }[]
          ).map((op) => op.id);
          expect(uploadedIds).toEqual(['op-2']);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([2]);
          expect(result.uploadedCount).toBe(1);
        });

        it('uploads nothing for a client whose only pending op is a RECOVERY genesis', async () => {
          mockOpLogStore.getUnsynced.and.resolveTo([createGenesisEntry(1, 'RECOVERY')]);

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
          expect(result.uploadedCount).toBe(0);
        });

        it('leaves the genesis op pending while the mandatory-encryption guard blocks the upload', async () => {
          // The pending genesis op is what keeps the incoming-import gate armed
          // until this client can actually upload; acknowledging it before the
          // guard would let a later remote SYNC_IMPORT replace local state silently.
          (mockApiProvider as any).isEncryptionMandatory = true;
          (mockApiProvider as any).getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.resolveTo(undefined);
          mockOpLogStore.getUnsynced.and.resolveTo([
            createGenesisEntry(1, 'MIGRATION'),
            createMockEntry(2, 'op-2', 'client-1'),
          ]);

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
          expect(result.encryptionRequiredKeyMissing).toBe(true);
        });

        it('keeps uploading genesis ops on file-based providers (the ops upload writes the snapshot)', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          mockOpLogStore.getUnsynced.and.resolveTo([createGenesisEntry(1, 'MIGRATION')]);
          mockApiProvider.uploadOps.and.resolveTo({
            results: [{ opId: 'genesis-1', accepted: true }],
            latestSeq: 1,
            newOps: [],
          });

          const result = await service.uploadPendingOps(mockApiProvider);

          const uploadedIds = (
            mockApiProvider.uploadOps.calls.mostRecent().args[0] as { id: string }[]
          ).map((op) => op.id);
          expect(uploadedIds).toEqual(['genesis-1']);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
          expect(result.uploadedCount).toBe(1);
        });

        it('keeps the genesis op pending when its own SYNC_IMPORT is dropped on SYNC_IMPORT_EXISTS', async () => {
          // Two legacy clients seed the same empty server at once: the loser's
          // import is dropped, and its still-pending genesis op is what makes the
          // next cycle's incoming-import gate prompt instead of applying the
          // winner's import silently.
          const genesis = createGenesisEntry(1, 'MIGRATION');
          const ownImport: OperationLogEntry = {
            ...createMockEntry(2, 'my-import', 'client-1'),
            op: {
              ...createMockEntry(2, 'my-import', 'client-1').op,
              actionType: ActionType.LOAD_ALL_DATA,
              opType: OpType.SyncImport,
              entityType: 'ALL',
              entityId: undefined,
              payload: {
                task: { ids: [], entities: {} },
                project: { ids: [], entities: {} },
                tag: { ids: [], entities: {} },
                globalConfig: {},
              },
            },
          };
          mockOpLogStore.getUnsynced.and.resolveTo([genesis, ownImport]);
          (mockApiProvider as any).uploadSnapshot = jasmine
            .createSpy('uploadSnapshot')
            .and.resolveTo({
              accepted: false,
              error: 'A SYNC_IMPORT already exists',
              errorCode: 'SYNC_IMPORT_EXISTS',
            });

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockOpLogStore.deleteOpsWhere).toHaveBeenCalled();
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          expect(result.uploadedCount).toBe(0);
        });

        it('routes the genesis acknowledgement through the deferred-ack path', async () => {
          const genesis = createGenesisEntry(1, 'MIGRATION');
          const regular = createMockEntry(2, 'op-2', 'client-1');
          mockOpLogStore.getUnsynced.and.resolveTo([genesis, regular]);
          mockApiProvider.uploadOps.and.resolveTo({
            results: [{ opId: 'op-2', accepted: true }],
            latestSeq: 10,
            newOps: [],
          });

          const result = await service.uploadPendingOps(mockApiProvider, {
            deferAcknowledgement: true,
          });

          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
          // The pre-captured snapshot keeps the genesis op so the piggyback
          // conflict gate still counts it as pending local work this round.
          expect(result.selectedPendingOps).toEqual([genesis, regular]);
          expect(result.pendingAcknowledgementSeqs).toEqual([1, 2]);
        });
      });

      it('should defer acknowledgements and return the exact selected batch for piggyback resolution', async () => {
        const pendingOps = [
          createMockEntry(1, 'op-1', 'client-1'),
          createMockEntry(2, 'op-2', 'client-1'),
        ];
        mockOpLogStore.getUnsynced.and.resolveTo(pendingOps);
        mockApiProvider.uploadOps.and.resolveTo({
          results: [
            { opId: 'op-1', accepted: true },
            { opId: 'op-2', accepted: true },
          ],
          latestSeq: 10,
          newOps: [],
        });

        const result = await service.uploadPendingOps(mockApiProvider, {
          deferAcknowledgement: true,
        });

        expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
        expect(result.selectedPendingOps).toEqual(pendingOps);
        expect(result.pendingAcknowledgementSeqs).toEqual([1, 2]);
      });

      it('should mark accepted seqs correctly when server results are out of order', async () => {
        const pendingOps = [
          createMockEntry(1, 'op-1', 'client-1'),
          createMockEntry(2, 'op-2', 'client-1'),
          createMockEntry(3, 'op-3', 'client-1'),
        ];
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [
              { opId: 'op-3', accepted: true },
              { opId: 'op-1', accepted: true },
              { opId: 'op-2', accepted: false, error: 'conflict' },
            ],
            latestSeq: 10,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result.uploadedCount).toBe(2);
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([3, 1]);
      });

      it('should strip local sync schedule settings from regular config ops before upload', async () => {
        const entry = createMockEntry(1, 'op-1', 'client-1');
        entry.op.actionType = ActionType.GLOBAL_CONFIG_UPDATE_SECTION;
        entry.op.entityType = 'GLOBAL_CONFIG';
        entry.op.payload = {
          actionPayload: {
            sectionKey: 'sync',
            sectionCfg: {
              syncInterval: 300000,
              isManualSyncOnly: true,
              isCompressionEnabled: true,
            },
          },
          entityChanges: [],
        };
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 1,
            newOps: [],
          }),
        );

        await service.uploadPendingOps(mockApiProvider);

        const uploadedOps = mockApiProvider.uploadOps.calls.mostRecent().args[0];
        const payload = uploadedOps[0].payload as {
          actionPayload: { sectionCfg: Record<string, unknown> };
        };

        expect(payload.actionPayload.sectionCfg).toEqual({
          isCompressionEnabled: true,
        });
      });

      it('should keep delete snapshots local instead of uploading them', async () => {
        const entry = createMockEntry(1, 'op-1', 'client-1');
        entry.op.actionType = ActionType.TASK_SHARED_DELETE_MULTIPLE;
        entry.op.opType = OpType.Delete;
        entry.op.entityType = 'TASK';
        entry.op.entityId = 'task-1';
        entry.op.entityIds = ['task-1'];
        entry.op.payload = {
          actionPayload: {
            taskIds: ['task-1'],
            tasks: [{ id: 'task-1', title: 'local recovery snapshot' }],
            calendarAutoImportDismissals: [
              { issueProviderId: 'calendar-1', issueId: 'event-1' },
            ],
          },
          entityChanges: [],
        };
        mockOpLogStore.getUnsynced.and.resolveTo([entry]);
        mockApiProvider.uploadOps.and.resolveTo({
          results: [{ opId: 'op-1', accepted: true }],
          latestSeq: 1,
          newOps: [],
        });

        await service.uploadPendingOps(mockApiProvider);

        const uploadedOps = mockApiProvider.uploadOps.calls.mostRecent().args[0];
        expect(uploadedOps[0].payload).toEqual({
          actionPayload: {
            taskIds: ['task-1'],
            calendarAutoImportDismissals: [
              { issueProviderId: 'calendar-1', issueId: 'event-1' },
            ],
          },
          entityChanges: [],
        });
        expect(entry.op.payload).toEqual({
          actionPayload: {
            taskIds: ['task-1'],
            tasks: [{ id: 'task-1', title: 'local recovery snapshot' }],
            calendarAutoImportDismissals: [
              { issueProviderId: 'calendar-1', issueId: 'event-1' },
            ],
          },
          entityChanges: [],
        });
      });

      it('should not upload regular config ops that only contain local sync schedule settings', async () => {
        const entry = createMockEntry(1, 'op-1', 'client-1');
        entry.op.actionType = ActionType.GLOBAL_CONFIG_UPDATE_SECTION;
        entry.op.entityType = 'GLOBAL_CONFIG';
        entry.op.payload = {
          actionPayload: {
            sectionKey: 'sync',
            sectionCfg: {
              syncInterval: 300000,
              isManualSyncOnly: true,
            },
          },
          entityChanges: [],
        };
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
        expect(result.uploadedCount).toBe(1);
      });

      it('should strip local-only sync settings from GLOBAL_CONFIG LWW replacements (#8956)', async () => {
        const entry = createMockEntry(1, 'op-1', 'client-1');
        entry.op.actionType = '[GLOBAL_CONFIG] LWW Update' as ActionType;
        entry.op.entityType = 'GLOBAL_CONFIG';
        entry.op.entityId = '*';
        entry.op.opType = OpType.Update;
        entry.op.payload = {
          actionPayload: {
            misc: { isDisableAnimations: true },
            sync: {
              syncProvider: 'webDav',
              syncInterval: 300000,
              isManualSyncOnly: true,
              isEnabled: true,
              isEncryptionEnabled: true,
              isCompressionEnabled: true,
            },
          },
          entityChanges: [],
          lwwUpdateMode: 'replace',
        };
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 1,
            newOps: [],
          }),
        );

        await service.uploadPendingOps(mockApiProvider);

        const uploadedOps = mockApiProvider.uploadOps.calls.mostRecent().args[0];
        const payload = uploadedOps[0].payload as {
          actionPayload: { sync: Record<string, unknown> };
          lwwUpdateMode: string;
        };
        expect(payload.lwwUpdateMode).toBe('replace');
        expect(payload.actionPayload.sync).toEqual({
          syncProvider: null,
          isEnabled: true,
          isEncryptionEnabled: true,
          isCompressionEnabled: true,
        });
      });

      it('should update last server seq after upload', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 42,
            newOps: [],
          }),
        );

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.setLastServerSeq).toHaveBeenCalledWith(42);
      });

      it('should return rejected operations info (not mark them rejected)', async () => {
        const pendingOps = [
          createMockEntry(1, 'op-1', 'client-1'),
          createMockEntry(2, 'op-2', 'client-1'),
        ];
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [
              { opId: 'op-1', accepted: true },
              { opId: 'op-2', accepted: false, error: 'duplicate' },
            ],
            latestSeq: 10,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result.uploadedCount).toBe(1);
        expect(result.rejectedCount).toBe(1);
        expect(result.rejectedOps.length).toBe(1);
        expect(result.rejectedOps[0].opId).toBe('op-2');
        expect(result.rejectedOps[0].error).toBe('duplicate');
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
        // Should NOT mark rejected - that's the sync service's responsibility
        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
      });

      it('should return piggybacked operations', async () => {
        const piggybackedOp = {
          id: 'remote-op',
          clientId: 'otherClient',
          actionType: '[Task] Update' as ActionType,
          opType: OpType.Update,
          entityType: 'TASK',
          entityId: 'task-1',
          payload: {},
          vectorClock: { otherClient: 5 },
          timestamp: Date.now(),
          schemaVersion: 1,
        };
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 10,
            newOps: [
              {
                serverSeq: 5,
                receivedAt: Date.now(),
                op: piggybackedOp,
              },
            ],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result.piggybackedOps.length).toBe(1);
        expect(result.piggybackedOps[0].id).toBe('remote-op');
      });

      it('should batch large uploads', async () => {
        // Create 50 pending ops to test batching (max 25 per request = 2 batches)
        const pendingOps = Array.from({ length: 50 }, (_, i) =>
          createMockEntry(i + 1, `op-${i}`, 'client-1'),
        );
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));
        mockApiProvider.uploadOps.and.callFake(async (ops) => ({
          results: ops.map((op) => ({ opId: op.id, accepted: true })),
          latestSeq: 50,
          newOps: [],
        }));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadOps).toHaveBeenCalledTimes(2);
      });

      describe('piggyback sequence handling', () => {
        it('should handle hasMorePiggyback=true with empty newOps array', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(40));
          mockOpLogStore.getUnsynced.and.returnValue(
            Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
          );
          mockApiProvider.uploadOps.and.returnValue(
            Promise.resolve({
              results: [{ opId: 'op-1', accepted: true }],
              latestSeq: 100,
              newOps: [], // Empty - no piggybacked ops
              hasMorePiggyback: true, // But server indicates more exist
            }),
          );

          const result = await service.uploadPendingOps(mockApiProvider);

          // Should keep lastServerSeq at initial value to trigger download
          expect(mockApiProvider.setLastServerSeq).toHaveBeenCalledWith(40);
          expect(result.hasMorePiggyback).toBe(true);
        });

        it('should use max piggybacked op serverSeq when hasMorePiggyback=true', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(40));
          mockOpLogStore.getUnsynced.and.returnValue(
            Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
          );
          mockApiProvider.uploadOps.and.returnValue(
            Promise.resolve({
              results: [{ opId: 'op-1', accepted: true }],
              latestSeq: 100,
              newOps: [
                {
                  serverSeq: 45,
                  receivedAt: Date.now(),
                  op: {
                    id: 'remote-1',
                    clientId: 'other',
                    actionType: '[Task] Update' as ActionType,
                    opType: OpType.Update,
                    entityType: 'TASK',
                    entityId: 't1',
                    payload: {},
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
                {
                  serverSeq: 50,
                  receivedAt: Date.now(),
                  op: {
                    id: 'remote-2',
                    clientId: 'other',
                    actionType: '[Task] Update' as ActionType,
                    opType: OpType.Update,
                    entityType: 'TASK',
                    entityId: 't2',
                    payload: {},
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMorePiggyback: true,
            }),
          );

          const result = await service.uploadPendingOps(mockApiProvider);

          // #8304: piggybacked ops were collected for the caller to apply, so the seq
          // persist is DEFERRED to the caller (no in-loop persist). The deferred value
          // is the max serverSeq from piggybacked ops (50), not latestSeq (100).
          expect(result.lastServerSeqToPersist).toBe(50);
          expect(mockApiProvider.setLastServerSeq).not.toHaveBeenCalled();
          expect(result.hasMorePiggyback).toBe(true);
        });

        it('should never regress sequence across multi-chunk uploads', async () => {
          // Create 50 ops to trigger 2 chunks (max 25 per request)
          const pendingOps = Array.from({ length: 50 }, (_, i) =>
            createMockEntry(i + 1, `op-${i}`, 'client-1'),
          );
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(40));
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));

          let callCount = 0;
          mockApiProvider.uploadOps.and.callFake(async (ops) => {
            callCount++;
            if (callCount === 1) {
              // First chunk: returns piggybacked ops with serverSeq 60
              return {
                results: ops.map((op) => ({ opId: op.id, accepted: true })),
                latestSeq: 100,
                newOps: [
                  {
                    serverSeq: 60,
                    receivedAt: Date.now(),
                    op: {
                      id: 'remote-1',
                      clientId: 'other',
                      actionType: '[Task] Update' as ActionType,
                      opType: OpType.Update,
                      entityType: 'TASK',
                      entityId: 't1',
                      payload: {},
                      vectorClock: {},
                      timestamp: Date.now(),
                      schemaVersion: 1,
                    },
                  },
                ],
                hasMorePiggyback: false, // No more piggyback for this chunk
              };
            } else {
              // Second chunk: returns empty piggyback with hasMorePiggyback=true
              // latestSeq is 50 (lower than chunk 1's stored 100!)
              return {
                results: ops.map((op) => ({ opId: op.id, accepted: true })),
                latestSeq: 50, // Lower than what chunk 1 stored
                newOps: [],
                hasMorePiggyback: true,
              };
            }
          });

          const result = await service.uploadPendingOps(mockApiProvider);

          // #8304: chunk 1 collected piggybacked ops, so the seq persist is deferred to
          // the caller for ALL subsequent chunks (no in-loop persist). The deferred value
          // must be the highest non-regressing seq (100), never regressing to chunk 2's 50.
          expect(mockApiProvider.setLastServerSeq).not.toHaveBeenCalled();
          expect(result.lastServerSeqToPersist).toBe(100);
          expect(result.hasMorePiggyback).toBe(true);
        });

        it('should track highest received sequence across chunks with hasMorePiggyback', async () => {
          // Create 50 ops to trigger 2 chunks (max 25 per request)
          const pendingOps = Array.from({ length: 50 }, (_, i) =>
            createMockEntry(i + 1, `op-${i}`, 'client-1'),
          );
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(40));
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));

          let callCount = 0;
          mockApiProvider.uploadOps.and.callFake(async (ops) => {
            callCount++;
            if (callCount === 1) {
              // First chunk: returns piggybacked ops with max serverSeq 55
              return {
                results: ops.map((op) => ({ opId: op.id, accepted: true })),
                latestSeq: 100,
                newOps: [
                  {
                    serverSeq: 50,
                    receivedAt: Date.now(),
                    op: {
                      id: 'remote-1',
                      clientId: 'other',
                      actionType: '[Task] Update' as ActionType,
                      opType: OpType.Update,
                      entityType: 'TASK',
                      entityId: 't1',
                      payload: {},
                      vectorClock: {},
                      timestamp: Date.now(),
                      schemaVersion: 1,
                    },
                  },
                  {
                    serverSeq: 55,
                    receivedAt: Date.now(),
                    op: {
                      id: 'remote-2',
                      clientId: 'other',
                      actionType: '[Task] Update' as ActionType,
                      opType: OpType.Update,
                      entityType: 'TASK',
                      entityId: 't2',
                      payload: {},
                      vectorClock: {},
                      timestamp: Date.now(),
                      schemaVersion: 1,
                    },
                  },
                ],
                hasMorePiggyback: true, // More ops exist
              };
            } else {
              // Second chunk: returns ops with lower serverSeq (45)
              return {
                results: ops.map((op) => ({ opId: op.id, accepted: true })),
                latestSeq: 100,
                newOps: [
                  {
                    serverSeq: 45, // Lower than chunk 1's max (55)
                    receivedAt: Date.now(),
                    op: {
                      id: 'remote-3',
                      clientId: 'other',
                      actionType: '[Task] Update' as ActionType,
                      opType: OpType.Update,
                      entityType: 'TASK',
                      entityId: 't3',
                      payload: {},
                      vectorClock: {},
                      timestamp: Date.now(),
                      schemaVersion: 1,
                    },
                  },
                ],
                hasMorePiggyback: true,
              };
            }
          });

          const result = await service.uploadPendingOps(mockApiProvider);

          // #8304: both chunks collected piggybacked ops, so the seq persist is deferred
          // to the caller. The deferred value tracks the highest received seq across
          // chunks (max(55, 45) = 55), never regressing to chunk 2's 45.
          expect(mockApiProvider.setLastServerSeq).not.toHaveBeenCalled();
          expect(result.lastServerSeqToPersist).toBe(55);
        });

        // #8304 regression: when a chunk receives NO piggybacked ops, the seq only
        // covers our own just-uploaded ops, so persisting in-loop carries no loss risk
        // and the caller has nothing to persist afterwards.
        it('should persist seq in-loop (not defer) when no piggybacked ops are received', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(40));
          mockOpLogStore.getUnsynced.and.returnValue(
            Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
          );
          mockApiProvider.uploadOps.and.returnValue(
            Promise.resolve({
              results: [{ opId: 'op-1', accepted: true }],
              latestSeq: 42,
              newOps: [],
            }),
          );

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.setLastServerSeq).toHaveBeenCalledWith(42);
          expect(result.lastServerSeqToPersist).toBeUndefined();
        });
      });
    });

    describe('full-state operation routing', () => {
      let mockApiProvider: jasmine.SpyObj<
        SyncProviderBase<SyncProviderId> & OperationSyncCapable
      >;

      const createFullStateEntry = (
        seq: number,
        id: string,
        clientId: string,
        opType: OpType,
      ): OperationLogEntry => ({
        seq,
        op: {
          id,
          clientId,
          actionType: '[Sync] Import' as ActionType,
          opType,
          entityType: 'ALL',
          entityId: undefined,
          payload: {
            task: { ids: [], entities: {} },
            project: { ids: [], entities: {} },
            tag: { ids: [], entities: {} },
            globalConfig: {},
          },
          vectorClock: { [clientId]: 1 },
          timestamp: Date.now(),
          schemaVersion: 1,
        },
        appliedAt: Date.now(),
        source: 'local',
      });

      beforeEach(() => {
        mockApiProvider = jasmine.createSpyObj('ApiSyncProvider', [
          'getLastServerSeq',
          'uploadOps',
          'setLastServerSeq',
          'uploadSnapshot',
          'supportsCausalRepairSnapshots',
        ]);
        mockApiProvider.supportsOperationSync = true;
        mockApiProvider.providerMode = 'superSyncOps';
        (mockApiProvider as any).privateCfg = {
          load: jasmine
            .createSpy('privateCfg.load')
            .and.returnValue(Promise.resolve(null)),
        };

        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({ results: [], latestSeq: 0, newOps: [] }),
        );
        mockApiProvider.setLastServerSeq.and.returnValue(Promise.resolve());
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({ accepted: true, serverSeq: 1 }),
        );
        (mockApiProvider.supportsCausalRepairSnapshots as jasmine.Spy).and.returnValue(
          true,
        );
      });

      it('should route SyncImport operations through snapshot endpoint', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.SyncImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
      });

      it('should route BackupImport operations through snapshot endpoint', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
      });

      it('should route Repair operations through snapshot endpoint', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.Repair);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
      });

      it('should use correct reason for SyncImport (initial)', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.SyncImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledWith(
          jasmine.anything(),
          'client-1',
          'initial',
          jasmine.anything(),
          jasmine.anything(),
          false, // isPayloadEncrypted
          'op-1', // op.id
          undefined, // isCleanSlate
          'SYNC_IMPORT', // snapshotOpType
          undefined, // syncImportReason
          undefined, // repairBaseServerSeq
        );
      });

      it('should use correct reason for BackupImport (recovery) with auto isCleanSlate', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledWith(
          jasmine.anything(),
          'client-1',
          'recovery',
          jasmine.anything(),
          jasmine.anything(),
          false, // isPayloadEncrypted
          'op-1', // op.id
          true, // isCleanSlate - auto true for BackupImport
          'BACKUP_IMPORT', // snapshotOpType
          undefined, // syncImportReason
          undefined, // repairBaseServerSeq
        );
      });

      it('should upload Repair without destructive clean-slate semantics', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.Repair);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledWith(
          jasmine.anything(),
          'client-1',
          'recovery',
          jasmine.anything(),
          jasmine.anything(),
          false, // isPayloadEncrypted
          'op-1', // op.id
          false, // REPAIR must preserve server history and concurrent work
          'REPAIR', // snapshotOpType
          undefined, // syncImportReason
          undefined, // repairBaseServerSeq
        );
      });

      it('should pass the server cursor captured with a Repair snapshot', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.Repair);
        entry.op.payload = {
          appDataComplete: entry.op.payload,
          repairSummary: {},
          repairBaseServerSeq: 17,
        };
        mockOpLogStore.getUnsynced.and.resolveTo([entry]);

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot.calls.mostRecent().args[10]).toBe(17);
      });

      it('should fail closed before sending Repair to a server without causal support', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.Repair);
        entry.op.payload = {
          appDataComplete: entry.op.payload,
          repairSummary: {},
          repairBaseServerSeq: 17,
        };
        mockOpLogStore.getUnsynced.and.resolveTo([entry]);
        (mockApiProvider.supportsCausalRepairSnapshots as jasmine.Spy).and.returnValue(
          false,
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).not.toHaveBeenCalled();
        expect(result.rejectedOps).toEqual([
          jasmine.objectContaining({
            opId: entry.op.id,
            errorCode: 'REPAIR_CAUSALITY_UNSUPPORTED',
          }),
        ]);
      });

      it('should mark full-state ops as synced after successful upload', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
      });

      it('should defer permanent full-state rejection to the central rejection handler', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({ accepted: false, error: 'Invalid payload structure' }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(1);
        expect(result.rejectedOps).toEqual([
          { opId: 'op-1', error: 'Invalid payload structure' },
        ]);
      });

      it('keeps a full-state op pending when the server requires an app update', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.reject(new ClientUpdateRequiredSPError()),
        );

        // Thrown, not returned as a result: a result would classify the op as
        // rejected, but the server refused this app version, not this op.
        await expectAsync(
          service.uploadPendingOps(mockApiProvider),
        ).toBeRejectedWithError(ClientUpdateRequiredSPError);
        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
      });

      it('should NOT mark full-state ops as rejected when snapshot fails with transient error (transaction rolled back)', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({
            accepted: false,
            error: 'Transaction rolled back due to internal error',
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // Should NOT be marked as rejected - transient errors should be retried
        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(0);
      });

      it('should NOT mark full-state ops as rejected when snapshot fails with timeout error', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({
            accepted: false,
            error: 'Transaction timeout - server busy, please retry',
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(0);
      });

      it('should NOT mark full-state ops as rejected when snapshot fails with network error', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({ accepted: false, error: 'Failed to fetch' }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(0);
      });

      it('should NOT mark full-state ops as rejected when snapshot fails with 500 error', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({
            accepted: false,
            error: 'SuperSync API error: 500 Internal Server Error',
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(0);
      });

      it('should NOT mark full-state ops as rejected when snapshot fails with 503 error', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({ accepted: false, error: '503 Service Unavailable' }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(0);
      });

      it('should NOT mark full-state ops as rejected when snapshot fails with 429 rate limit error', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.BackupImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({
            accepted: false,
            error:
              'HTTP 429 Too Many Requests \u2014 Too Many Requests \u2014 retry in 5 minutes',
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        expect(result.rejectedCount).toBe(0);
      });

      it('should mark regular ops as synced when full-state op is uploaded (ops before snapshot)', async () => {
        // Regular op seq 1 is BEFORE full-state op seq 2,
        // meaning the regular op was created before the snapshot and is included in it.
        const regularEntry = createMockEntry(1, 'op-0', 'client-1');
        const fullStateEntry = createFullStateEntry(
          2,
          'op-1',
          'client-1',
          OpType.BackupImport,
        );
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([regularEntry, fullStateEntry]),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // Full-state op goes via snapshot
        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        // Regular ops created BEFORE snapshot are marked as synced (already included)
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(result.uploadedCount).toBe(2);
        // markSynced called for full-state op (seq 2) and regular ops before snapshot (seq 1)
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([2]);
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
      });

      it('should mark regular ops as synced when Repair op is uploaded (ops before snapshot)', async () => {
        // Regular op seq 1 is BEFORE full-state op seq 2
        const regularEntry = createMockEntry(1, 'op-0', 'client-1');
        const fullStateEntry = createFullStateEntry(2, 'op-1', 'client-1', OpType.Repair);
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([regularEntry, fullStateEntry]),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // Full-state op goes via snapshot
        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        // Regular ops created BEFORE snapshot are marked as synced (already included)
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(result.uploadedCount).toBe(2);
        // markSynced called for full-state op (seq 2) and regular ops before snapshot (seq 1)
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([2]);
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
      });

      it('should upload regular ops created AFTER full-state snapshot', async () => {
        // Full-state op seq 1 is BEFORE regular op seq 2,
        // meaning the regular op was created AFTER the snapshot and is NOT included in it.
        const fullStateEntry = createFullStateEntry(
          1,
          'op-1',
          'client-1',
          OpType.BackupImport,
        );
        const regularEntry = createMockEntry(2, 'op-2', 'client-1');
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([fullStateEntry, regularEntry]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-2', accepted: true }],
            latestSeq: 2,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // Full-state op goes via snapshot
        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        // Regular op created AFTER snapshot must be uploaded separately
        expect(mockApiProvider.uploadOps).toHaveBeenCalled();
        expect(result.uploadedCount).toBe(2);
        // markSynced called for full-state op (seq 1) only; regular op synced via upload
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([2]);
      });

      it('should upload a post-snapshot op even when its UUIDv7 id sorts before the full-state op id (clock rollback)', async () => {
        // Wall-clock rollback regression: the regular op was created AFTER the
        // snapshot (seq 2 > seq 1) but got a lexically SMALLER UUIDv7 id
        // ('op-0' < 'op-1'). It is NOT in the frozen snapshot payload, so it
        // must be uploaded — never just marked synced.
        const fullStateEntry = createFullStateEntry(
          1,
          'op-1',
          'client-1',
          OpType.BackupImport,
        );
        const regularEntry = createMockEntry(2, 'op-0', 'client-1');
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([fullStateEntry, regularEntry]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-0', accepted: true }],
            latestSeq: 2,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps).toHaveBeenCalled();
        const uploadedOpIds = mockApiProvider.uploadOps.calls
          .mostRecent()
          .args[0].map((op) => op.id);
        expect(uploadedOpIds).toEqual(['op-0']);
        expect(result.uploadedCount).toBe(2);
      });

      it('should NOT auto-set isCleanSlate for SyncImport unlike BackupImport', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.SyncImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        const callArgs = mockApiProvider.uploadSnapshot.calls.mostRecent().args;
        // SyncImport should NOT get auto isCleanSlate=true (unlike BackupImport)
        expect(callArgs[7]).toBeUndefined();
      });

      it('should preserve clean-slate intent when retrying a FORCE_UPLOAD SyncImport', async () => {
        const entry = createFullStateEntry(
          1,
          'force-import',
          'client-1',
          OpType.SyncImport,
        );
        entry.op.syncImportReason = 'FORCE_UPLOAD';
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        const callArgs = mockApiProvider.uploadSnapshot.calls.mostRecent().args;
        expect(callArgs[7]).toBe(true);
      });

      describe('a clean-slate op queued behind an older full-state op', () => {
        const pendingRepairThenForceUpload = (): OperationLogEntry[] => {
          const repair = createFullStateEntry(
            1,
            'stuck-repair',
            'client-1',
            OpType.Repair,
          );
          const forceUpload = createFullStateEntry(
            2,
            'force-import',
            'client-1',
            OpType.SyncImport,
          );
          forceUpload.op.syncImportReason = 'FORCE_UPLOAD';
          return [repair, forceUpload];
        };

        it('uploads only the clean-slate op and marks both synced', async () => {
          mockOpLogStore.getUnsynced.and.resolveTo(pendingRepairThenForceUpload());

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledTimes(1);
          const callArgs = mockApiProvider.uploadSnapshot.calls.mostRecent().args;
          expect(callArgs[6]).toBe('force-import');
          expect(callArgs[7]).toBe(true);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1, 2]);
          expect(result.uploadedCount).toBe(1);
        });

        it('lets a BACKUP_IMPORT supersede an older pending REPAIR', async () => {
          const repair = createFullStateEntry(
            1,
            'stuck-repair',
            'client-1',
            OpType.Repair,
          );
          const restore = createFullStateEntry(
            2,
            'restore',
            'client-1',
            OpType.BackupImport,
          );
          mockOpLogStore.getUnsynced.and.resolveTo([repair, restore]);

          await service.uploadPendingOps(mockApiProvider);

          const uploadedOpIds = mockApiProvider.uploadSnapshot.calls
            .allArgs()
            .map((args) => args[6]);
          expect(uploadedOpIds).toEqual(['restore']);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1, 2]);
        });

        it('lets a SYNC_IMPORT uploaded as clean slate supersede an older pending REPAIR', async () => {
          // Encryption password change: a plain SYNC_IMPORT with isCleanSlate.
          const repair = createFullStateEntry(
            1,
            'stuck-repair',
            'client-1',
            OpType.Repair,
          );
          const reencrypted = createFullStateEntry(
            2,
            'reencrypted',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getUnsynced.and.resolveTo([repair, reencrypted]);

          await service.uploadPendingOps(mockApiProvider, { isCleanSlate: true });

          const uploadedOpIds = mockApiProvider.uploadSnapshot.calls
            .allArgs()
            .map((args) => args[6]);
          expect(uploadedOpIds).toEqual(['reencrypted']);
          expect(mockApiProvider.uploadSnapshot.calls.mostRecent().args[7]).toBe(true);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1, 2]);
        });

        it('keeps the older op pending when the clean-slate op is refused', async () => {
          mockOpLogStore.getUnsynced.and.resolveTo(pendingRepairThenForceUpload());
          mockApiProvider.uploadSnapshot.and.resolveTo({
            accepted: false,
            error: 'Invalid payload structure',
          });

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledTimes(1);
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
          expect(result.rejectedOps.map(({ opId }) => opId)).toEqual(['force-import']);
        });

        it('still uploads a full-state op queued after the clean-slate op', async () => {
          const pending = pendingRepairThenForceUpload();
          const laterRepair = createFullStateEntry(
            3,
            'later-repair',
            'client-1',
            OpType.Repair,
          );
          mockOpLogStore.getUnsynced.and.resolveTo([...pending, laterRepair]);

          await service.uploadPendingOps(mockApiProvider);

          const uploadedOpIds = mockApiProvider.uploadSnapshot.calls
            .allArgs()
            .map((args) => args[6]);
          expect(uploadedOpIds).toEqual(['force-import', 'later-repair']);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1, 2]);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([3]);
        });
      });

      it('should block dependent regular ops when a full-state op is rejected', async () => {
        const fullStateEntry = createFullStateEntry(
          1,
          'op-1',
          'client-1',
          OpType.BackupImport,
        );
        const regularEntry = createMockEntry(2, 'op-2', 'client-1');
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([fullStateEntry, regularEntry]),
        );
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({ accepted: false, error: 'Invalid payload structure' }),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-2', accepted: true }],
            latestSeq: 2,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // The central rejection handler still needs to see and classify the full-state op.
        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        // The regular op depends on the snapshot baseline and must remain pending.
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(result.uploadedCount).toBe(0);
        expect(result.rejectedCount).toBe(1);
      });

      it('should keep regular ops pending across sync cycles after an explicit import was rejected', async () => {
        const rejectedImport = createFullStateEntry(
          1,
          'rejected-import',
          'client-1',
          OpType.BackupImport,
        );
        rejectedImport.rejectedAt = Date.now();
        const dependentOp = createMockEntry(2, 'dependent-op', 'client-1');
        mockOpLogStore.getUnsynced.and.resolveTo([dependentOp]);
        mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(rejectedImport);
        mockApiProvider.uploadOps.and.resolveTo({
          results: [{ opId: dependentOp.op.id, accepted: true }],
          latestSeq: 2,
          newOps: [],
        });

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
        expect(result.uploadedCount).toBe(0);
        expect(result.blockedByRejectedFullState).toBe(true);
      });

      it('should retain the rejected-import barrier when no later ops are pending', async () => {
        const rejectedImport = createFullStateEntry(
          1,
          'rejected-import',
          'client-1',
          OpType.BackupImport,
        );
        rejectedImport.rejectedAt = Date.now();
        mockOpLogStore.getUnsynced.and.resolveTo([]);
        mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(rejectedImport);

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockOpLogStore.getLatestRejectedFullStateOpEntry).toHaveBeenCalled();
        expect(result.uploadedCount).toBe(0);
        expect(result.blockedByRejectedFullState).toBe(true);
      });

      it('should release the rejected-import barrier after a newer full-state upload succeeds', async () => {
        const rejectedImport = createFullStateEntry(
          1,
          'rejected-import',
          'client-1',
          OpType.BackupImport,
        );
        rejectedImport.rejectedAt = Date.now();
        const recoveryImport = createFullStateEntry(
          2,
          'recovery-import',
          'client-1',
          OpType.BackupImport,
        );
        const dependentOp = createMockEntry(3, 'dependent-op', 'client-1');
        mockOpLogStore.getUnsynced.and.resolveTo([recoveryImport, dependentOp]);
        mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(rejectedImport);
        mockOpLogStore.getLatestFullStateOpEntry.and.resolveTo(recoveryImport);
        mockApiProvider.uploadSnapshot.and.resolveTo({ accepted: true, serverSeq: 2 });
        mockApiProvider.uploadOps.and.resolveTo({
          results: [{ opId: dependentOp.op.id, accepted: true }],
          latestSeq: 3,
          newOps: [],
        });

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps).toHaveBeenCalled();
        expect(result.uploadedCount).toBe(2);
        expect(result.blockedByRejectedFullState).toBeUndefined();
      });

      it('should retain the rejected-import barrier while a newer full-state upload is still failing', async () => {
        const rejectedImport = createFullStateEntry(
          1,
          'rejected-import',
          'client-1',
          OpType.BackupImport,
        );
        rejectedImport.rejectedAt = Date.now();
        const recoveryImport = createFullStateEntry(
          2,
          'recovery-import',
          'client-1',
          OpType.BackupImport,
        );
        const dependentOp = createMockEntry(3, 'dependent-op', 'client-1');
        mockOpLogStore.getUnsynced.and.resolveTo([recoveryImport, dependentOp]);
        mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(rejectedImport);
        mockOpLogStore.getLatestFullStateOpEntry.and.resolveTo(recoveryImport);
        mockApiProvider.uploadSnapshot.and.resolveTo({
          accepted: false,
          error: 'Failed to fetch',
        });

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(result.blockedByRejectedFullState).toBe(true);
      });

      describe('rejected full-state op on a file-based provider (#11352)', () => {
        const repairSummary = {
          entityStateFixed: 0,
          orphanedEntitiesRestored: 0,
          invalidReferencesRemoved: 2,
          relationshipsFixed: 1,
          structureRepaired: 0,
          typeErrorsFixed: 0,
        };

        const stuckWith = (rejected: OperationLogEntry): OperationLogEntry => {
          rejected.rejectedAt = Date.now();
          const dependentOp = createMockEntry(2, 'dependent-op', 'client-1');
          const replacement = createFullStateEntry(
            3,
            'replacement-repair',
            'client-1',
            OpType.Repair,
          );
          let reseeded = false;
          mockRepairOperationService.rebaseStaleRepair.and.callFake(async () => {
            reseeded = true;
            return replacement.seq;
          });
          mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(rejected);
          mockOpLogStore.getLatestFullStateOpEntry.and.callFake(async () =>
            reseeded ? replacement : undefined,
          );
          mockOpLogStore.getUnsynced.and.callFake(async () =>
            reseeded ? [dependentOp, replacement] : [dependentOp],
          );
          mockApiProvider.getLastServerSeq.and.resolveTo(7);
          mockApiProvider.uploadSnapshot.and.resolveTo({ accepted: true });
          return dependentOp;
        };

        it('replaces a rejected REPAIR with one of the current state and uploads again', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          const rejectedRepair = createFullStateEntry(
            1,
            'rejected-repair',
            'client-1',
            OpType.Repair,
          );
          rejectedRepair.op.payload = {
            appDataComplete: rejectedRepair.op.payload,
            repairSummary,
          };
          const dependentOp = stuckWith(rejectedRepair);

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockRepairOperationService.rebaseStaleRepair).toHaveBeenCalledOnceWith({
            staleRepairOpId: 'rejected-repair',
            repairSummary,
            clientId: 'client-1',
            repairBaseServerSeq: 7,
          });
          expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledTimes(1);
          expect(mockApiProvider.uploadSnapshot.calls.mostRecent().args[6]).toBe(
            'replacement-repair',
          );
          // The pending op is already part of the replacement's state.
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([3]);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([dependentOp.seq]);
          expect(result.blockedByRejectedFullState).toBeUndefined();
        });

        it('replaces any rejected full-state op, with an empty summary', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          stuckWith(
            createFullStateEntry(1, 'rejected-import', 'client-1', OpType.BackupImport),
          );

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockRepairOperationService.rebaseStaleRepair).toHaveBeenCalledOnceWith({
            staleRepairOpId: 'rejected-import',
            repairSummary: RepairOperationService.createEmptyRepairSummary(),
            clientId: 'client-1',
            repairBaseServerSeq: 7,
          });
          expect(result.blockedByRejectedFullState).toBeUndefined();
        });

        it('does not reseed once a newer full-state op superseded the rejection', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          const rejectedRepair = createFullStateEntry(
            1,
            'rejected-repair',
            'client-1',
            OpType.Repair,
          );
          rejectedRepair.rejectedAt = Date.now();
          const newerImport = createFullStateEntry(
            2,
            'newer-import',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getLatestRejectedFullStateOpEntry.and.resolveTo(rejectedRepair);
          mockOpLogStore.getLatestFullStateOpEntry.and.resolveTo(newerImport);
          mockOpLogStore.getUnsynced.and.resolveTo([newerImport]);

          await service.uploadPendingOps(mockApiProvider);

          expect(mockRepairOperationService.rebaseStaleRepair).not.toHaveBeenCalled();
        });

        it('uploads nothing when the reseed fails', async () => {
          // Dependent ops must never ship on top of the rejected baseline.
          mockApiProvider.providerMode = 'fileSnapshotOps';
          const dependentOp = stuckWith(
            createFullStateEntry(1, 'rejected-repair', 'client-1', OpType.Repair),
          );
          mockRepairOperationService.rebaseStaleRepair.and.rejectWith(
            new Error('reseed failed'),
          );

          await expectAsync(
            service.uploadPendingOps(mockApiProvider),
          ).toBeRejectedWithError('reseed failed');
          expect(mockApiProvider.uploadSnapshot).not.toHaveBeenCalled();
          expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalledWith([dependentOp.seq]);
        });

        it('leaves a first-connect server migration to the migration flow', async () => {
          // ServerMigrationService ran just before and either seeded again or the
          // user declined to overwrite a non-empty remote; a reseed here would
          // push local state the user just refused to upload.
          mockApiProvider.providerMode = 'fileSnapshotOps';
          const rejectedMigration = createFullStateEntry(
            1,
            'rejected-migration',
            'client-1',
            OpType.SyncImport,
          );
          rejectedMigration.op.syncImportReason = 'SERVER_MIGRATION';
          stuckWith(rejectedMigration);
          mockApiProvider.getLastServerSeq.and.resolveTo(0);

          const result = await service.uploadPendingOps(mockApiProvider);

          expect(mockRepairOperationService.rebaseStaleRepair).not.toHaveBeenCalled();
          expect(result.blockedByRejectedFullState).toBe(true);
        });

        it('reseeds a rejected server migration once this client has a remote cursor', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          const rejectedMigration = createFullStateEntry(
            1,
            'rejected-migration',
            'client-1',
            OpType.SyncImport,
          );
          rejectedMigration.op.syncImportReason = 'SERVER_MIGRATION';
          stuckWith(rejectedMigration);

          await service.uploadPendingOps(mockApiProvider);

          expect(mockRepairOperationService.rebaseStaleRepair).toHaveBeenCalledOnceWith(
            jasmine.objectContaining({
              staleRepairOpId: 'rejected-migration',
              repairBaseServerSeq: 7,
            }),
          );
        });

        describe('on SuperSync (#11671)', () => {
          const HEALED_KEY = LS.SUPER_SYNC_HEALED_REJECTED_FULL_STATE_OP_ID;
          beforeEach(() => localStorage.removeItem(HEALED_KEY));
          afterEach(() => localStorage.removeItem(HEALED_KEY));

          it('heals a rejection that may predate v20.1.0, once per device', async () => {
            stuckWith(
              createFullStateEntry(1, 'rejected-import', 'client-1', OpType.SyncImport),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(mockRepairOperationService.rebaseStaleRepair).toHaveBeenCalledOnceWith(
              {
                staleRepairOpId: 'rejected-import',
                repairSummary: RepairOperationService.createEmptyRepairSummary(),
                clientId: 'client-1',
                repairBaseServerSeq: 7,
              },
            );
            expect(localStorage.getItem(HEALED_KEY)).toBe('rejected-import');
            expect(result.blockedByRejectedFullState).toBeUndefined();
          });

          it('keeps the barrier once this device healed past another rejection', async () => {
            // A server that keeps rejecting (e.g. quota) must not get a new
            // full-state op on every sync.
            localStorage.setItem(HEALED_KEY, 'earlier-rejected-op');
            const dependentOp = stuckWith(
              createFullStateEntry(1, 'rejected-repair', 'client-1', OpType.Repair),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(mockRepairOperationService.rebaseStaleRepair).not.toHaveBeenCalled();
            expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
            expect(mockOpLogStore.markSynced).not.toHaveBeenCalledWith([dependentOp.seq]);
            expect(result.blockedByRejectedFullState).toBe(true);
          });

          it('keeps the barrier and the heal on a server without causal REPAIR support', async () => {
            (
              mockApiProvider.supportsCausalRepairSnapshots as jasmine.Spy
            ).and.returnValue(false);
            stuckWith(
              createFullStateEntry(1, 'rejected-repair', 'client-1', OpType.Repair),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(mockRepairOperationService.rebaseStaleRepair).not.toHaveBeenCalled();
            expect(localStorage.getItem(HEALED_KEY)).toBeNull();
            expect(result.blockedByRejectedFullState).toBe(true);
          });

          it('does not record the heal when the reseed fails', async () => {
            stuckWith(
              createFullStateEntry(1, 'rejected-repair', 'client-1', OpType.Repair),
            );
            mockRepairOperationService.rebaseStaleRepair.and.rejectWith(
              new Error('reseed failed'),
            );

            await expectAsync(
              service.uploadPendingOps(mockApiProvider),
            ).toBeRejectedWithError('reseed failed');
            expect(localStorage.getItem(HEALED_KEY)).toBeNull();
          });

          it('heals the same rejected op again when an earlier attempt did not finish', async () => {
            // The server-migration path records the heal before its dialog;
            // that must not block the upload path for the same op.
            localStorage.setItem(HEALED_KEY, 'rejected-repair');
            stuckWith(
              createFullStateEntry(1, 'rejected-repair', 'client-1', OpType.Repair),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(mockRepairOperationService.rebaseStaleRepair).toHaveBeenCalledTimes(1);
            expect(result.blockedByRejectedFullState).toBeUndefined();
          });

          it('writes no REPAIR and keeps the heal when the sync target changed meanwhile', async () => {
            spyOn(
              TestBed.inject(SyncProviderManager),
              'assertSyncEpochUnchanged',
            ).and.callFake((_epoch: number | undefined, context: string) => {
              if (context === 'rejected full-state reseed') {
                throw new Error('sync target changed');
              }
            });
            stuckWith(
              createFullStateEntry(1, 'rejected-repair', 'client-1', OpType.Repair),
            );

            await expectAsync(
              service.uploadPendingOps(mockApiProvider),
            ).toBeRejectedWithError('sync target changed');
            expect(mockRepairOperationService.rebaseStaleRepair).not.toHaveBeenCalled();
            expect(localStorage.getItem(HEALED_KEY)).toBeNull();
          });
        });
      });

      it('should flag a deferred full-state upload when the server returns a retryable error', async () => {
        // Observed in CI (scheduled run 32683405598): a server-migration
        // SYNC_IMPORT was answered with a Postgres serialization conflict.
        // Nothing was uploaded, so the caller must be able to tell the
        // difference between this and a clean zero-op sync.
        const syncImport = createFullStateEntry(
          1,
          'migration-import',
          'client-1',
          OpType.SyncImport,
        );
        const laterOp = createMockEntry(2, 'later-op', 'client-1');
        mockOpLogStore.getUnsynced.and.resolveTo([syncImport, laterOp]);
        mockApiProvider.uploadSnapshot.and.resolveTo({
          accepted: false,
          error: 'Concurrent transaction conflict - please retry',
        });

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result.fullStateUploadDeferred).toBe(true);
        expect(result.uploadedCount).toBe(0);
        expect(result.rejectedCount).toBe(0);
        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
        expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
      });

      it('should not flag a deferred full-state upload when the snapshot is accepted', async () => {
        const syncImport = createFullStateEntry(
          1,
          'migration-import',
          'client-1',
          OpType.SyncImport,
        );
        mockOpLogStore.getUnsynced.and.resolveTo([syncImport]);
        mockApiProvider.uploadSnapshot.and.resolveTo({ accepted: true, serverSeq: 1 });

        const result = await service.uploadPendingOps(mockApiProvider);

        expect(result.fullStateUploadDeferred).toBeUndefined();
        expect(result.uploadedCount).toBe(1);
      });

      it('should update server seq after snapshot upload', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.SyncImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
        mockApiProvider.uploadSnapshot.and.returnValue(
          Promise.resolve({ accepted: true, serverSeq: 42 }),
        );

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.setLastServerSeq).toHaveBeenCalledWith(42);
      });

      /**
       * FIX VERIFIED: uploadSnapshot now receives op.id to prevent ID mismatch
       *
       * BACKGROUND: Previously uploadSnapshot() was called WITHOUT the client's op.id.
       * The server would generate its own ID, causing the applied-op-ID filter to not
       * recognize the server's operation as the same one the client uploaded. This caused data
       * loss when the old state was re-applied.
       *
       * FIX: op.id is now passed as the 7th argument to uploadSnapshot.
       * Server uses this ID instead of generating a new one, ensuring client and
       * server have matching operation IDs.
       */
      it('uploadSnapshot receives op.id to prevent ID mismatch', async () => {
        const entry = createFullStateEntry(
          1,
          'my-backup-import-id',
          'client-1',
          OpType.BackupImport,
        );
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        // Verify uploadSnapshot was called
        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();

        // Get the call arguments
        const callArgs = mockApiProvider.uploadSnapshot.calls.mostRecent().args;

        // The final optional argument carries a REPAIR snapshot's causal server base.
        expect(callArgs.length).toBe(11);

        // Verify specific args
        expect(callArgs[1]).toBe('client-1'); // clientId
        expect(callArgs[2]).toBe('recovery'); // reason

        // CRITICAL: Verify op.id is passed as 7th argument
        expect(callArgs[6]).toBe('my-backup-import-id');
        // 8th argument is isCleanSlate (auto true for BackupImport)
        expect(callArgs[7]).toBe(true);
      });

      it('should pass vectorClock and schemaVersion to snapshot upload', async () => {
        const vectorClock: Record<string, number> = {};
        vectorClock['client-1'] = 5;
        vectorClock['client-2'] = 3;
        const testPayload = {
          task: { ids: [], entities: {} },
          globalConfig: {},
        };
        const entry: OperationLogEntry = {
          seq: 1,
          op: {
            id: 'op-1',
            clientId: 'client-1',
            actionType: '[Sync] Import' as ActionType,
            opType: OpType.BackupImport,
            entityType: 'ALL',
            entityId: undefined,
            payload: testPayload,
            vectorClock,
            timestamp: Date.now(),
            schemaVersion: 42,
          },
          appliedAt: Date.now(),
          source: 'local',
        };
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalledWith(
          testPayload,
          'client-1',
          'recovery',
          vectorClock,
          42,
          false, // isPayloadEncrypted
          'op-1', // op.id
          true, // isCleanSlate - auto true for BackupImport
          'BACKUP_IMPORT', // snapshotOpType
          undefined, // syncImportReason
          undefined, // repairBaseServerSeq
        );
      });

      it('should strip local-only sync settings from full-state snapshot uploads', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.SyncImport);
        entry.op.payload = {
          task: { ids: [], entities: {} },
          globalConfig: {
            sync: {
              isEnabled: true,
              isEncryptionEnabled: true,
              syncProvider: SyncProviderId.WebDAV,
              syncInterval: 300000,
              isManualSyncOnly: true,
              isCompressionEnabled: true,
            },
          },
        };
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider);

        const uploadedState = mockApiProvider.uploadSnapshot.calls.mostRecent()
          .args[0] as Record<string, unknown>;
        const globalConfig = uploadedState['globalConfig'] as Record<string, unknown>;
        const sync = globalConfig['sync'] as Record<string, unknown>;

        expect(sync['syncProvider']).toBeNull();
        expect(sync['syncInterval']).toBeUndefined();
        expect(sync['isManualSyncOnly']).toBeUndefined();
        expect(sync['isEnabled']).toBe(true);
        expect(sync['isEncryptionEnabled']).toBe(true);
        expect(sync['isCompressionEnabled']).toBe(true);
      });

      /**
       * CRITICAL: Verify isCleanSlate is passed through snapshot upload path.
       *
       * This is essential for the clean slate mechanism used during encryption
       * password changes. When isCleanSlate=true, the server must delete all
       * existing data atomically before accepting the new snapshot.
       */
      it('should pass isCleanSlate to snapshot upload when provided', async () => {
        const entry = createFullStateEntry(1, 'op-1', 'client-1', OpType.SyncImport);
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));

        await service.uploadPendingOps(mockApiProvider, { isCleanSlate: true });

        // Verify uploadSnapshot was called with isCleanSlate=true
        expect(mockApiProvider.uploadSnapshot).toHaveBeenCalled();
        const callArgs = mockApiProvider.uploadSnapshot.calls.mostRecent().args;
        expect(callArgs[7]).toBe(true); // 8th argument is isCleanSlate
      });

      describe('SYNC_IMPORT_EXISTS handling', () => {
        /**
         * When a second client tries to upload a SYNC_IMPORT but another client already did,
         * the server rejects with SYNC_IMPORT_EXISTS. This is expected behavior when joining
         * an existing sync group - the client should delete the local SYNC_IMPORT and proceed
         * with normal sync (download existing data, then upload local ops as regular ops).
         */
        it('should delete local SYNC_IMPORT when server returns SYNC_IMPORT_EXISTS', async () => {
          const entry = createFullStateEntry(
            1,
            'my-import',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
          mockApiProvider.uploadSnapshot.and.returnValue(
            Promise.resolve({
              accepted: false,
              error:
                'A SYNC_IMPORT already exists. New clients should download and merge.',
              errorCode: 'SYNC_IMPORT_EXISTS',
            }),
          );

          await service.uploadPendingOps(mockApiProvider);

          // Local SYNC_IMPORT should be deleted
          expect(mockOpLogStore.deleteOpsWhere).toHaveBeenCalled();
        });

        it('should NOT count SYNC_IMPORT_EXISTS as rejected - it is expected behavior', async () => {
          const entry = createFullStateEntry(
            1,
            'my-import',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
          mockApiProvider.uploadSnapshot.and.returnValue(
            Promise.resolve({
              accepted: false,
              error: 'A SYNC_IMPORT already exists',
              errorCode: 'SYNC_IMPORT_EXISTS',
            }),
          );

          const result = await service.uploadPendingOps(mockApiProvider);

          // Should NOT be marked as rejected or counted as rejection
          expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
          expect(result.rejectedCount).toBe(0);
          expect(result.rejectedOps.length).toBe(0);
        });

        it('should NOT mark SYNC_IMPORT_EXISTS as synced', async () => {
          const entry = createFullStateEntry(
            1,
            'my-import',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
          mockApiProvider.uploadSnapshot.and.returnValue(
            Promise.resolve({
              accepted: false,
              errorCode: 'SYNC_IMPORT_EXISTS',
            }),
          );

          await service.uploadPendingOps(mockApiProvider);

          // Should NOT be marked as synced since it wasn't actually uploaded
          expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
        });

        it('should continue with remaining ops after SYNC_IMPORT_EXISTS', async () => {
          const syncImportEntry = createFullStateEntry(
            1,
            'sync-import-op',
            'client-1',
            OpType.SyncImport,
          );
          const regularEntry = createMockEntry(2, 'regular-op', 'client-1');
          mockOpLogStore.getUnsynced.and.returnValue(
            Promise.resolve([syncImportEntry, regularEntry]),
          );
          mockApiProvider.uploadSnapshot.and.returnValue(
            Promise.resolve({
              accepted: false,
              errorCode: 'SYNC_IMPORT_EXISTS',
            }),
          );
          mockApiProvider.uploadOps.and.returnValue(
            Promise.resolve({
              results: [{ opId: 'regular-op', accepted: true }],
              latestSeq: 2,
              newOps: [],
            }),
          );

          const result = await service.uploadPendingOps(mockApiProvider);

          // SYNC_IMPORT was deleted (not rejected)
          expect(mockOpLogStore.deleteOpsWhere).toHaveBeenCalled();
          // Regular op was uploaded successfully
          expect(mockApiProvider.uploadOps).toHaveBeenCalled();
          expect(result.uploadedCount).toBe(1);
          expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([2]);
        });

        it('should detect SYNC_IMPORT_EXISTS from thrown structured error code', async () => {
          // When uploadSnapshot throws an HTTP error, the provider keeps the server errorCode
          // on the Error object so handling does not depend on message substrings.
          const entry = createFullStateEntry(
            1,
            'my-import',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
          const error = Object.assign(new Error('HTTP 409 Conflict'), {
            code: 'SYNC_IMPORT_EXISTS',
          });
          mockApiProvider.uploadSnapshot.and.rejectWith(error);

          await service.uploadPendingOps(mockApiProvider);

          // Should still be handled gracefully - delete local op, don't mark rejected
          expect(mockOpLogStore.deleteOpsWhere).toHaveBeenCalled();
          expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        });

        describe('thrown snapshot errors (#11344/#11352)', () => {
          const pendingImport = (): OperationLogEntry[] => [
            createFullStateEntry(1, 'my-import', 'client-1', OpType.SyncImport),
            createMockEntry(2, 'after-import', 'client-1'),
          ];

          it('re-throws a non-retryable error from a file-based provider, keeping the snapshot pending', async () => {
            mockApiProvider.providerMode = 'fileSnapshotOps';
            mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
            const error = new Error('HTTP 403 Forbidden');
            mockApiProvider.uploadSnapshot.and.rejectWith(error);

            await expectAsync(service.uploadPendingOps(mockApiProvider)).toBeRejectedWith(
              error,
            );

            expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
            expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
            expect(mockOpLogStore.deleteOpsWhere).not.toHaveBeenCalled();
            expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          });

          it('defers a retryable error from a file-based provider without rejecting it', async () => {
            mockApiProvider.providerMode = 'fileSnapshotOps';
            mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
            mockApiProvider.uploadSnapshot.and.rejectWith(new Error('Network error'));

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(result.rejectedOps).toEqual([]);
            expect(result.fullStateUploadDeferred).toBe(true);
            expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          });

          it('still reports a thrown SuperSync HTTP 400 as a rejection', async () => {
            mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
            mockApiProvider.uploadSnapshot.and.rejectWith(
              new Error('HTTP 400 Bad Request — Validation failed'),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(result.rejectedOps.map(({ opId }) => opId)).toEqual(['my-import']);
          });

          it('still reports a thrown SuperSync refusal with an errorCode as a rejection', async () => {
            mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
            mockApiProvider.uploadSnapshot.and.rejectWith(
              Object.assign(new Error('HTTP 413 Payload Too Large'), {
                code: 'PAYLOAD_TOO_LARGE',
              }),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(result.rejectedOps).toEqual([
              jasmine.objectContaining({
                opId: 'my-import',
                errorCode: 'PAYLOAD_TOO_LARGE',
              }),
            ]);
            expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          });

          // A SuperSync verdict comes as a reply body, a structured errorCode or
          // a bare HTTP 400. None of these is one, so none may reject the snapshot.
          const superSyncNonVerdictErrors: Array<[string, () => Error]> = [
            ['a rejected token', () => new AuthFailSPError('Token expired')],
            ['missing credentials', () => new MissingCredentialsSPError()],
            ['a 404 from a proxy', () => new Error('HTTP 404 Not Found')],
            ['a 413 from a proxy', () => new Error('HTTP 413 Payload Too Large')],
            ['an unlisted gateway status', () => new Error('HTTP 520 ')],
            ['an HTML 2xx body', () => new SyntaxError('Unexpected token <')],
          ];
          superSyncNonVerdictErrors.forEach(([name, createError]) => {
            it(`re-throws ${name} from SuperSync, keeping the snapshot pending`, async () => {
              mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
              const error = createError();
              mockApiProvider.uploadSnapshot.and.rejectWith(error);

              await expectAsync(
                service.uploadPendingOps(mockApiProvider),
              ).toBeRejectedWith(error);

              expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
              expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
              expect(mockOpLogStore.deleteOpsWhere).not.toHaveBeenCalled();
              expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
            });
          });

          it('defers a retryable error from SuperSync without rejecting it', async () => {
            mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
            mockApiProvider.uploadSnapshot.and.rejectWith(
              new Error('HTTP 503 Service Unavailable'),
            );

            const result = await service.uploadPendingOps(mockApiProvider);

            expect(result.rejectedOps).toEqual([]);
            expect(result.fullStateUploadDeferred).toBe(true);
            expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
          });

          // A full account says nothing about the op. Reported as a rejection,
          // the sync ended "in sync" with nothing uploaded.
          it('re-throws a SuperSync storage quota error, keeping the snapshot pending', async () => {
            mockOpLogStore.getUnsynced.and.resolveTo(pendingImport());
            const error = Object.assign(new Error('HTTP 413 — Storage quota exceeded'), {
              code: 'STORAGE_QUOTA_EXCEEDED',
            });
            mockApiProvider.uploadSnapshot.and.rejectWith(error);

            await expectAsync(service.uploadPendingOps(mockApiProvider)).toBeRejectedWith(
              error,
            );

            expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
            expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
            expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
            expect(TestBed.inject(SnackService).open).toHaveBeenCalledWith(
              jasmine.objectContaining({ msg: 'F.SYNC.S.SERVER_STORAGE_FULL' }),
            );
          });
        });

        it('keeps legacy SYNC_IMPORT_EXISTS message fallback for older providers', async () => {
          const entry = createFullStateEntry(
            1,
            'my-import',
            'client-1',
            OpType.SyncImport,
          );
          mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve([entry]));
          mockApiProvider.uploadSnapshot.and.rejectWith(
            new Error('SYNC_IMPORT_EXISTS: Another client already uploaded'),
          );

          await service.uploadPendingOps(mockApiProvider);

          // Should still be handled gracefully - delete local op, don't mark rejected
          expect(mockOpLogStore.deleteOpsWhere).toHaveBeenCalled();
          expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
        });
      });
    });

    describe('error handling and recovery', () => {
      let mockApiProvider: jasmine.SpyObj<
        SyncProviderBase<SyncProviderId> & OperationSyncCapable
      >;

      beforeEach(() => {
        mockApiProvider = jasmine.createSpyObj('ApiSyncProvider', [
          'getLastServerSeq',
          'uploadOps',
          'setLastServerSeq',
        ]);
        mockApiProvider.supportsOperationSync = true;
        mockApiProvider.providerMode = 'superSyncOps';
        (mockApiProvider as any).privateCfg = {
          load: jasmine
            .createSpy('privateCfg.load')
            .and.returnValue(Promise.resolve(null)),
        };

        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
        mockApiProvider.setLastServerSeq.and.returnValue(Promise.resolve());
      });

      it('should handle network failure during upload gracefully', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.rejectWith(new Error('Network error'));

        await expectAsync(
          service.uploadPendingOps(mockApiProvider),
        ).toBeRejectedWithError('Network error');

        // Operations should NOT be marked as synced
        expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
      });

      it('should not mark ops synced if setLastServerSeq fails', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 10,
            newOps: [],
          }),
        );
        mockApiProvider.setLastServerSeq.and.rejectWith(new Error('Storage failed'));

        await expectAsync(
          service.uploadPendingOps(mockApiProvider),
        ).toBeRejectedWithError('Storage failed');
      });

      it('should handle partial batch failure correctly', async () => {
        // First batch succeeds, second batch fails
        const pendingOps = Array.from({ length: 150 }, (_, i) =>
          createMockEntry(i + 1, `op-${i}`, 'client-1'),
        );
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));

        let callCount = 0;
        mockApiProvider.uploadOps.and.callFake(async (ops) => {
          callCount++;
          if (callCount === 1) {
            // First batch succeeds
            return {
              results: ops.map((op) => ({ opId: op.id, accepted: true })),
              latestSeq: 100,
              newOps: [],
            };
          }
          // Second batch fails
          throw new Error('Server overloaded');
        });

        await expectAsync(
          service.uploadPendingOps(mockApiProvider),
        ).toBeRejectedWithError('Server overloaded');

        // First batch should have been marked synced
        expect(mockOpLogStore.markSynced).toHaveBeenCalled();
      });

      it('returns the batches before a failed one when acknowledgements are deferred (#13077)', async () => {
        const pendingOps = Array.from({ length: 60 }, (_, i) =>
          createMockEntry(i + 1, `op-${i}`, 'client-1'),
        );
        mockOpLogStore.getUnsynced.and.resolveTo(pendingOps);
        const rateLimitError = new Error('429 Too Many Requests');
        mockApiProvider.uploadOps.and.callFake(async (ops) => {
          if (ops[0].id !== 'op-0') {
            throw rateLimitError;
          }
          return {
            results: ops.map(({ id }, i) =>
              i === 0
                ? { opId: id, accepted: false, errorCode: 'DUPLICATE_OPERATION' }
                : { opId: id, accepted: true },
            ),
            latestSeq: 25,
            newOps: [],
          };
        });

        const result = await service.uploadPendingOps(mockApiProvider, {
          deferAcknowledgement: true,
        });

        expect(result.errorAfterUploadedBatches).toBe(rateLimitError);
        expect(result.pendingAcknowledgementSeqs).toEqual(
          Array.from({ length: 24 }, (_, i) => i + 2),
        );
        expect(result.rejectedOps.map(({ opId }) => opId)).toEqual(['op-0']);
        // The third batch waits for the next sync.
        expect(mockApiProvider.uploadOps).toHaveBeenCalledTimes(2);
      });

      it('returns no earlier batches when the sync target changed meanwhile (#13077)', async () => {
        mockOpLogStore.getUnsynced.and.resolveTo(
          Array.from({ length: 30 }, (_, i) =>
            createMockEntry(i + 1, `op-${i}`, 'client-1'),
          ),
        );
        mockApiProvider.uploadOps.and.callFake(async (ops) => {
          if (ops[0].id !== 'op-0') {
            throw new Error('429 Too Many Requests');
          }
          return {
            results: ops.map(({ id }) => ({ opId: id, accepted: true })),
            latestSeq: 25,
            newOps: [],
          };
        });
        const assertEpoch = spyOn(
          TestBed.inject(SyncProviderManager),
          'assertSyncEpochUnchanged',
        ).and.callFake((_epoch: number | undefined, context: string) => {
          if (context === 'interrupted upload') {
            throw new Error('sync target changed');
          }
        });

        await expectAsync(
          service.uploadPendingOps(mockApiProvider, {
            deferAcknowledgement: true,
            fenceEpoch: 7,
          }),
        ).toBeRejectedWithError('sync target changed');
        expect(assertEpoch).toHaveBeenCalledWith(7, 'interrupted upload');
      });

      it('throws when the first batch fails, also with deferred acknowledgements', async () => {
        mockOpLogStore.getUnsynced.and.resolveTo([
          createMockEntry(1, 'op-1', 'client-1'),
        ]);
        mockApiProvider.uploadOps.and.rejectWith(new Error('429 Too Many Requests'));

        await expectAsync(
          service.uploadPendingOps(mockApiProvider, { deferAcknowledgement: true }),
        ).toBeRejectedWithError('429 Too Many Requests');
      });

      it('should handle mixed accept/reject responses', async () => {
        const pendingOps = [
          createMockEntry(1, 'op-1', 'client-1'),
          createMockEntry(2, 'op-2', 'client-1'),
          createMockEntry(3, 'op-3', 'client-1'),
        ];
        mockOpLogStore.getUnsynced.and.returnValue(Promise.resolve(pendingOps));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [
              { opId: 'op-1', accepted: true },
              { opId: 'op-2', accepted: false, error: 'DUPLICATE' },
              { opId: 'op-3', accepted: true },
            ],
            latestSeq: 10,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // 2 accepted, 1 rejected
        expect(result.uploadedCount).toBe(2);
        expect(result.rejectedCount).toBe(1);
        expect(result.rejectedOps.length).toBe(1);
        expect(result.rejectedOps[0].opId).toBe('op-2');
        // Only accepted ops should be marked synced
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1, 3]);
        // Rejected ops NOT marked here - sync service handles it
        expect(mockOpLogStore.markRejected).not.toHaveBeenCalled();
      });

      it('should handle server returning no results for some ops', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([
            createMockEntry(1, 'op-1', 'client-1'),
            createMockEntry(2, 'op-2', 'client-1'),
          ]),
        );
        // Server only returns result for first op
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'op-1', accepted: true }],
            latestSeq: 10,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // Only op-1 should be marked synced
        expect(result.uploadedCount).toBe(1);
        expect(mockOpLogStore.markSynced).toHaveBeenCalledWith([1]);
      });

      it('should handle empty response from server', async () => {
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [],
            latestSeq: 10,
            newOps: [],
          }),
        );

        const result = await service.uploadPendingOps(mockApiProvider);

        // Nothing accepted
        expect(result.uploadedCount).toBe(0);
        expect(mockOpLogStore.markSynced).not.toHaveBeenCalled();
      });

      it('should handle lock acquisition failure', async () => {
        mockLockService.request.and.rejectWith(new Error('Lock timeout'));
        mockOpLogStore.getUnsynced.and.returnValue(
          Promise.resolve([createMockEntry(1, 'op-1', 'client-1')]),
        );

        await expectAsync(
          service.uploadPendingOps(mockApiProvider),
        ).toBeRejectedWithError('Lock timeout');

        expect(mockApiProvider.uploadOps).not.toHaveBeenCalled();
      });
    });

    describe('preUploadCallback (server migration race condition fix)', () => {
      /**
       * These tests verify that preUploadCallback is:
       * 1. Called INSIDE the upload lock
       * 2. Called BEFORE checking for pending ops
       *
       * This fixes a race condition where multiple tabs could both detect
       * server migration and create duplicate SYNC_IMPORT operations.
       */
      let mockApiProvider: jasmine.SpyObj<
        SyncProviderBase<SyncProviderId> & OperationSyncCapable
      >;

      beforeEach(() => {
        mockApiProvider = jasmine.createSpyObj('ApiSyncProvider', [
          'getLastServerSeq',
          'uploadOps',
          'setLastServerSeq',
        ]);
        mockApiProvider.supportsOperationSync = true;
        mockApiProvider.providerMode = 'superSyncOps';
        (mockApiProvider as any).privateCfg = {
          load: jasmine
            .createSpy('privateCfg.load')
            .and.returnValue(Promise.resolve(null)),
        };
        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({ results: [], latestSeq: 0, newOps: [] }),
        );
        mockApiProvider.setLastServerSeq.and.returnValue(Promise.resolve());
      });

      it('should call preUploadCallback inside upload serialization before capturing pending ops', async () => {
        const callOrder: string[] = [];

        mockLockService.request.and.callFake(
          async <T>(name: string, fn: () => Promise<T>) => {
            callOrder.push(`${name}-acquired`);
            const r = await fn();
            callOrder.push(`${name}-released`);
            return r;
          },
        );

        const callback = jasmine.createSpy('preUploadCallback').and.callFake(async () => {
          callOrder.push('callback-executed');
        });

        await service.uploadPendingOps(mockApiProvider, { preUploadCallback: callback });

        expect(callback).toHaveBeenCalled();
        // The callback owns its operation-log transaction; this service keeps
        // it inside upload serialization and then captures the upload boundary.
        expect(callOrder).toEqual([
          'sp_op_log_upload-acquired',
          'callback-executed',
          'sp_op_log-acquired',
          'sp_op_log-released',
          'sp_op_log_upload-released',
        ]);
      });

      it('should call preUploadCallback BEFORE checking for pending ops', async () => {
        const callOrder: string[] = [];

        mockOpLogStore.getUnsynced.and.callFake(async () => {
          callOrder.push('getUnsynced-called');
          return [];
        });

        const callback = jasmine.createSpy('preUploadCallback').and.callFake(async () => {
          callOrder.push('callback-executed');
        });

        await service.uploadPendingOps(mockApiProvider, { preUploadCallback: callback });

        // Callback should be called before getUnsynced
        expect(callOrder).toEqual(['callback-executed', 'getUnsynced-called']);
      });

      it('should not call preUploadCallback if not provided', async () => {
        await service.uploadPendingOps(mockApiProvider);

        // Should complete without error, verifying optional nature
        expect(mockLockService.request).toHaveBeenCalled();
      });

      it('should propagate errors from preUploadCallback', async () => {
        const callback = jasmine
          .createSpy('preUploadCallback')
          .and.rejectWith(new Error('Migration check failed'));

        await expectAsync(
          service.uploadPendingOps(mockApiProvider, { preUploadCallback: callback }),
        ).toBeRejectedWithError('Migration check failed');

        // Should not proceed to check for pending ops
        expect(mockOpLogStore.getUnsynced).not.toHaveBeenCalled();
      });

      it('should allow callback to create new operations that get uploaded', async () => {
        let callbackCreatedOperation = false;
        const callbackCreatedEntry = createMockEntry(1, 'sync-import-op', 'client-1');
        mockOpLogStore.getUnsynced.and.callFake(async () => {
          return callbackCreatedOperation ? [callbackCreatedEntry] : [];
        });

        mockApiProvider.uploadOps.and.returnValue(
          Promise.resolve({
            results: [{ opId: 'sync-import-op', accepted: true }],
            latestSeq: 1,
            newOps: [],
          }),
        );

        const callback = jasmine.createSpy('preUploadCallback').and.callFake(async () => {
          callbackCreatedOperation = true;
        });

        await service.uploadPendingOps(mockApiProvider, { preUploadCallback: callback });

        // Callback was called, and the op it created was uploaded
        expect(callback).toHaveBeenCalled();
        expect(mockApiProvider.uploadOps).toHaveBeenCalledWith(
          [jasmine.objectContaining(callbackCreatedEntry.op)],
          'client-1',
          jasmine.any(Number),
          undefined,
        );
      });
    });
  });

  // NOTE: transient-error classification is delegated to `isRetryableUploadError`
  // in `@sp/sync-providers`, which has its own unit test suite.

  describe('_opTypeToSnapshotReason', () => {
    // Access private method for testing
    const opTypeToSnapshotReason = (opType: OpType): string =>
      (service as any)._opTypeToSnapshotReason(opType);

    it('should map SyncImport to initial', () => {
      expect(opTypeToSnapshotReason(OpType.SyncImport)).toBe('initial');
    });

    it('should map BackupImport to recovery', () => {
      expect(opTypeToSnapshotReason(OpType.BackupImport)).toBe('recovery');
    });

    it('should map Repair to recovery', () => {
      expect(opTypeToSnapshotReason(OpType.Repair)).toBe('recovery');
    });

    it('should map unknown types to recovery (default)', () => {
      expect(opTypeToSnapshotReason(OpType.Update)).toBe('recovery');
      expect(opTypeToSnapshotReason(OpType.Create)).toBe('recovery');
      expect(opTypeToSnapshotReason(OpType.Delete)).toBe('recovery');
    });
  });
});
