import { fakeAsync, flush, TestBed, tick } from '@angular/core/testing';
import {
  OperationLogDownloadService,
  RemoteOpsDownloadOptions,
} from './operation-log-download.service';
import { SyncCatchUpProgressService } from './sync-catch-up-progress.service';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { LockService } from './lock.service';
import { SnackService } from '../../core/snack/snack.service';
import {
  SyncProviderBase,
  OperationSyncCapable,
  OpDownloadResponseForMode,
  ServerSyncOperation,
  SyncOperation,
} from '../sync-providers/provider.interface';
import { SyncProviderId } from '../sync-providers/provider.const';
import { ActionType, OpType } from '../core/operation.types';
import {
  CLOCK_DRIFT_THRESHOLD_MS,
  DOWNLOAD_PAGE_SIZE,
  MAX_DOWNLOAD_ITERATIONS,
  MAX_DOWNLOAD_OPS_IN_MEMORY,
} from '../core/operation-log.const';
import { OpLog } from '../../core/log';
import { T } from '../../t.const';
import {
  OperationDecryptionError,
  OperationEncryptionService,
} from './operation-encryption.service';
import { SuperSyncStatusService } from './super-sync-status.service';
import { CLIENT_ID_PROVIDER } from '../util/client-id.provider';
import {
  NetworkUnavailableSPError,
  OperationIntegrityError,
} from '../core/errors/sync-errors';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';

describe('OperationLogDownloadService', () => {
  let service: OperationLogDownloadService;
  let mockOpLogStore: jasmine.SpyObj<OperationLogStoreService>;
  let mockLockService: jasmine.SpyObj<LockService>;
  let mockSnackService: jasmine.SpyObj<SnackService>;
  let mockEncryptionService: jasmine.SpyObj<OperationEncryptionService>;
  let mockSuperSyncStatusService: jasmine.SpyObj<SuperSyncStatusService>;
  let mockClientIdProvider: { loadClientId: jasmine.Spy };
  let mockProviderManager: {
    configEpoch: number;
    syncEpoch?: number;
    getActiveProvider: () => { id: string } | null;
  };
  let activeProvider: { id: string } | null;

  beforeEach(() => {
    mockOpLogStore = jasmine.createSpyObj('OperationLogStoreService', [
      'getAppliedOpIds',
      'hasSyncedOps',
      'getVectorClock',
      'loadStateCache',
    ]);
    mockLockService = jasmine.createSpyObj('LockService', ['request']);
    mockSnackService = jasmine.createSpyObj('SnackService', ['open']);
    mockEncryptionService = jasmine.createSpyObj('OperationEncryptionService', [
      'decryptOperations',
    ]);
    mockSuperSyncStatusService = jasmine.createSpyObj('SuperSyncStatusService', [
      'markRemoteChecked',
    ]);
    mockClientIdProvider = {
      loadClientId: jasmine
        .createSpy('loadClientId')
        .and.returnValue(Promise.resolve('test-client-id')),
    };

    activeProvider = { id: 'SuperSync' };
    mockProviderManager = { configEpoch: 0, getActiveProvider: () => activeProvider };

    // Mock OpLog
    spyOn(OpLog, 'warn');
    spyOn(OpLog, 'normal');

    // Default mock implementations
    // Note: Don't use async/await here as it breaks fakeAsync zone context
    mockLockService.request.and.callFake(<T>(_name: string, fn: () => Promise<T>) => {
      return fn();
    });
    mockOpLogStore.getAppliedOpIds.and.returnValue(Promise.resolve(new Set<string>()));
    mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(false));
    mockOpLogStore.getVectorClock.and.returnValue(Promise.resolve(null));
    // A synced baseline by default, so the stored cursor is trusted (#11099).
    mockOpLogStore.loadStateCache.and.resolveTo({} as never);

    TestBed.configureTestingModule({
      providers: [
        OperationLogDownloadService,
        { provide: OperationLogStoreService, useValue: mockOpLogStore },
        { provide: LockService, useValue: mockLockService },
        { provide: SnackService, useValue: mockSnackService },
        { provide: OperationEncryptionService, useValue: mockEncryptionService },
        { provide: SuperSyncStatusService, useValue: mockSuperSyncStatusService },
        { provide: CLIENT_ID_PROVIDER, useValue: mockClientIdProvider },
        { provide: SyncProviderManager, useValue: mockProviderManager },
      ],
    });

    service = TestBed.inject(OperationLogDownloadService);
    // Reset the clock drift warning flag for each test
    (service as any).hasWarnedClockDrift = false;
  });

  describe('downloadRemoteOps', () => {
    it('should return empty result when no sync provider', async () => {
      const result = await service.downloadRemoteOps(null as any);

      expect(result).toEqual({ newOps: [], success: false, failedFileCount: 0 });
    });

    describe('API-based sync', () => {
      let mockApiProvider: jasmine.SpyObj<
        SyncProviderBase<SyncProviderId> & OperationSyncCapable
      >;

      beforeEach(() => {
        mockApiProvider = jasmine.createSpyObj('ApiSyncProvider', [
          'getLastServerSeq',
          'downloadOps',
          'setLastServerSeq',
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
        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({ ops: [], hasMore: false, latestSeq: 0 }),
        );
      });

      it('should use API download for operation-sync-capable providers', async () => {
        await service.downloadRemoteOps(mockApiProvider);

        expect(mockApiProvider.downloadOps).toHaveBeenCalled();
      });

      describe('cursor that outlived the op log (#11099)', () => {
        beforeEach(() => {
          mockApiProvider.getLastServerSeq.and.resolveTo(7);
        });

        it('downloads from seq 0 when the op log has never synced', async () => {
          mockOpLogStore.hasSyncedOps.and.resolveTo(false);
          mockOpLogStore.loadStateCache.and.resolveTo(null);

          await service.downloadRemoteOps(mockApiProvider);

          expect(mockApiProvider.downloadOps.calls.first().args[0]).toBe(0);
        });

        it('keeps the cursor when the op log holds synced ops', async () => {
          mockOpLogStore.hasSyncedOps.and.resolveTo(true);
          mockOpLogStore.loadStateCache.and.resolveTo(null);

          await service.downloadRemoteOps(mockApiProvider);

          expect(mockApiProvider.downloadOps.calls.first().args[0]).toBe(7);
        });

        it('keeps the cursor when compaction or a snapshot left a state cache', async () => {
          mockOpLogStore.hasSyncedOps.and.resolveTo(false);

          await service.downloadRemoteOps(mockApiProvider);

          expect(mockApiProvider.downloadOps.calls.first().args[0]).toBe(7);
        });
      });

      it('should hand an op with an unknown opType to the receiver instead of failing the page (#8764)', async () => {
        const op = (id: string, opType: string): SyncOperation => ({
          id,
          clientId: 'other-client',
          actionType: '[Task] Add' as ActionType,
          opType: opType as OpType,
          entityType: 'TASK',
          entityId: 'task-1',
          payload: {},
          vectorClock: { otherClient: 1 },
          timestamp: Date.now(),
          schemaVersion: 1,
        });
        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              { serverSeq: 1, receivedAt: Date.now(), op: op('op-known', OpType.Create) },
              { serverSeq: 2, receivedAt: Date.now(), op: op('op-future', 'FUTURE_OP') },
            ],
            hasMore: false,
            latestSeq: 2,
          }),
        );

        const result = await service.downloadRemoteOps(mockApiProvider);

        expect(result.success).toBeTrue();
        expect(result.newOps.map((o) => o.id)).toEqual(['op-known', 'op-future']);
        expect(result.newOps[1].opType as string).toBe('FUTURE_OP');
        // The download layer never advances the cursor; that decision belongs
        // to the caller after RemoteOpsProcessingService reports the block.
        expect(mockApiProvider.setLastServerSeq).not.toHaveBeenCalled();
      });

      it('reports how many changes the download covers, from the first page', async () => {
        const progress = TestBed.inject(SyncCatchUpProgressService);
        spyOn(progress, 'begin');
        mockApiProvider.getLastServerSeq.and.resolveTo(100);
        mockApiProvider.downloadOps.and.resolveTo({
          ops: [
            {
              serverSeq: 101,
              receivedAt: Date.now(),
              op: {
                id: 'op-101',
                clientId: 'c1',
                actionType: '[Task] Add' as ActionType,
                opType: OpType.Create,
                entityType: 'TASK',
                payload: {},
                vectorClock: { c1: 1 },
                timestamp: Date.now(),
                schemaVersion: 1,
              },
            },
          ],
          hasMore: false,
          latestSeq: 6100,
        });

        await service.downloadRemoteOps(mockApiProvider);

        expect(progress.begin).toHaveBeenCalledOnceWith(6000);
      });

      [
        {
          name: 'does not count unused numbers before the first change (#12710)',
          sinceSeq: 5,
          firstSeq: 98_000_001,
          latestSeq: 98_000_001,
          expected: 1,
        },
        {
          // File providers return their whole buffer on every sync.
          name: 'does not count changes the device has already seen',
          sinceSeq: 9_998,
          firstSeq: 1,
          latestSeq: 10_000,
          expected: 2,
        },
      ].forEach(({ name, sinceSeq, firstSeq, latestSeq, expected }) => {
        it(name, async () => {
          const progress = TestBed.inject(SyncCatchUpProgressService);
          spyOn(progress, 'begin');
          mockApiProvider.getLastServerSeq.and.resolveTo(sinceSeq);
          mockApiProvider.downloadOps.and.resolveTo({
            ops: [
              {
                serverSeq: firstSeq,
                receivedAt: Date.now(),
                op: {
                  id: 'op-first',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: { c1: 1 },
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq,
          });

          await service.downloadRemoteOps(mockApiProvider);

          expect(progress.begin).toHaveBeenCalledOnceWith(expected);
        });
      });

      describe('backlog larger than one download pass (#8763)', () => {
        const pageOfOps = (
          sinceSeq: number,
          pageSize: number,
        ): { serverSeq: number; receivedAt: number; op: SyncOperation }[] =>
          Array.from({ length: pageSize }, (_, i) => ({
            serverSeq: sinceSeq + i + 1,
            receivedAt: 0,
            op: {
              id: `op-${sinceSeq + i + 1}`,
              clientId: 'other-client',
              actionType: '[Task] Update' as ActionType,
              opType: OpType.Update,
              entityType: 'TASK',
              entityId: 'task-1',
              payload: {},
              vectorClock: { otherClient: sinceSeq + i + 1 },
              timestamp: 0,
              schemaVersion: 1,
            },
          }));

        const serveEndlessBacklog = (pageSize: number): void => {
          mockApiProvider.downloadOps.and.callFake(async (sinceSeq: number) => ({
            ops: pageOfOps(sinceSeq, pageSize),
            hasMore: true,
            latestSeq: Number.MAX_SAFE_INTEGER,
          }));
        };

        it('returns the downloaded prefix with a checkpoint cursor once the memory cap is reached', async () => {
          serveEndlessBacklog(DOWNLOAD_PAGE_SIZE);

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.success).toBeTrue();
          expect(result.newOps.length).toBe(MAX_DOWNLOAD_OPS_IN_MEMORY);
          expect(result.newOps[result.newOps.length - 1].id).toBe(
            `op-${MAX_DOWNLOAD_OPS_IN_MEMORY}`,
          );
          // The cursor must stop at the last op handed to the caller, not at the
          // server's head, so the next sync resumes where this one stopped.
          expect(result.latestServerSeq).toBe(MAX_DOWNLOAD_OPS_IN_MEMORY);
          expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(
            MAX_DOWNLOAD_OPS_IN_MEMORY / DOWNLOAD_PAGE_SIZE,
          );
          // More remains on the server, so the remote was not fully checked.
          expect(mockSuperSyncStatusService.markRemoteChecked).not.toHaveBeenCalled();
          expect(service.hasUnseenRemoteOps()).toBeTrue();
        });

        it('clears the unseen-backlog flag once a pass reaches the head', async () => {
          serveEndlessBacklog(1);
          await service.downloadRemoteOps(mockApiProvider);
          expect(service.hasUnseenRemoteOps()).toBeTrue();

          mockApiProvider.downloadOps.and.resolveTo({
            ops: [],
            hasMore: false,
            latestSeq: MAX_DOWNLOAD_ITERATIONS,
          });
          await service.downloadRemoteOps(mockApiProvider);

          expect(service.hasUnseenRemoteOps()).toBeFalse();
        });

        it('announces each new checkpoint once, so a stalled pass cannot loop', async () => {
          let announcements = 0;
          const sub = service.remoteBacklogRemains$.subscribe(() => announcements++);
          serveEndlessBacklog(1);

          await service.downloadRemoteOps(mockApiProvider);
          expect(announcements).toBe(1);

          // Cursor did not advance (e.g. the apply failed): same checkpoint again.
          await service.downloadRemoteOps(mockApiProvider);
          expect(announcements).toBe(1);

          mockApiProvider.getLastServerSeq.and.resolveTo(MAX_DOWNLOAD_ITERATIONS);
          await service.downloadRemoteOps(mockApiProvider);
          expect(announcements).toBe(2);
          sub.unsubscribe();
        });

        it('does not announce a pass that reaches the head', async () => {
          let announcements = 0;
          const sub = service.remoteBacklogRemains$.subscribe(() => announcements++);
          mockApiProvider.downloadOps.and.resolveTo({
            ops: pageOfOps(0, 3),
            hasMore: false,
            latestSeq: 3,
          });

          await service.downloadRemoteOps(mockApiProvider);

          expect(announcements).toBe(0);
          sub.unsubscribe();
        });

        it('announces a lower checkpoint after a server reset without retrying a stalled apply', async () => {
          let announcements = 0;
          const sub = service.remoteBacklogRemains$.subscribe(() => announcements++);
          mockApiProvider.getLastServerSeq.and.resolveTo(MAX_DOWNLOAD_ITERATIONS);
          serveEndlessBacklog(1);
          await service.downloadRemoteOps(mockApiProvider);
          expect(announcements).toBe(1);

          const oldCursor = 2 * MAX_DOWNLOAD_ITERATIONS;
          mockApiProvider.getLastServerSeq.and.resolveTo(oldCursor);
          mockApiProvider.downloadOps.and.callFake(async (sinceSeq: number) => ({
            ops: sinceSeq === oldCursor ? [] : pageOfOps(sinceSeq, 1),
            gapDetected: sinceSeq === oldCursor,
            hasMore: true,
            latestSeq: MAX_DOWNLOAD_ITERATIONS + 100,
          }));

          const result = await service.downloadRemoteOps(mockApiProvider);
          expect(result.latestServerSeq).toBe(MAX_DOWNLOAD_ITERATIONS - 1);
          expect(announcements).toBe(2);

          // A failed apply leaves the old cursor behind: the same gap and
          // checkpoint must not schedule another automatic retry forever.
          await service.downloadRemoteOps(mockApiProvider);
          expect(announcements).toBe(2);
          sub.unsubscribe();
        });

        it('returns the downloaded prefix once the page-iteration cap is reached', async () => {
          serveEndlessBacklog(1);

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.success).toBeTrue();
          expect(result.newOps.length).toBe(MAX_DOWNLOAD_ITERATIONS);
          expect(result.latestServerSeq).toBe(MAX_DOWNLOAD_ITERATIONS);
        });

        it('still fails a forced seq-0 download instead of returning a partial history', async () => {
          serveEndlessBacklog(DOWNLOAD_PAGE_SIZE);
          spyOn(OpLog, 'error');

          const result = await service.downloadRemoteOps(mockApiProvider, {
            forceFromSeq0: true,
          });

          expect(result.success).toBeFalse();
          expect(result.newOps).toEqual([]);
        });
      });

      describe('encrypted ops with no key — log severity (Fix B)', () => {
        const NO_KEY_MSG = /no encryption key is configured/;

        const setupEncryptedNoKeyDownload = (): void => {
          // No getEncryptKey on the provider → encryptKey resolves to undefined.
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-encrypted',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: 'encrypted-payload-string',
                    isPayloadEncrypted: true,
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 1,
            }),
          );
        };

        it('logs quietly (normal, not error) for a never-synced client', async () => {
          const errSpy = spyOn(OpLog, 'error');
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(false));
          setupEncryptedNoKeyDownload();

          try {
            await service.downloadRemoteOps(mockApiProvider);
          } catch {
            // DecryptNoPasswordError is expected — it triggers the password prompt.
          }

          expect(OpLog.normal).toHaveBeenCalledWith(jasmine.stringMatching(NO_KEY_MSG));
          expect(errSpy).not.toHaveBeenCalledWith(jasmine.stringMatching(NO_KEY_MSG));
        });

        it('reports no download size before the password is known', async () => {
          const progress = TestBed.inject(SyncCatchUpProgressService);
          spyOn(progress, 'begin');
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(false));
          setupEncryptedNoKeyDownload();

          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          // Only the password prompt shows, not the progress dialog behind it.
          expect(progress.begin).not.toHaveBeenCalled();
        });

        it('logs loudly (error) for an already-synced client (dropped-credential signature)', async () => {
          const errSpy = spyOn(OpLog, 'error');
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(true));
          setupEncryptedNoKeyDownload();

          try {
            await service.downloadRemoteOps(mockApiProvider);
          } catch {
            // expected
          }

          expect(errSpy).toHaveBeenCalledWith(jasmine.stringMatching(NO_KEY_MSG));
          expect(OpLog.normal).not.toHaveBeenCalledWith(
            jasmine.stringMatching(NO_KEY_MSG),
          );
        });

        it('logs loudly (error) for a never-synced client whose local config still flags encryption on (wiped-store dropped-credential)', async () => {
          const errSpy = spyOn(OpLog, 'error');
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(false));
          mockApiProvider.isEncryptionEnabled = jasmine
            .createSpy('isEncryptionEnabled')
            .and.returnValue(Promise.resolve(true));
          setupEncryptedNoKeyDownload();

          try {
            await service.downloadRemoteOps(mockApiProvider);
          } catch {
            // expected
          }

          expect(errSpy).toHaveBeenCalledWith(jasmine.stringMatching(NO_KEY_MSG));
          expect(OpLog.normal).not.toHaveBeenCalledWith(
            jasmine.stringMatching(NO_KEY_MSG),
          );
        });
      });

      it('logs only safe identifiers for an attributable encrypted-operation failure', async () => {
        const errorSpy = spyOn(OpLog, 'error');
        const diagnosticError = new OperationDecryptionError({
          encryptedOperationCount: 2,
          decryptedCount: 1,
          parsedCount: 1,
          passwordEvidence: 'confirmed-for-some-operations',
          failures: [
            { operationId: 'op-corrupt', encryptedBatchIndex: 1, stage: 'decrypt' },
          ],
        });
        mockApiProvider.getEncryptKey = jasmine
          .createSpy('getEncryptKey')
          .and.returnValue(Promise.resolve('private-encryption-key'));
        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              // Duplicate the untrusted ID so only the encrypted batch index can
              // map the failure to the correct server sequence.
              {
                serverSeq: 41,
                receivedAt: Date.now(),
                op: {
                  id: 'op-corrupt',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: 'private-earlier-encrypted-payload',
                  isPayloadEncrypted: true,
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
              {
                serverSeq: 42,
                receivedAt: Date.now(),
                op: {
                  id: 'op-corrupt',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: 'private-encrypted-payload',
                  isPayloadEncrypted: true,
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 42,
          }),
        );
        mockEncryptionService.decryptOperations.and.rejectWith(diagnosticError);

        await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejectedWith(
          diagnosticError,
        );

        expect(errorSpy).toHaveBeenCalledWith(
          'OperationLogDownloadService: Encrypted operation batch could not be processed.',
          {
            encryptedOperationCount: 2,
            decryptedCount: 1,
            parsedCount: 1,
            decryptedOpsInEarlierBatches: 0,
            passwordEvidence: 'confirmed-for-some-operations',
            failureCount: 1,
            // The fixture payloads are not base64, so no salt is readable.
            decryptedSaltCount: 0,
          },
          {
            opId: 'op-corrupt',
            encryptedBatchIndex: 1,
            stage: 'decrypt',
            serverSeq: 42,
            clientId: 'c1',
            payloadLength: 'private-encrypted-payload'.length,
          },
        );
        const serializedLogCalls = JSON.stringify(errorSpy.calls.allArgs());
        expect(serializedLogCalls).not.toContain('private-earlier-encrypted-payload');
        expect(serializedLogCalls).not.toContain('private-encrypted-payload');
        expect(serializedLogCalls).not.toContain('private-encryption-key');
      });

      // #9256: destructive overwrites must be able to name the remote ops this
      // device could not decrypt, which the clean slate would delete.
      describe('undecryptable remote ops marker', () => {
        const encryptedOp = (
          serverSeq: number,
          id: string,
        ): { serverSeq: number; receivedAt: number; op: SyncOperation } => ({
          serverSeq,
          receivedAt: Date.now(),
          op: {
            id,
            clientId: 'c1',
            actionType: '[Task] Add' as ActionType,
            opType: OpType.Create,
            entityType: 'TASK',
            payload: `ciphertext-${id}`,
            isPayloadEncrypted: true,
            vectorClock: {},
            timestamp: Date.now(),
            schemaVersion: 1,
          },
        });
        const failingPage = {
          ops: [encryptedOp(5, 'op-x'), encryptedOp(6, 'op-y')],
          hasMore: false,
          latestSeq: 6,
        };
        const decryptFailure = new OperationDecryptionError({
          encryptedOperationCount: 2,
          decryptedCount: 0,
          parsedCount: 0,
          passwordEvidence: 'no-operation-decrypted',
          failures: [{ operationId: 'op-x', encryptedBatchIndex: 0, stage: 'decrypt' }],
        });

        beforeEach(() => {
          spyOn(OpLog, 'error');
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.resolveTo('key');
          mockApiProvider.getLastServerSeq.and.resolveTo(4);
        });

        it('is set by a failed decrypt with the failing page op count', async () => {
          expect(service.getUndecryptableRemoteOps()).toBeNull();
          mockApiProvider.downloadOps.and.resolveTo(failingPage);
          mockEncryptionService.decryptOperations.and.rejectWith(decryptFailure);

          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          expect(service.getUndecryptableRemoteOps()).toEqual({ opCount: 2 });
        });

        it('is retired by a later download that reaches the server head', async () => {
          mockApiProvider.downloadOps.and.resolveTo(failingPage);
          mockEncryptionService.decryptOperations.and.rejectWith(decryptFailure);
          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          mockEncryptionService.decryptOperations.and.callFake(async (ops) =>
            ops.map((op) => ({ ...op, payload: {}, isPayloadEncrypted: false })),
          );
          await service.downloadRemoteOps(mockApiProvider);

          expect(service.getUndecryptableRemoteOps()).toBeNull();
        });

        it('survives a sync-epoch bump that left the server untouched (#10864)', async () => {
          // "Sign out all other devices" and an overwrite that failed after its
          // bump both move the epoch; the undecryptable ops are still there.
          mockApiProvider.downloadOps.and.resolveTo(failingPage);
          mockEncryptionService.decryptOperations.and.rejectWith(decryptFailure);
          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          mockProviderManager.syncEpoch = 4;

          expect(service.getUndecryptableRemoteOps()).toEqual({ opCount: 2 });
        });

        it('is retired when the active provider changes', async () => {
          mockApiProvider.downloadOps.and.resolveTo(failingPage);
          mockEncryptionService.decryptOperations.and.rejectWith(decryptFailure);
          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          activeProvider = { id: 'WebDAV' };

          expect(service.getUndecryptableRemoteOps()).toBeNull();
        });

        it('is retired once a clean slate replaced the server', async () => {
          mockApiProvider.downloadOps.and.resolveTo(failingPage);
          mockEncryptionService.decryptOperations.and.rejectWith(decryptFailure);
          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          service.clearUndecryptableRemoteOps();

          expect(service.getUndecryptableRemoteOps()).toBeNull();
        });

        it('is not set for file-based providers', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          mockApiProvider.downloadOps.and.resolveTo(failingPage);
          mockEncryptionService.decryptOperations.and.rejectWith(decryptFailure);

          await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejected();

          expect(service.getUndecryptableRemoteOps()).toBeNull();
        });
      });

      it('carries decrypted ops from earlier pages as run-level password evidence', async () => {
        const errorSpy = spyOn(OpLog, 'error');
        const makeEncryptedServerOp = (
          serverSeq: number,
          id: string,
        ): { serverSeq: number; receivedAt: number; op: SyncOperation } => ({
          serverSeq,
          receivedAt: Date.now(),
          op: {
            id,
            clientId: 'c1',
            actionType: '[Task] Add' as ActionType,
            opType: OpType.Create,
            entityType: 'TASK',
            payload: `ciphertext-${id}`,
            isPayloadEncrypted: true,
            vectorClock: {},
            timestamp: Date.now(),
            schemaVersion: 1,
          },
        });
        mockApiProvider.getEncryptKey = jasmine
          .createSpy('getEncryptKey')
          .and.returnValue(Promise.resolve('private-encryption-key'));
        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
        mockApiProvider.downloadOps.and.returnValues(
          Promise.resolve({
            ops: [
              makeEncryptedServerOp(1, 'op-page1-a'),
              makeEncryptedServerOp(2, 'op-page1-b'),
            ],
            hasMore: true,
            latestSeq: 3,
          }),
          Promise.resolve({
            ops: [makeEncryptedServerOp(3, 'op-final')],
            hasMore: false,
            latestSeq: 3,
          }),
        );
        // The failing batch alone decrypted nothing (the #9256 shape: a single
        // corrupt op on the final page) — only the earlier page proves the key.
        const diagnosticError = new OperationDecryptionError({
          encryptedOperationCount: 1,
          decryptedCount: 0,
          parsedCount: 0,
          passwordEvidence: 'no-operation-decrypted',
          failures: [
            { operationId: 'op-final', encryptedBatchIndex: 0, stage: 'decrypt' },
          ],
        });
        mockEncryptionService.decryptOperations.and.callFake(async (ops) => {
          if (ops.some((op) => op.id === 'op-final')) {
            throw diagnosticError;
          }
          return ops.map((op) => ({
            ...op,
            payload: {},
            isPayloadEncrypted: false,
          }));
        });

        await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejectedWith(
          diagnosticError,
        );

        expect(errorSpy).toHaveBeenCalledWith(
          'OperationLogDownloadService: Encrypted operation batch could not be processed.',
          jasmine.objectContaining({
            decryptedOpsInEarlierBatches: 2,
            passwordEvidence: 'confirmed-for-some-operations',
            failureCount: 1,
          }),
          {
            opId: 'op-final',
            encryptedBatchIndex: 0,
            stage: 'decrypt',
            serverSeq: 3,
            clientId: 'c1',
            payloadLength: 'ciphertext-op-final'.length,
          },
        );
      });

      it('resets the earlier-batches evidence on gap reset because the key may change', async () => {
        const errorSpy = spyOn(OpLog, 'error');
        const makeEncryptedServerOp = (
          serverSeq: number,
          id: string,
        ): { serverSeq: number; receivedAt: number; op: SyncOperation } => ({
          serverSeq,
          receivedAt: Date.now(),
          op: {
            id,
            clientId: 'c1',
            actionType: '[Task] Add' as ActionType,
            opType: OpType.Create,
            entityType: 'TASK',
            payload: `ciphertext-${id}`,
            isPayloadEncrypted: true,
            vectorClock: {},
            timestamp: Date.now(),
            schemaVersion: 1,
          },
        });
        mockApiProvider.getEncryptKey = jasmine
          .createSpy('getEncryptKey')
          .and.returnValue(Promise.resolve('private-encryption-key'));
        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
        mockApiProvider.downloadOps.and.returnValues(
          // Page decrypts fine → evidence counter reaches 2.
          Promise.resolve({
            ops: [
              makeEncryptedServerOp(101, 'op-pre-gap-a'),
              makeEncryptedServerOp(102, 'op-pre-gap-b'),
            ],
            hasMore: true,
            latestSeq: 200,
          }),
          // Server signals a gap → reset branch re-fetches the key; pre-reset
          // decrypts are no evidence for the key used after it.
          Promise.resolve({
            ops: [],
            hasMore: false,
            latestSeq: 1,
            gapDetected: true,
          }),
          // Re-download from zero fails to decrypt.
          Promise.resolve({
            ops: [makeEncryptedServerOp(1, 'op-after-gap')],
            hasMore: false,
            latestSeq: 1,
          }),
        );
        const diagnosticError = new OperationDecryptionError({
          encryptedOperationCount: 1,
          decryptedCount: 0,
          parsedCount: 0,
          passwordEvidence: 'no-operation-decrypted',
          failures: [
            { operationId: 'op-after-gap', encryptedBatchIndex: 0, stage: 'decrypt' },
          ],
        });
        mockEncryptionService.decryptOperations.and.callFake(async (ops) => {
          if (ops.some((op) => op.id === 'op-after-gap')) {
            throw diagnosticError;
          }
          return ops.map((op) => ({
            ...op,
            payload: {},
            isPayloadEncrypted: false,
          }));
        });

        await expectAsync(service.downloadRemoteOps(mockApiProvider)).toBeRejectedWith(
          diagnosticError,
        );

        expect(errorSpy).toHaveBeenCalledWith(
          'OperationLogDownloadService: Encrypted operation batch could not be processed.',
          jasmine.objectContaining({
            decryptedOpsInEarlierBatches: 0,
            passwordEvidence: 'no-operation-decrypted',
          }),
          jasmine.objectContaining({ opId: 'op-after-gap' }),
        );
      });

      // #9256: a fresh install decrypted ~30.5k ops, then one page failed and
      // the whole run was discarded, leaving the device with nothing.
      describe('keepDecryptedPrefix', () => {
        const encryptedServerOp = (
          serverSeq: number,
          id: string,
        ): { serverSeq: number; receivedAt: number; op: SyncOperation } => ({
          serverSeq,
          receivedAt: Date.now(),
          op: {
            id,
            clientId: 'c1',
            actionType: '[Task] Add' as ActionType,
            opType: OpType.Create,
            entityType: 'TASK',
            payload: `ciphertext-${id}`,
            isPayloadEncrypted: true,
            vectorClock: {},
            timestamp: Date.now(),
            schemaVersion: 1,
          },
        });
        const decryptError = (opId: string): OperationDecryptionError =>
          new OperationDecryptionError({
            encryptedOperationCount: 1,
            decryptedCount: 0,
            parsedCount: 0,
            passwordEvidence: 'no-operation-decrypted',
            failures: [{ operationId: opId, encryptedBatchIndex: 0, stage: 'decrypt' }],
          });
        // Page 1 (seq 1-2) decrypts; page 2 (seq 3, 'op-bad') does not.
        const serveGoodPageThenBadPage = (): OperationDecryptionError => {
          const error = decryptError('op-bad');
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve('key'));
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValues(
            Promise.resolve({
              ops: [encryptedServerOp(1, 'op-a'), encryptedServerOp(2, 'op-b')],
              hasMore: true,
              latestSeq: 3,
            }),
            Promise.resolve({
              ops: [encryptedServerOp(3, 'op-bad')],
              hasMore: false,
              latestSeq: 3,
            }),
          );
          mockEncryptionService.decryptOperations.and.callFake(async (ops) => {
            if (ops.some((op) => op.id === 'op-bad')) {
              throw error;
            }
            return ops.map((op) => ({ ...op, payload: {}, isPayloadEncrypted: false }));
          });
          return error;
        };

        it('keeps the decrypted pages and stops the cursor before the failing page', async () => {
          const errorSpy = spyOn(OpLog, 'error');
          const error = serveGoodPageThenBadPage();

          const result = await service.downloadRemoteOps(mockApiProvider, {
            keepDecryptedPrefix: true,
          });

          expect(result.success).toBeTrue();
          expect(result.newOps.map((op) => op.id)).toEqual(['op-a', 'op-b']);
          // The caller persists this as the cursor, so the next download starts
          // at the failing page and raises the decrypt error there.
          expect(result.success && result.latestServerSeq).toBe(2);
          // Handed to the caller, which throws it after applying the prefix.
          expect(result.success && result.decryptErrorAfterKeptPrefix).toBe(error);
          // Stopped short of the server head, so not a completed remote check.
          expect(mockSuperSyncStatusService.markRemoteChecked).not.toHaveBeenCalled();
          expect(errorSpy).toHaveBeenCalledWith(
            'OperationLogDownloadService: Encrypted operation batch could not be processed.',
            jasmine.objectContaining({ decryptedOpsInEarlierBatches: 2 }),
            jasmine.objectContaining({ opId: 'op-bad' }),
          );
        });

        it('arms the undecryptable remote ops marker for a kept prefix', async () => {
          spyOn(OpLog, 'error');
          serveGoodPageThenBadPage();

          const result = await service.downloadRemoteOps(mockApiProvider, {
            keepDecryptedPrefix: true,
          });

          expect(result.success && result.decryptErrorAfterKeptPrefix).toBeTruthy();
          // The prefix stopped short of the head, so it must not retire the marker.
          expect(service.getUndecryptableRemoteOps()).toEqual({ opCount: 1 });
        });

        it('still throws when the failing page is the first page of the run', async () => {
          const error = decryptError('op-bad');
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve('key'));
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(2));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [encryptedServerOp(3, 'op-bad')],
              hasMore: false,
              latestSeq: 3,
            }),
          );
          mockEncryptionService.decryptOperations.and.rejectWith(error);

          await expectAsync(
            service.downloadRemoteOps(mockApiProvider, { keepDecryptedPrefix: true }),
          ).toBeRejectedWith(error);
        });

        // Each of these either replaces local state wholesale or resolves a
        // conflict the server detected against its full head, so a prefix
        // would be applied as if it were the whole server history.
        const cases: { name: string; options: RemoteOpsDownloadOptions }[] = [
          { name: 'without the opt-in', options: {} },
          {
            name: 'on a forced seq-0 download',
            options: { keepDecryptedPrefix: true, forceFromSeq0: true },
          },
          {
            name: 'on a re-delivery retry',
            options: { keepDecryptedPrefix: true, isReDeliveryRetry: true },
          },
          {
            name: 'on a raw rebuild',
            options: { keepDecryptedPrefix: true, includeOwnAndAppliedOps: true },
          },
        ];
        for (const { name, options } of cases) {
          it(`discards the run and throws ${name}`, async () => {
            spyOn(OpLog, 'error');
            const error = serveGoodPageThenBadPage();

            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, options),
            ).toBeRejectedWith(error);
          });
        }

        it('discards the run and throws for file-based providers', async () => {
          spyOn(OpLog, 'error');
          const error = serveGoodPageThenBadPage();
          mockApiProvider.providerMode = 'fileSnapshotOps';

          await expectAsync(
            service.downloadRemoteOps(mockApiProvider, { keepDecryptedPrefix: true }),
          ).toBeRejectedWith(error);
        });

        it('discards the run and throws after a gap reset', async () => {
          spyOn(OpLog, 'error');
          const error = decryptError('op-bad');
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve('key'));
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
          mockApiProvider.downloadOps.and.returnValues(
            Promise.resolve({ ops: [], hasMore: false, latestSeq: 3, gapDetected: true }),
            Promise.resolve({
              ops: [encryptedServerOp(1, 'op-a'), encryptedServerOp(2, 'op-b')],
              hasMore: true,
              latestSeq: 3,
            }),
            Promise.resolve({
              ops: [encryptedServerOp(3, 'op-bad')],
              hasMore: false,
              latestSeq: 3,
            }),
          );
          mockEncryptionService.decryptOperations.and.callFake(async (ops) => {
            if (ops.some((op) => op.id === 'op-bad')) {
              throw error;
            }
            return ops.map((op) => ({ ...op, payload: {}, isPayloadEncrypted: false }));
          });

          await expectAsync(
            service.downloadRemoteOps(mockApiProvider, { keepDecryptedPrefix: true }),
          ).toBeRejectedWith(error);
        });
      });

      // GHSA-8pxh-mgc7-gp3g: reject an inbound plaintext op when SuperSync
      // encryption is enabled (isPayloadEncrypted is unauthenticated metadata a
      // malicious server can forge to inject an attacker-authored plaintext op).
      describe('plaintext-injection guard (GHSA-8pxh-mgc7-gp3g)', () => {
        const plaintextOpResponse = (): ReturnType<
          (typeof mockApiProvider)['downloadOps']
        > =>
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: Date.now(),
                op: {
                  id: 'op-forged',
                  clientId: 'attacker',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: { title: 'forged' },
                  isPayloadEncrypted: false,
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
          }) as ReturnType<(typeof mockApiProvider)['downloadOps']>;

        beforeEach(() => {
          (mockApiProvider as { isEncryptionMandatory?: boolean }).isEncryptionMandatory =
            true;
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve('the-key'));
        });

        it('rejects a plaintext op when encryption is enabled', async () => {
          mockApiProvider.isEncryptionEnabled = jasmine
            .createSpy('isEncryptionEnabled')
            .and.returnValue(Promise.resolve(true));
          mockApiProvider.downloadOps.and.returnValue(plaintextOpResponse());

          await expectAsync(
            service.downloadRemoteOps(mockApiProvider),
          ).toBeRejectedWithError(OperationIntegrityError);
        });

        it('fails closed even when the key is dropped (config intent, not key presence)', async () => {
          // Dropped-credential state: encryption still enabled in config but
          // getEncryptKey returns undefined. A `!!encryptKey` gate would fail OPEN
          // here; gating on isEncryptionEnabled keeps it closed.
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve(undefined));
          mockApiProvider.isEncryptionEnabled = jasmine
            .createSpy('isEncryptionEnabled')
            .and.returnValue(Promise.resolve(true));
          mockApiProvider.downloadOps.and.returnValue(plaintextOpResponse());

          await expectAsync(
            service.downloadRemoteOps(mockApiProvider),
          ).toBeRejectedWithError(OperationIntegrityError);
        });

        it('allows plaintext when encryption is not enabled (legacy never-encrypted account)', async () => {
          mockApiProvider.isEncryptionEnabled = jasmine
            .createSpy('isEncryptionEnabled')
            .and.returnValue(Promise.resolve(false));
          mockApiProvider.downloadOps.and.returnValue(plaintextOpResponse());

          const result = await service.downloadRemoteOps(mockApiProvider);
          expect(result.success).toBe(true);
          expect(result.newOps.length).toBe(1);
        });
      });

      it('should detect and warn about clock drift after retry', fakeAsync(() => {
        const driftMs = CLOCK_DRIFT_THRESHOLD_MS + 60000; // Threshold + 1 min
        const initialTime = Date.now();
        const serverCurrentTime = initialTime - driftMs; // Server clock is behind

        // Spy on Date.now() to return consistent time during the test
        spyOn(Date, 'now').and.returnValue(initialTime);

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: serverCurrentTime,
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            // Server's current time (this is what we check for clock drift)
            serverTime: serverCurrentTime,
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises

        // Warning should not be shown immediately
        expect(OpLog.warn).not.toHaveBeenCalled();

        // After 1 second retry, warning should appear
        flush(); // Flush all pending timers

        expect(OpLog.warn).toHaveBeenCalledWith(
          'OperationLogDownloadService: Clock drift detected',
          jasmine.objectContaining({
            driftMinutes: jasmine.any(String),
            direction: 'client ahead',
          }),
        );
        expect(mockSnackService.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: 'ERROR',
            msg: T.F.SYNC.S.CLOCK_DRIFT_WARNING,
          }),
        );
      }));

      it('should not warn if clock drift resolves after retry', fakeAsync(() => {
        const driftMs = CLOCK_DRIFT_THRESHOLD_MS + 60000; // Initial drift exceeds threshold
        const initialTime = Date.now();
        const serverCurrentTime = initialTime - driftMs;

        // Track Date.now() calls to simulate clock correction
        let dateNowCallCount = 0;
        spyOn(Date, 'now').and.callFake(() => {
          dateNowCallCount++;
          // First call (initial check): return time with drift
          // Subsequent calls (after retry): return corrected time (close to server time)
          if (dateNowCallCount <= 2) {
            return initialTime; // Initial check shows drift
          }
          // After "clock correction", drift is now within threshold
          return serverCurrentTime + 60000; // Only 1 minute drift
        });

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: serverCurrentTime,
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            serverTime: serverCurrentTime,
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises
        tick(1000); // Wait for retry

        // Should NOT warn because drift resolved after retry
        expect(OpLog.warn).not.toHaveBeenCalled();
        expect(mockSnackService.open).not.toHaveBeenCalled();
      }));

      it('should not warn about clock drift if within threshold', async () => {
        const smallDriftMs = CLOCK_DRIFT_THRESHOLD_MS - 60000; // Threshold - 1 min
        const serverTime = Date.now() - smallDriftMs;

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: serverTime,
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            serverTime,
          }),
        );

        await service.downloadRemoteOps(mockApiProvider);

        expect(OpLog.warn).not.toHaveBeenCalled();
        expect(mockSnackService.open).not.toHaveBeenCalled();
      });

      it('should only warn about clock drift once per session', fakeAsync(() => {
        const driftMs = CLOCK_DRIFT_THRESHOLD_MS + 60000; // Threshold + 1 min
        const initialTime = Date.now();
        const serverCurrentTime = initialTime - driftMs;

        // Spy on Date.now() to return consistent time during the test
        spyOn(Date, 'now').and.returnValue(initialTime);

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: serverCurrentTime,
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            serverTime: serverCurrentTime,
          }),
        );

        // First call - should warn after retry
        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises
        flush(); // Flush all pending timers
        expect(OpLog.warn).toHaveBeenCalledTimes(1);

        // Second call - should NOT warn again
        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises
        flush(); // Flush all pending timers (if any)
        expect(OpLog.warn).toHaveBeenCalledTimes(1);
      }));

      it('should NOT warn about clock drift when operations are just old (not actual drift)', fakeAsync(() => {
        // BUG FIX TEST: The old implementation compared Date.now() with receivedAt
        // (when the op was uploaded). If ops are 12 hours old, it would incorrectly
        // warn about "clock drift" even though clocks are synchronized.
        //
        // The fix: Use serverTime from the response (server's current time) instead
        // of receivedAt (when the op was uploaded).
        const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
        const twelveHoursAgo = Date.now() - TWELVE_HOURS_MS;

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: twelveHoursAgo, // Op was uploaded 12 hours ago
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: twelveHoursAgo,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            // Server's current time is NOW (no drift)
            serverTime: Date.now(),
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises
        tick(1000); // Wait for retry

        // Should NOT warn - there's no actual clock drift, ops are just old
        expect(OpLog.warn).not.toHaveBeenCalled();
        expect(mockSnackService.open).not.toHaveBeenCalled();
      }));

      it('should warn about clock drift using serverTime from response', fakeAsync(() => {
        // When server sends its current time and it differs significantly from
        // client time, we should warn about clock drift
        const driftMs = CLOCK_DRIFT_THRESHOLD_MS + 60000; // 6 minutes drift
        const initialTime = Date.now();
        const serverCurrentTime = initialTime - driftMs; // Server clock is 6 min behind

        // Spy on Date.now() to return consistent time during the test
        spyOn(Date, 'now').and.returnValue(initialTime);

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: serverCurrentTime - 1000, // Op was received 1 sec before response
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: serverCurrentTime - 1000,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            serverTime: serverCurrentTime, // Server's current time
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises
        flush(); // Flush all pending timers

        // Should warn because serverTime differs from client time
        expect(OpLog.warn).toHaveBeenCalledWith(
          'OperationLogDownloadService: Clock drift detected',
          jasmine.objectContaining({
            driftMinutes: jasmine.any(String),
            direction: 'client ahead',
          }),
        );
      }));

      it('should clear a pending clock drift retry when a newer check supersedes it', fakeAsync(() => {
        const driftMs = CLOCK_DRIFT_THRESHOLD_MS + 60000;
        const initialTime = Date.now();
        const staleDriftedServerTime = initialTime - driftMs;
        spyOn(Date, 'now').and.returnValue(initialTime);

        mockApiProvider.downloadOps.and.returnValues(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: staleDriftedServerTime,
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            serverTime: staleDriftedServerTime,
          }),
          Promise.resolve({
            ops: [
              {
                serverSeq: 2,
                receivedAt: initialTime,
                op: {
                  id: 'op-2',
                  clientId: 'c1',
                  actionType: '[Task] Update' as ActionType,
                  opType: OpType.Update,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 2,
            serverTime: initialTime,
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick();
        service.downloadRemoteOps(mockApiProvider);
        tick();
        flush();

        expect(OpLog.warn).not.toHaveBeenCalled();
        expect(mockSnackService.open).not.toHaveBeenCalled();
      }));

      it('should not postpone a pending clock drift retry when drift persists', fakeAsync(() => {
        const driftMs = CLOCK_DRIFT_THRESHOLD_MS + 60000;
        const initialTime = Date.now();
        const firstServerTime = initialTime - driftMs;
        const secondServerTime = initialTime - driftMs - 1000;
        spyOn(Date, 'now').and.returnValue(initialTime);

        mockApiProvider.downloadOps.and.returnValues(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: firstServerTime,
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            serverTime: firstServerTime,
          }),
          Promise.resolve({
            ops: [
              {
                serverSeq: 2,
                receivedAt: secondServerTime,
                op: {
                  id: 'op-2',
                  clientId: 'c1',
                  actionType: '[Task] Update' as ActionType,
                  opType: OpType.Update,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: initialTime,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 2,
            serverTime: secondServerTime,
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick();
        tick(500);

        service.downloadRemoteOps(mockApiProvider);
        tick();
        tick(500);

        expect(OpLog.warn).toHaveBeenCalledWith(
          'OperationLogDownloadService: Clock drift detected',
          jasmine.objectContaining({
            driftMinutes: jasmine.any(String),
            direction: 'client ahead',
          }),
        );
        expect(mockSnackService.open).toHaveBeenCalledTimes(1);
      }));

      it('should skip clock drift check when serverTime is not provided (backwards compatibility)', fakeAsync(() => {
        // Old servers may not provide serverTime. In this case, we should NOT
        // check clock drift at all because using receivedAt would give false positives.
        const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
        const twelveHoursAgo = Date.now() - TWELVE_HOURS_MS;

        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: twelveHoursAgo, // Old op
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: twelveHoursAgo,
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 1,
            // serverTime is NOT provided (old server)
          }),
        );

        service.downloadRemoteOps(mockApiProvider);
        tick(); // Resolve promises
        tick(1000); // Wait for potential retry

        // Should NOT warn - no serverTime means we can't reliably detect drift
        expect(OpLog.warn).not.toHaveBeenCalled();
        expect(mockSnackService.open).not.toHaveBeenCalled();
      }));

      it('should acquire lock before downloading', async () => {
        await service.downloadRemoteOps(mockApiProvider);

        expect(mockLockService.request).toHaveBeenCalledWith(
          'sp_op_log_download',
          jasmine.any(Function),
        );
      });

      it('should download operations with pagination', async () => {
        mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
        mockApiProvider.downloadOps.and.returnValues(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: Date.now(),
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: true,
            latestSeq: 2,
          }),
          Promise.resolve({
            ops: [
              {
                serverSeq: 2,
                receivedAt: Date.now(),
                op: {
                  id: 'op-2',
                  clientId: 'c1',
                  actionType: '[Task] Update' as ActionType,
                  opType: OpType.Update,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 2,
          }),
        );

        const result = await service.downloadRemoteOps(mockApiProvider);

        expect(result.newOps.length).toBe(2);
        expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(2);
      });

      it('should reject an empty page that claims more data', async () => {
        mockApiProvider.downloadOps.and.resolveTo({
          ops: [],
          hasMore: true,
          latestSeq: 10,
        });

        const result = await service.downloadRemoteOps(mockApiProvider);

        expect(result.success).toBeFalse();
        expect(result.newOps).toEqual([]);
        expect(mockSuperSyncStatusService.markRemoteChecked).not.toHaveBeenCalled();
      });

      it('should reject a page that does not advance its cursor while claiming more data', async () => {
        mockApiProvider.getLastServerSeq.and.resolveTo(5);
        mockApiProvider.downloadOps.and.resolveTo({
          ops: [
            {
              serverSeq: 5,
              receivedAt: Date.now(),
              op: {
                id: 'op-stuck',
                clientId: 'c1',
                actionType: '[Task] Update' as ActionType,
                opType: OpType.Update,
                entityType: 'TASK',
                payload: {},
                vectorClock: {},
                timestamp: Date.now(),
                schemaVersion: 1,
              },
            },
          ],
          hasMore: true,
          latestSeq: 10,
        });

        const result = await service.downloadRemoteOps(mockApiProvider);

        expect(result.success).toBeFalse();
        expect(result.newOps).toEqual([]);
        expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(1);
      });

      it('should filter already applied operations', async () => {
        mockOpLogStore.getAppliedOpIds.and.returnValue(
          Promise.resolve(new Set(['op-1'])),
        );
        mockApiProvider.downloadOps.and.returnValue(
          Promise.resolve({
            ops: [
              {
                serverSeq: 1,
                receivedAt: Date.now(),
                op: {
                  id: 'op-1',
                  clientId: 'c1',
                  actionType: '[Task] Add' as ActionType,
                  opType: OpType.Create,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
              {
                serverSeq: 2,
                receivedAt: Date.now(),
                op: {
                  id: 'op-2',
                  clientId: 'c1',
                  actionType: '[Task] Update' as ActionType,
                  opType: OpType.Update,
                  entityType: 'TASK',
                  payload: {},
                  vectorClock: {},
                  timestamp: Date.now(),
                  schemaVersion: 1,
                },
              },
            ],
            hasMore: false,
            latestSeq: 2,
          }),
        );

        const result = await service.downloadRemoteOps(mockApiProvider);

        expect(result.newOps.length).toBe(1);
        expect(result.newOps[0].id).toBe('op-2');
      });

      describe('ops the remote holds twice (#12947)', () => {
        const serverOp = (
          serverSeq: number,
          id: string,
          title: string,
        ): ServerSyncOperation => ({
          serverSeq,
          receivedAt: Date.now(),
          op: {
            id,
            clientId: 'c1',
            actionType: '[Task] Add' as ActionType,
            opType: OpType.Create,
            entityType: 'TASK',
            entityId: id,
            payload: { title },
            vectorClock: { c1: serverSeq },
            timestamp: serverSeq,
            schemaVersion: 1,
          },
        });
        const page = (
          ops: ServerSyncOperation[],
          rest: Partial<OpDownloadResponseForMode<'superSyncOps'>> = {},
        ): Promise<OpDownloadResponseForMode<'superSyncOps'>> =>
          Promise.resolve({ ops, hasMore: false, latestSeq: 9, ...rest });

        it('returns only the first copy, within a page and across pages', async () => {
          mockApiProvider.downloadOps.and.returnValues(
            page(
              [
                serverOp(1, 'op-1', 'first'),
                serverOp(2, 'op-2', 'first'),
                serverOp(3, 'op-1', 'second'),
              ],
              { hasMore: true },
            ),
            page([serverOp(4, 'op-2', 'second'), serverOp(5, 'op-3', 'first')]),
          );

          const { newOps } = await service.downloadRemoteOps(mockApiProvider);

          expect(newOps.map(({ id, payload }) => [id, payload])).toEqual([
            ['op-1', { title: 'first' }],
            ['op-2', { title: 'first' }],
            ['op-3', { title: 'first' }],
          ]);
        });

        it('returns an op again that it saw before a gap reset', async () => {
          mockApiProvider.getLastServerSeq.and.resolveTo(1);
          mockApiProvider.downloadOps.and.returnValues(
            page([serverOp(2, 'op-1', 'first')], { hasMore: true }),
            page([], { gapDetected: true }),
            page([serverOp(1, 'op-1', 'after reset')]),
          );

          const { newOps } = await service.downloadRemoteOps(mockApiProvider);

          expect(newOps.map(({ payload }) => payload)).toEqual([
            { title: 'after reset' },
          ]);
        });
      });

      it('should return success true for API sync', async () => {
        const result = await service.downloadRemoteOps(mockApiProvider);

        expect(result.success).toBeTrue();
        expect(result.failedFileCount).toBe(0);
      });

      describe('forceFromSeq0 option', () => {
        it('should download from seq 0 when forceFromSeq0 is true', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { c1: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 1,
            }),
          );

          await service.downloadRemoteOps(mockApiProvider, { forceFromSeq0: true });

          // Should start from 0, not from lastServerSeq (100)
          expect(mockApiProvider.downloadOps).toHaveBeenCalledWith(
            0,
            'test-client-id',
            500,
          );
        });

        it('should collect all op clocks when forceFromSeq0 is true', async () => {
          const clock1: Record<string, number> = { clientA: 1 };
          const clock2: Record<string, number> = { clientA: 1, clientB: 1 };
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: clock1,
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
                {
                  serverSeq: 2,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-2',
                    clientId: 'c2',
                    actionType: '[Task] Update' as ActionType,
                    opType: OpType.Update,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: clock2,
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 2,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider, {
            forceFromSeq0: true,
          });

          expect(result.allOpClocks).toBeDefined();
          expect(result.allOpClocks!.length).toBe(2);
          expect(result.allOpClocks![0]).toEqual({ clientA: 1 });
          expect(result.allOpClocks![1]).toEqual({ clientA: 1, clientB: 1 });
        });

        it('should include clocks from duplicate ops that are filtered out', async () => {
          // Mark op-1 as already applied
          mockOpLogStore.getAppliedOpIds.and.returnValue(
            Promise.resolve(new Set(['op-1'])),
          );

          const clock1: Record<string, number> = { clientA: 5 };
          const clock2: Record<string, number> = { clientA: 5, clientB: 1 };
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1', // Already applied - will be filtered from newOps
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: clock1, // Important clock data
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
                {
                  serverSeq: 2,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-2', // New op
                    clientId: 'c2',
                    actionType: '[Task] Update' as ActionType,
                    opType: OpType.Update,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: clock2,
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 2,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider, {
            forceFromSeq0: true,
          });

          // newOps should only contain the non-duplicate
          expect(result.newOps.length).toBe(1);
          expect(result.newOps[0].id).toBe('op-2');

          // But allOpClocks should include BOTH clocks
          expect(result.allOpClocks!.length).toBe(2);
          expect(result.allOpClocks![0]).toEqual({ clientA: 5 });
          expect(result.allOpClocks![1]).toEqual({ clientA: 5, clientB: 1 });
        });

        it('should not include allOpClocks when forceFromSeq0 is false', async () => {
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { clientA: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 1,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.allOpClocks).toBeUndefined();
        });

        it('should omit allOpClocks when no ops are returned from server', async () => {
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider, {
            forceFromSeq0: true,
          });

          // No ops means no clocks to collect
          expect(result.allOpClocks).toBeUndefined();
        });

        describe('resuming an interrupted re-delivery retry', () => {
          // The rejected-ops forced download spans many pages on a long history;
          // on mobile it is cut off whenever the app is backgrounded. Restarting
          // from seq 0 each time meant it never finished.
          const CURSOR = 20;
          const makeOp = (
            serverSeq: number,
            counter: number,
            clientId = 'remoteClient',
          ): { serverSeq: number; receivedAt: number; op: SyncOperation } => ({
            serverSeq,
            receivedAt: Date.now(),
            op: {
              id: `op-${serverSeq}`,
              clientId,
              actionType: '[Task] Update' as ActionType,
              opType: OpType.Update,
              entityType: 'TASK',
              payload: {},
              vectorClock: { [clientId]: counter },
              timestamp: Date.now(),
              schemaVersion: 1,
            },
          });
          const networkError = new Error('network down');
          const forcedRetry: RemoteOpsDownloadOptions = {
            forceFromSeq0: true,
            isReDeliveryRetry: true,
          };
          // remoteClient:10 is covered by the local clock; higher counters are new.
          let pages: Map<number, { ops: ReturnType<typeof makeOp>[]; hasMore: boolean }>;
          let failAtSinceSeq: number | undefined;

          beforeEach(() => {
            mockOpLogStore.getVectorClock.and.returnValue(
              Promise.resolve({ remoteClient: 10 }),
            );
            mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(CURSOR));
            pages = new Map([
              [0, { ops: [makeOp(1, 1), makeOp(2, 2)], hasMore: true }],
              [2, { ops: [makeOp(3, 3), makeOp(4, 4)], hasMore: true }],
              [4, { ops: [makeOp(5, 5), makeOp(6, 6)], hasMore: false }],
            ]);
            failAtSinceSeq = undefined;
            mockApiProvider.downloadOps.and.callFake((sinceSeq: number) => {
              if (sinceSeq === failAtSinceSeq) {
                return Promise.reject(networkError);
              }
              const page = pages.get(sinceSeq);
              if (!page) {
                return Promise.reject(new Error(`unexpected sinceSeq ${sinceSeq}`));
              }
              return Promise.resolve({ ...page, latestSeq: CURSOR });
            });
          });

          const requestedSinceSeqs = (): number[] =>
            mockApiProvider.downloadOps.calls.allArgs().map((args) => args[0]);

          it('should continue after the last completed page instead of seq 0', async () => {
            pages.set(0, {
              ops: [makeOp(1, 1, 'pageOneClient'), makeOp(2, 2)],
              hasMore: true,
            });
            mockOpLogStore.getVectorClock.and.resolveTo({
              remoteClient: 10,
              pageOneClient: 1,
            });
            failAtSinceSeq = 4;
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            failAtSinceSeq = undefined;
            mockApiProvider.downloadOps.calls.reset();
            const result = await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(requestedSinceSeqs()).toEqual([4]);
            expect(result.success).toBeTrue();
            expect(result.newOps).toEqual([]);
            // The skipped pages' clocks survive (merged); page 1 alone carries
            // `pageOneClient`, so dropping them would lose that entry.
            const merged = (result.allOpClocks ?? []).reduce<Record<string, number>>(
              (acc, clock) => {
                for (const [id, c] of Object.entries(clock)) {
                  acc[id] = Math.max(acc[id] ?? 0, c);
                }
                return acc;
              },
              {},
            );
            expect(merged).toEqual({ remoteClient: 6, pageOneClient: 1 });
          });

          it('should re-download a page holding a new op rather than skip it', async () => {
            pages.set(2, { ops: [makeOp(3, 3), makeOp(4, 11)], hasMore: true });
            failAtSinceSeq = 4;
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            failAtSinceSeq = undefined;
            mockApiProvider.downloadOps.calls.reset();
            const result = await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(requestedSinceSeqs()).toEqual([2, 4]);
            expect(result.newOps.map((op) => op.id)).toEqual(['op-4']);
          });

          it('should start from seq 0 again once a forced download completed', async () => {
            await service.downloadRemoteOps(mockApiProvider, forcedRetry);
            mockApiProvider.downloadOps.calls.reset();

            await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(requestedSinceSeqs()).toEqual([0, 2, 4]);
          });

          it('should still resume after the persisted cursor moved', async () => {
            // An accepted upload or another device's ops move the cursor between
            // attempts; that only means more is applied here.
            failAtSinceSeq = 4;
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            failAtSinceSeq = undefined;
            mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(CURSOR + 1));
            mockApiProvider.downloadOps.calls.reset();
            await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(requestedSinceSeqs()).toEqual([4]);
          });

          it('should not resume after the sync target or credentials changed', async () => {
            failAtSinceSeq = 4;
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            failAtSinceSeq = undefined;
            mockProviderManager.configEpoch++;
            mockApiProvider.downloadOps.calls.reset();
            await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(requestedSinceSeqs()).toEqual([0, 2, 4]);
          });

          it('should adopt a newer snapshot clock when the resumed page skips to a new full-state op', async () => {
            pages.set(0, {
              ops: [makeOp(1, 1), makeOp(2, 2)],
              hasMore: true,
              snapshotVectorClock: { oldSnapshot: 1 },
            } as never);
            failAtSinceSeq = 4;
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            failAtSinceSeq = undefined;
            pages.set(4, {
              ops: [makeOp(5, 5), makeOp(6, 6)],
              hasMore: false,
              snapshotVectorClock: { newSnapshot: 1 },
            } as never);
            const result = await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(result.snapshotVectorClock).toEqual({ newSnapshot: 1 });
          });

          it('should drop the checkpoint when the resumed download hits a gap', async () => {
            failAtSinceSeq = 4;
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            // Resume hits a gap (server reset); the gap re-download from seq 0
            // is itself cut off before the end-of-run clear.
            mockApiProvider.downloadOps.and.callFake((sinceSeq: number) =>
              sinceSeq === 4
                ? Promise.resolve({
                    ops: [],
                    hasMore: false,
                    latestSeq: 3,
                    gapDetected: true,
                  })
                : Promise.reject(networkError),
            );
            await expectAsync(
              service.downloadRemoteOps(mockApiProvider, forcedRetry),
            ).toBeRejectedWith(networkError);

            // The old epoch's checkpoint must not be resumed.
            mockApiProvider.downloadOps.and.resolveTo({
              ops: [],
              hasMore: false,
              latestSeq: 3,
            });
            mockApiProvider.downloadOps.calls.reset();
            await service.downloadRemoteOps(mockApiProvider, forcedRetry);

            expect(requestedSinceSeqs()).toEqual([0]);
          });
        });

        describe('re-delivered ops already covered by the local vector clock', () => {
          // A forced seq-0 download re-fetches everything after the server's latest
          // full-state op. Ops that compaction already pruned from the local log are
          // invisible to the applied-id filter, so without the clock filter an old
          // SYNC_IMPORT resurfaces as a "new incoming import" on every
          // concurrent-rejection retry and raises the conflict dialog.
          const makeServerOp = (
            serverSeq: number,
            id: string,
            clientId: string,
            vectorClock: Record<string, number>,
            opType: OpType = OpType.Update,
          ): { serverSeq: number; receivedAt: number; op: SyncOperation } => ({
            serverSeq,
            receivedAt: Date.now(),
            op: {
              id,
              clientId,
              actionType: '[Task] Update' as ActionType,
              opType,
              entityType: 'TASK',
              payload: {},
              vectorClock,
              timestamp: Date.now(),
              schemaVersion: 1,
            },
          });
          const serverOps = [
            makeServerOp(
              10,
              'old-import',
              'importClient',
              { importClient: 3 },
              OpType.SyncImport,
            ),
            makeServerOp(11, 'old-update', 'importClient', {
              importClient: 40,
              other: 2,
            }),
            makeServerOp(12, 'boundary-update', 'importClient', { importClient: 50 }),
            makeServerOp(13, 'newer-update', 'importClient', { importClient: 51 }),
            makeServerOp(14, 'unknown-client', 'clientX', { clientX: 1 }),
            // Past the persisted cursor, so never processed here (e.g. blocked on a
            // newer schema version) even though a resolver-merged clock covers it.
            makeServerOp(15, 'beyond-cursor', 'importClient', { importClient: 45 }),
          ];

          beforeEach(() => {
            mockOpLogStore.getVectorClock.and.returnValue(
              Promise.resolve({ importClient: 50, ownClient: 10 }),
            );
            mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(14));
            mockApiProvider.downloadOps.and.returnValue(
              Promise.resolve({ ops: serverOps, hasMore: false, latestSeq: 15 }),
            );
          });

          it('should skip ops behind the cursor whose author counter the local clock covers, but keep their clocks', async () => {
            const result = await service.downloadRemoteOps(mockApiProvider, {
              forceFromSeq0: true,
              isReDeliveryRetry: true,
            });

            expect(result.newOps.map((op) => op.id)).toEqual([
              'newer-update',
              'unknown-client',
              'beyond-cursor',
            ]);
            // Rebuilding clock state is the point of the forced download
            expect(result.allOpClocks!.length).toBe(6);
          });

          it('should deliver everything in raw-rebuild mode (includeOwnAndAppliedOps)', async () => {
            const result = await service.downloadRemoteOps(mockApiProvider, {
              forceFromSeq0: true,
              isReDeliveryRetry: true,
              includeOwnAndAppliedOps: true,
            });

            expect(result.newOps.length).toBe(6);
          });

          it('should deliver everything for a provider switch (forced, but not a re-delivery retry)', async () => {
            // SyncWrapperService sets forceFromSeq0 on a provider SWITCH so the
            // conflict gate can compare states. That cursor belongs to the
            // provider being switched back to and the local clock was advanced
            // by work done on the other provider, so filtering here would drop
            // the server's history with no dialog and no merge, and this device
            // would then upload its divergent state.
            const result = await service.downloadRemoteOps(mockApiProvider, {
              forceFromSeq0: true,
            });

            expect(result.newOps.length).toBe(6);
            expect(mockOpLogStore.getVectorClock).not.toHaveBeenCalled();
          });

          it('should leave the normal (non-forced) download untouched', async () => {
            const result = await service.downloadRemoteOps(mockApiProvider);

            expect(result.newOps.length).toBe(6);
            expect(mockOpLogStore.getVectorClock).not.toHaveBeenCalled();
          });

          it('should deliver everything for a forced seq-0 file-based download', async () => {
            mockApiProvider.providerMode = 'fileSnapshotOps';

            const result = await service.downloadRemoteOps(mockApiProvider, {
              forceFromSeq0: true,
              isReDeliveryRetry: true,
            });

            expect(result.newOps.length).toBe(6);
            expect(mockOpLogStore.getVectorClock).not.toHaveBeenCalled();
          });

          describe('file-based providers, every incremental download (#10119)', () => {
            // A file-based download returns the WHOLE remote op buffer, and the
            // adapter's serverSeq is the file syncVersion each op was written at.
            beforeEach(() => {
              mockApiProvider.providerMode = 'fileSnapshotOps';
            });

            it('should skip ops behind the cursor that the local clock covers', async () => {
              const result = await service.downloadRemoteOps(mockApiProvider);

              expect(result.newOps.map((op) => op.id)).toEqual([
                'newer-update',
                'unknown-client',
                'beyond-cursor',
              ]);
            });

            it('should not filter before the first completed download (cursor 0)', async () => {
              mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));

              const result = await service.downloadRemoteOps(mockApiProvider);

              expect(result.newOps.length).toBe(6);
              expect(mockOpLogStore.getVectorClock).not.toHaveBeenCalled();
            });

            it('should deliver everything in raw-rebuild mode (includeOwnAndAppliedOps)', async () => {
              const result = await service.downloadRemoteOps(mockApiProvider, {
                includeOwnAndAppliedOps: true,
              });

              expect(result.newOps.length).toBe(6);
            });

            it('should stop filtering after a gap reset (file replaced, stale cursor)', async () => {
              // Another client uploaded a snapshot: syncVersion restarts, so the
              // old cursor (14) would wrongly cover the re-fetched ops.
              mockApiProvider.downloadOps.and.returnValues(
                Promise.resolve({
                  ops: [],
                  hasMore: false,
                  latestSeq: 2,
                  gapDetected: true,
                }),
                Promise.resolve({
                  ops: [
                    makeServerOp(1, 'fresh-a', 'importClient', { importClient: 3 }),
                    makeServerOp(2, 'fresh-b', 'importClient', { importClient: 4 }),
                  ],
                  hasMore: false,
                  latestSeq: 2,
                  gapDetected: false,
                }),
              );

              const result = await service.downloadRemoteOps(mockApiProvider);

              expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(2);
              expect(result.newOps.map((op) => op.id)).toEqual(['fresh-a', 'fresh-b']);
            });
          });

          it('should stop filtering after a gap reset (new server epoch, stale cursor)', async () => {
            // A gap means the server was reset or replaced, so the re-fetched ops
            // carry seqs from a fresh epoch. The old cursor (14) would wrongly
            // cover them and the clock check passes for the same authors, so
            // without disabling the filter these are dropped and lost silently.
            mockApiProvider.downloadOps.and.returnValues(
              Promise.resolve({
                ops: [],
                hasMore: false,
                latestSeq: 2,
                gapDetected: true,
              }),
              Promise.resolve({
                ops: [
                  makeServerOp(1, 'fresh-a', 'importClient', { importClient: 3 }),
                  makeServerOp(2, 'fresh-b', 'importClient', { importClient: 4 }),
                ],
                hasMore: false,
                latestSeq: 2,
                gapDetected: false,
              }),
            );

            const result = await service.downloadRemoteOps(mockApiProvider, {
              forceFromSeq0: true,
              isReDeliveryRetry: true,
            });

            expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(2);
            expect(result.newOps.map((op) => op.id)).toEqual(['fresh-a', 'fresh-b']);
          });
        });
      });

      describe('snapshotVectorClock handling', () => {
        it('should capture snapshotVectorClock from first response', async () => {
          const snapshotClock = { clientA: 10, clientB: 5, clientC: 3 };
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 317,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-317',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { c1: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 317,
              snapshotVectorClock: snapshotClock,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.snapshotVectorClock).toEqual(snapshotClock);
        });

        it('should propagate the snapshot operation boundary for file providers', async () => {
          const remoteLastModified = 1_720_000_000_000;
          mockApiProvider.providerMode = 'fileSnapshotOps';
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 5,
              snapshotState: { tasks: [] },
              snapshotAppliedOpIds: ['op-in-snapshot'],
              remoteLastModified,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.providerMode).toBe('fileSnapshotOps');
          if (result.success && result.providerMode === 'fileSnapshotOps') {
            expect(result.snapshotAppliedOpIds).toEqual(['op-in-snapshot']);
            expect(result.remoteLastModified).toBe(remoteLastModified);
          }
        });

        it('should omit a malformed remote last-modified timestamp', async () => {
          mockApiProvider.providerMode = 'fileSnapshotOps';
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 5,
              snapshotState: { tasks: [] },
              remoteLastModified: 'not-a-timestamp' as unknown as number,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.providerMode).toBe('fileSnapshotOps');
          if (result.success && result.providerMode === 'fileSnapshotOps') {
            expect(result.remoteLastModified).toBeUndefined();
          }
        });

        it('should return snapshotVectorClock even when no new ops', async () => {
          const snapshotClock = { clientA: 10, clientB: 5 };
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 316,
              snapshotVectorClock: snapshotClock,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.snapshotVectorClock).toEqual(snapshotClock);
          expect(result.newOps.length).toBe(0);
        });

        it('should capture snapshotVectorClock from first page in paginated download', async () => {
          const snapshotClock = { clientA: 10, clientB: 5 };
          mockApiProvider.downloadOps.and.returnValues(
            // First page - has snapshotVectorClock
            Promise.resolve({
              ops: [
                {
                  serverSeq: 317,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-317',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { c1: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: true,
              latestSeq: 320,
              snapshotVectorClock: snapshotClock,
            }),
            // Second page - no snapshotVectorClock (only first response has it)
            Promise.resolve({
              ops: [
                {
                  serverSeq: 318,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-318',
                    clientId: 'c2',
                    actionType: '[Task] Update' as ActionType,
                    opType: OpType.Update,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { c2: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 320,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should have captured snapshotVectorClock from first response
          expect(result.snapshotVectorClock).toEqual(snapshotClock);
          expect(result.newOps.length).toBe(2);
        });

        it('should not have snapshotVectorClock when server does not send it', async () => {
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { c1: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 1,
              // No snapshotVectorClock
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.snapshotVectorClock).toBeUndefined();
        });

        it('should clear snapshotVectorClock when gap is detected and re-downloading', async () => {
          const staleSnapshotClock = { clientA: 5 };
          const freshSnapshotClock = { clientA: 10, clientB: 3 };

          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
          mockApiProvider.downloadOps.and.returnValues(
            // First response: gap detected with stale clock
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 50,
              gapDetected: true,
              snapshotVectorClock: staleSnapshotClock,
            }),
            // After reset: fresh clock
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: { c1: 1 },
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 50,
              snapshotVectorClock: freshSnapshotClock,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should have the fresh clock from after the reset
          expect(result.snapshotVectorClock).toEqual(freshSnapshotClock);
        });

        it('should work with forceFromSeq0 option and return snapshotVectorClock', async () => {
          const snapshotClock = { clientA: 100, clientB: 50 };
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(500));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 316,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-316',
                    clientId: 'c1',
                    actionType: '[All] Sync Import' as ActionType,
                    opType: 'SYNC_IMPORT' as OpType,
                    entityType: 'ALL',
                    payload: {},
                    vectorClock: snapshotClock,
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 316,
              snapshotVectorClock: snapshotClock,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider, {
            forceFromSeq0: true,
          });

          expect(result.snapshotVectorClock).toEqual(snapshotClock);
          expect(result.allOpClocks).toBeDefined();
          expect(result.allOpClocks!.length).toBe(1);
        });
      });

      describe('gap detection handling', () => {
        it('should reset lastServerSeq to 0 when gap is detected', async () => {
          // First call returns gap detected (client has stale sinceSeq)
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
          mockApiProvider.downloadOps.and.returnValues(
            // First response: gap detected, no ops
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 3,
              gapDetected: true,
            }),
            // Second response after reset: ops from beginning
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 3,
              gapDetected: false,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should have re-downloaded after detecting gap (caller is responsible for persisting lastServerSeq)
          expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(2);
          expect(result.newOps.length).toBe(1);
          // latestServerSeq is returned for caller to persist AFTER storing ops
          expect(result.latestServerSeq).toBe(3);
        });

        it('should only reset once per download session to prevent infinite loops', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
          // Both responses report gap - should only reset once
          mockApiProvider.downloadOps.and.returnValues(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0,
              gapDetected: true,
            }),
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0,
              gapDetected: true, // Still reports gap after reset
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should have exited after second download (no infinite loop)
          expect(mockApiProvider.downloadOps).toHaveBeenCalledTimes(2);
          // Download service no longer calls setLastServerSeq directly - caller handles persistence
          expect(mockApiProvider.setLastServerSeq).not.toHaveBeenCalled();
          // latestServerSeq is returned for caller to persist
          expect(result.latestServerSeq).toBe(0);
        });

        it('should clear accumulated ops when gap is detected mid-download', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValues(
            // First page: some ops
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-superseded',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: true,
              latestSeq: 10,
              gapDetected: false,
            }),
            // Second page: gap detected (shouldn't happen normally but test the logic)
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 5,
              gapDetected: true,
            }),
            // After reset: fresh ops
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-fresh',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 5,
              gapDetected: false,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should only contain the fresh op, not the superseded one
          expect(result.newOps.length).toBe(1);
          expect(result.newOps[0].id).toBe('op-fresh');
        });

        it('should return latestServerSeq even when no ops are returned', async () => {
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 5, // Server has ops but none new for us
              gapDetected: false,
            }),
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Download service returns latestServerSeq for caller to persist
          // (caller will persist it after storing any ops to IndexedDB)
          expect(result.latestServerSeq).toBe(5);
          // Download service no longer calls setLastServerSeq directly
          expect(mockApiProvider.setLastServerSeq).not.toHaveBeenCalled();
        });

        it('should re-fetch encryption key after gap detection for password change scenario', async () => {
          // This test prevents regression of the password change bug where:
          // 1. Client B syncs with OLD password
          // 2. Gap detected (Client A changed password and did clean slate)
          // 3. Client B re-downloads ops encrypted with NEW password
          // 4. Client B tries to decrypt with OLD password → FAILS
          //
          // The fix: Re-fetch encryption key after gap detection

          const encryptedOp = {
            serverSeq: 1,
            receivedAt: Date.now(),
            op: {
              id: 'op-encrypted',
              clientId: 'c1',
              actionType: '[Task] Add' as ActionType,
              opType: OpType.Create,
              entityType: 'TASK',
              payload: 'encrypted-payload-string',
              isPayloadEncrypted: true,
              vectorClock: {},
              timestamp: Date.now(),
              schemaVersion: 1,
            },
          };

          let getEncryptKeyCallCount = 0;
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.callFake(async () => {
              getEncryptKeyCallCount++;
              // First call returns old password, second call (after gap) returns new password
              return getEncryptKeyCallCount === 1 ? 'old-password' : 'new-password';
            });

          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(10));
          mockApiProvider.downloadOps.and.returnValues(
            // First response: gap detected (server was reset)
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 1,
              gapDetected: true,
            }),
            // Second response after gap reset: encrypted ops from server
            Promise.resolve({
              ops: [encryptedOp],
              hasMore: false,
              latestSeq: 1,
              gapDetected: false,
            }),
          );

          mockEncryptionService.decryptOperations.and.callFake(
            async (ops, encryptKey) => {
              // Verify the encryption key was re-fetched (should be 'new-password')
              if (encryptKey !== 'new-password') {
                throw new Error(
                  `Expected new-password after gap detection, got ${encryptKey}`,
                );
              }
              // Return decrypted ops
              return ops.map((op) => ({ ...op, isPayloadEncrypted: false }));
            },
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Verify getEncryptKey was called twice:
          // 1. Initially before download
          // 2. After gap detection
          expect(getEncryptKeyCallCount).toBe(2);

          // Verify decryption succeeded with new password
          expect(mockEncryptionService.decryptOperations).toHaveBeenCalledWith(
            jasmine.any(Array),
            'new-password', // Should use NEW password after gap
          );

          // Should have successfully downloaded the op
          expect(result.newOps.length).toBe(1);
          expect(result.newOps[0].id).toBe('op-encrypted');
        });

        it('should handle gap detection and fetch updated encryption key', async () => {
          // Verifies encryption key is re-fetched after gap detection
          const encryptedOp = {
            serverSeq: 1,
            receivedAt: Date.now(),
            op: {
              id: 'op-1',
              clientId: 'c1',
              actionType: '[Task] Add' as ActionType,
              opType: OpType.Create,
              entityType: 'TASK',
              payload: 'encrypted-payload',
              isPayloadEncrypted: true,
              vectorClock: {},
              timestamp: Date.now(),
              schemaVersion: 1,
            },
          };

          let getEncryptKeyCallCount = 0;
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.callFake(async () => {
              getEncryptKeyCallCount++;
              // Return different passwords to verify key is re-fetched
              return getEncryptKeyCallCount === 1 ? 'password-1' : 'password-2';
            });

          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(10));
          mockApiProvider.downloadOps.and.returnValues(
            // First response: gap detected
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 1,
              gapDetected: true,
            }),
            // After gap reset: encrypted ops
            Promise.resolve({
              ops: [encryptedOp],
              hasMore: false,
              latestSeq: 1,
              gapDetected: false,
            }),
          );

          mockEncryptionService.decryptOperations.and.callFake(async (ops) => {
            return ops.map((op) => ({ ...op, isPayloadEncrypted: false }));
          });

          await service.downloadRemoteOps(mockApiProvider);

          // Should have called getEncryptKey twice (initial + after gap)
          expect(getEncryptKeyCallCount).toBe(2);
        });

        it('should use updated encryption key even when no gap but key changed', async () => {
          // Scenario: Password updated via dialog between download calls
          // This shouldn't happen in practice (key is fetched upfront) but tests
          // that the fix doesn't break normal flow
          const encryptedOp = {
            serverSeq: 1,
            receivedAt: Date.now(),
            op: {
              id: 'op-1',
              clientId: 'c1',
              actionType: '[Task] Add' as ActionType,
              opType: OpType.Create,
              entityType: 'TASK',
              payload: 'encrypted',
              isPayloadEncrypted: true,
              vectorClock: {},
              timestamp: Date.now(),
              schemaVersion: 1,
            },
          };

          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.returnValue(Promise.resolve('correct-password'));

          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [encryptedOp],
              hasMore: false,
              latestSeq: 1,
              gapDetected: false,
            }),
          );

          mockEncryptionService.decryptOperations.and.callFake(
            async (ops, encryptKey) => {
              // Verify correct password is used
              expect(encryptKey).toBe('correct-password');
              return ops.map((op) => ({ ...op, isPayloadEncrypted: false }));
            },
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.newOps.length).toBe(1);
        });

        it('should re-fetch key on gap even when encryption was disabled then enabled', async () => {
          // Scenario: Encryption was disabled, then enabled with password change
          const encryptedOp = {
            serverSeq: 1,
            receivedAt: Date.now(),
            op: {
              id: 'op-encrypted',
              clientId: 'c1',
              actionType: '[Task] Add' as ActionType,
              opType: OpType.Create,
              entityType: 'TASK',
              payload: 'encrypted-payload',
              isPayloadEncrypted: true,
              vectorClock: {},
              timestamp: Date.now(),
              schemaVersion: 1,
            },
          };

          let getEncryptKeyCallCount = 0;
          mockApiProvider.getEncryptKey = jasmine
            .createSpy('getEncryptKey')
            .and.callFake(async () => {
              getEncryptKeyCallCount++;
              // First call: no key (encryption disabled)
              // Second call after gap: encryption enabled with new password
              return getEncryptKeyCallCount === 1 ? undefined : 'new-password';
            });

          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(5));
          mockApiProvider.downloadOps.and.returnValues(
            // Gap detected
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 1,
              gapDetected: true,
            }),
            // After gap: encrypted ops
            Promise.resolve({
              ops: [encryptedOp],
              hasMore: false,
              latestSeq: 1,
              gapDetected: false,
            }),
          );

          mockEncryptionService.decryptOperations.and.callFake(
            async (ops, encryptKey) => {
              // Should have the new password after gap
              expect(encryptKey).toBe('new-password');
              return ops.map((op) => ({ ...op, isPayloadEncrypted: false }));
            },
          );

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should have fetched key twice
          expect(getEncryptKeyCallCount).toBe(2);
          expect(result.newOps.length).toBe(1);
        });
      });

      describe('server migration detection for file-based providers', () => {
        it('should set needsFullStateUpload when empty server AND first connect AND has synced ops', async () => {
          // Scenario: User switches from SuperSync to Dropbox
          // - Server is empty (no sync-data.json file)
          // - First time connecting (lastServerSeq === 0)
          // - Client has previously synced ops (from SuperSync)
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0, // Empty server
            }),
          );
          // Client has synced ops from previous provider
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(true));

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.needsFullStateUpload).toBeTrue();
          expect(OpLog.normal).toHaveBeenCalledWith(
            jasmine.stringContaining(
              'Server migration detected - empty server with synced ops',
            ),
          );
        });

        it('should NOT set needsFullStateUpload when empty server AND first connect AND NO synced ops', async () => {
          // Scenario: Fresh client connecting for the first time
          // - Server is empty
          // - First time connecting
          // - No previous sync history (fresh client)
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0,
            }),
          );
          // Client has NO synced ops (fresh client)
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(false));

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.needsFullStateUpload).toBeFalsy();
        });

        // A server that is down can look empty too (#12876).
        describe('when only the cursor shows that this device has synced', () => {
          let assertStorageAnswers: jasmine.Spy;

          beforeEach(() => {
            mockApiProvider.getLastServerSeq.and.resolveTo(5);
            mockApiProvider.downloadOps.and.resolveTo({
              ops: [],
              hasMore: false,
              latestSeq: 0,
            });
            mockOpLogStore.hasSyncedOps.and.resolveTo(false);
            assertStorageAnswers = jasmine
              .createSpy('assertStorageAnswers')
              .and.resolveTo();
            mockApiProvider.assertStorageAnswers = assertStorageAnswers;
          });

          it('starts over after the storage confirmed that it is empty', async () => {
            const result = await service.downloadRemoteOps(mockApiProvider);

            expect(assertStorageAnswers).toHaveBeenCalledTimes(1);
            expect(result.success).toBeTrue();
            expect(result.latestServerSeq).toBe(0);
            expect(result.needsFullStateUpload).toBeFalsy();
          });

          it('fails while the storage does not answer', async () => {
            assertStorageAnswers.and.rejectWith(new Error('The server is down.'));

            await expectAsync(
              service.downloadRemoteOps(mockApiProvider),
            ).toBeRejectedWithError('The server is down.');
          });

          it('fails if the remote is back by then, so the next sync reads it', async () => {
            assertStorageAnswers.and.callFake(async () => {
              mockApiProvider.downloadOps.and.resolveTo({
                ops: [],
                hasMore: false,
                latestSeq: 5,
              });
            });

            await expectAsync(
              service.downloadRemoteOps(mockApiProvider),
            ).toBeRejectedWithError(NetworkUnavailableSPError);
          });

          it('does not ask if it has no place to lose', async () => {
            mockApiProvider.getLastServerSeq.and.resolveTo(0);

            await service.downloadRemoteOps(mockApiProvider);

            expect(assertStorageAnswers).not.toHaveBeenCalled();
          });
        });

        it('should NOT set needsFullStateUpload when server has data', async () => {
          // Scenario: Joining existing sync group
          // - Server has ops
          // - Client may or may not have synced ops - irrelevant
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(0));
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [
                {
                  serverSeq: 1,
                  receivedAt: Date.now(),
                  op: {
                    id: 'op-1',
                    clientId: 'c1',
                    actionType: '[Task] Add' as ActionType,
                    opType: OpType.Create,
                    entityType: 'TASK',
                    payload: {},
                    vectorClock: {},
                    timestamp: Date.now(),
                    schemaVersion: 1,
                  },
                },
              ],
              hasMore: false,
              latestSeq: 1,
            }),
          );
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(true));

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.needsFullStateUpload).toBeFalsy();
        });

        it('should NOT set needsFullStateUpload when already synced with this server (server has data)', async () => {
          // Scenario: Regular sync with already-connected server
          // - lastServerSeq > 0 means we've synced before
          // - Server has data (latestSeq > 0)
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(50)); // Already synced
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 50, // Server has data
            }),
          );
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(true));

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.needsFullStateUpload).toBeFalsy();
        });

        it('should set needsFullStateUpload when server was reset (previously synced, now empty)', async () => {
          // Scenario: User previously synced with Dropbox, then cleared the Dropbox folder
          // - lastServerSeq > 0 (had previous sync)
          // - Server is now empty (user deleted sync-data.json)
          // - Client has synced ops
          // This is a server reset scenario - need full state upload
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100)); // Had previous sync
          mockApiProvider.downloadOps.and.returnValue(
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0, // Server is empty now
            }),
          );
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(true));

          const result = await service.downloadRemoteOps(mockApiProvider);

          expect(result.needsFullStateUpload).toBeTrue();
          expect(OpLog.normal).toHaveBeenCalledWith(
            jasmine.stringContaining(
              'Server migration detected - empty server with synced ops',
            ),
          );
        });

        it('should NOT set needsFullStateUpload if gapDetected migration already triggered', async () => {
          // Scenario: API-based provider with gap detection
          // The gapDetected path should take precedence
          mockApiProvider.getLastServerSeq.and.returnValue(Promise.resolve(100));
          mockApiProvider.downloadOps.and.returnValues(
            // Gap detected on empty server - triggers migration via hasResetForGap path
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0,
              gapDetected: true,
            }),
            // After reset, still empty
            Promise.resolve({
              ops: [],
              hasMore: false,
              latestSeq: 0,
            }),
          );
          mockOpLogStore.hasSyncedOps.and.returnValue(Promise.resolve(true));

          const result = await service.downloadRemoteOps(mockApiProvider);

          // Should have been triggered by the gapDetected path, not the alternative path
          expect(result.needsFullStateUpload).toBeTrue();
          // The warning should mention the gap-based detection
          expect(OpLog.normal).toHaveBeenCalledWith(
            jasmine.stringContaining('gap on empty server'),
          );
        });
      });
    });
  });
});
