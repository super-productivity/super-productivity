import { signal } from '@angular/core';
import { T } from '../../t.const';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { SyncCycleGuardService } from '../../op-log/sync/sync-cycle-guard.service';
import { SYNC_WAIT_TIMEOUT_MS } from './sync.const';
import { BehaviorSubject, firstValueFrom, map, of } from 'rxjs';
import { SyncWrapperService } from './sync-wrapper.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { OperationLogSyncService } from '../../op-log/sync/operation-log-sync.service';
import { SyncSessionValidationService } from '../../op-log/sync/sync-session-validation.service';
import { WrappedProviderService } from '../../op-log/sync-providers/wrapped-provider.service';
import { OperationLogStoreService } from '../../op-log/persistence/operation-log-store.service';
import { LegacyPfDbService } from '../../core/persistence/legacy-pf-db.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { TranslateService } from '@ngx-translate/core';
import { MatDialog } from '@angular/material/dialog';
import { SnackService } from '../../core/snack/snack.service';
import type { SnackParams } from '../../core/snack/snack.model';
import { DataInitService } from '../../core/data-init/data-init.service';
import { UserInputWaitStateService } from './user-input-wait-state.service';
import { SuperSyncStatusService } from '../../op-log/sync/super-sync-status.service';
import { SuperSyncWebSocketService } from '../../op-log/sync/super-sync-websocket.service';
import { WsTriggeredDownloadService } from '../../op-log/sync/ws-triggered-download.service';
import { TrackingPresenceService } from '../../features/tracking-presence/tracking-presence.service';
import { RemoteTrackingAndroidNotifierService } from '../../features/tracking-presence/remote-tracking-android-notifier.service';
import {
  AuthFailSPError,
  DecryptNoPasswordError,
  MissingCredentialsSPError,
  NetworkUnavailableSPError,
  OperationIntegrityError,
  PotentialCorsError,
  ConflictData,
  SyncProviderId,
  SyncStatus,
} from '../../op-log/sync-exports';
import {
  LocalDataConflictError,
  LockAcquisitionTimeoutError,
  MissingRefreshTokenAPIError,
  InvalidFilePrefixError,
  WebPageResponseSPError,
  JsonParseError,
  SyncDataCorruptedError,
  ClientUpdateRequiredSPError,
  UploadRevToMatchMismatchAPIError,
  WebDavNativeRequestError,
  EncryptNoPasswordError,
  ForceUploadFailedError,
  ForceUploadPendingOpsError,
  HttpNotOkAPIError,
  IncompleteRemoteOperationsError,
  FileSyncTargetChangedError,
  ManualConflictResolutionRequiredError,
  UnsupportedMultiEntityConflictError,
  PlaintextWhenEncryptionExpectedError,
} from '../../op-log/core/errors/sync-errors';
import { DialogEnterEncryptionPasswordComponent } from './dialog-enter-encryption-password/dialog-enter-encryption-password.component';
import { DialogSyncConflictComponent } from './dialog-sync-conflict/dialog-sync-conflict.component';
import { MAX_LWW_REUPLOAD_RETRIES } from '../../op-log/core/operation-log.const';
import { ActionType, OpType } from '../../op-log/core/operation.types';
import { TestClient } from '../../op-log/testing/integration/helpers/test-client.helper';
import type { SyncProviderBase } from '../../op-log/sync-providers/provider.interface';
import type { MatDialogRef } from '@angular/material/dialog';
import { DialogGetAndEnterAuthCodeComponent } from './dialog-get-and-enter-auth-code/dialog-get-and-enter-auth-code.component';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';

describe('SyncWrapperService', () => {
  let service: SyncWrapperService;
  let mockProviderManager: jasmine.SpyObj<SyncProviderManager>;
  let mockSyncService: jasmine.SpyObj<OperationLogSyncService>;
  let mockWrappedProvider: jasmine.SpyObj<WrappedProviderService>;
  let mockOpLogStore: jasmine.SpyObj<OperationLogStoreService>;
  let mockLegacyPfDb: jasmine.SpyObj<LegacyPfDbService>;
  let mockGlobalConfigService: jasmine.SpyObj<GlobalConfigService>;
  let mockSnackService: jasmine.SpyObj<SnackService>;
  let mockMatDialog: jasmine.SpyObj<MatDialog>;
  let mockTranslateService: jasmine.SpyObj<TranslateService>;
  let mockDataInitService: jasmine.SpyObj<DataInitService>;
  let mockUserInputWaitState: jasmine.SpyObj<UserInputWaitStateService>;
  let mockSuperSyncStatusService: jasmine.SpyObj<SuperSyncStatusService>;
  let mockSuperSyncWsService: jasmine.SpyObj<SuperSyncWebSocketService> & {
    isConnected: ReturnType<typeof signal<boolean>>;
  };
  let mockWsDownloadService: jasmine.SpyObj<WsTriggeredDownloadService>;

  let configSubject: BehaviorSubject<any>;
  let mockSyncCapableProvider: any;

  const createMockSyncConfig = (
    provider: SyncProviderId | null,
    overrides: Record<string, unknown> = {},
  ): { sync: any } => ({
    sync: {
      isEnabled: true,
      syncProvider: provider,
      syncInterval: 60000,
      isManualSyncOnly: false,
      ...overrides,
    },
  });

  beforeEach(() => {
    configSubject = new BehaviorSubject(createMockSyncConfig(SyncProviderId.SuperSync));

    mockSyncCapableProvider = {
      uploadOperations: jasmine.createSpy('uploadOperations'),
      downloadOperations: jasmine.createSpy('downloadOperations'),
    };

    mockProviderManager = jasmine.createSpyObj(
      'SyncProviderManager',
      [
        'getActiveProvider',
        'setSyncStatus',
        'setProviderConfig',
        'getProviderById',
        'clearAuthCredentials',
        'invalidateCredentialCache',
        'isSyncTargetSwitch',
        'setLastSyncedProviderId',
        'bumpSyncEpoch',
        'assertSyncEpochUnchanged',
      ],
      {
        syncStatus$: of('SYNCED'),
        isProviderReady$: of(true),
        // Like the real manager (`cfg.isEnabled ? provider : null`): no active
        // provider while sync is disabled, including a config without the flag.
        activeProviderId$: configSubject.pipe(
          map((cfg) => (cfg.sync.isEnabled ? cfg.sync.syncProvider : null)),
        ),
        isSyncInProgress: false,
        syncEpoch: 0,
      },
    );
    mockProviderManager.clearAuthCredentials.and.returnValue(Promise.resolve());
    mockProviderManager.invalidateCredentialCache.and.returnValue(Promise.resolve());
    mockProviderManager.getProviderById.and.returnValue(Promise.resolve(undefined));
    mockProviderManager.isSyncTargetSwitch.and.resolveTo(false);
    mockProviderManager.getActiveProvider.and.returnValue({
      id: SyncProviderId.SuperSync,
    } as any);

    mockSyncService = jasmine.createSpyObj('OperationLogSyncService', [
      'downloadRemoteOps',
      'uploadPendingOps',
      'hasSyncedOps',
    ]);
    // Steady-state default: this client has synced before. Tests that exercise the
    // never-synced path override this.
    mockSyncService.hasSyncedOps.and.resolveTo(true);
    mockSyncService.downloadRemoteOps.and.returnValue(
      Promise.resolve({
        kind: 'no_new_ops' as const,
      }),
    );
    mockSyncService.uploadPendingOps.and.returnValue(
      Promise.resolve({
        kind: 'completed' as const,
        uploadedCount: 0,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
      }),
    );

    mockWrappedProvider = jasmine.createSpyObj('WrappedProviderService', [
      'getOperationSyncCapable',
    ]);
    mockWrappedProvider.getOperationSyncCapable.and.returnValue(
      Promise.resolve(mockSyncCapableProvider),
    );

    mockOpLogStore = jasmine.createSpyObj('OperationLogStoreService', [
      'getVectorClockEntry',
      'setVectorClock',
      'getUnsynced',
    ]);
    mockOpLogStore.getVectorClockEntry.and.returnValue(Promise.resolve(null));
    mockOpLogStore.getUnsynced.and.resolveTo([]);

    mockLegacyPfDb = jasmine.createSpyObj('LegacyPfDbService', [
      'loadMetaModel',
      'saveMetaModel',
    ]);
    mockLegacyPfDb.loadMetaModel.and.returnValue(Promise.resolve({}));
    mockLegacyPfDb.saveMetaModel.and.returnValue(Promise.resolve());

    mockGlobalConfigService = jasmine.createSpyObj('GlobalConfigService', [], {
      cfg$: configSubject.asObservable(),
    });

    mockSnackService = jasmine.createSpyObj('SnackService', [
      'open',
      'hasPendingPersistentAction',
    ]);
    mockSnackService.hasPendingPersistentAction.and.returnValue(false);
    mockMatDialog = jasmine.createSpyObj('MatDialog', ['open'], {
      openDialogs: [],
    });
    mockTranslateService = jasmine.createSpyObj('TranslateService', ['instant']);
    mockTranslateService.instant.and.callFake((key: string) => key);

    mockDataInitService = jasmine.createSpyObj('DataInitService', ['reInit']);

    mockUserInputWaitState = jasmine.createSpyObj(
      'UserInputWaitStateService',
      ['startWaiting'],
      {
        isWaitingForUserInput$: of(false),
      },
    );
    // startWaiting returns a stopWaiting function
    mockUserInputWaitState.startWaiting.and.returnValue(() => {});

    mockSuperSyncStatusService = jasmine.createSpyObj(
      'SuperSyncStatusService',
      ['clearScope'],
      {
        isConfirmedInSync: signal(false),
        hasNoPendingOps: signal(false),
      },
    );

    mockSuperSyncWsService = Object.assign(
      jasmine.createSpyObj('SuperSyncWebSocketService', ['connect', 'disconnect']),
      {
        isConnected: signal(false),
      },
    );
    mockSuperSyncWsService.connect.and.returnValue(Promise.resolve());

    mockWsDownloadService = jasmine.createSpyObj('WsTriggeredDownloadService', [
      'start',
      'stop',
    ]);

    TestBed.configureTestingModule({
      providers: [
        SyncWrapperService,
        { provide: SyncProviderManager, useValue: mockProviderManager },
        { provide: OperationLogSyncService, useValue: mockSyncService },
        { provide: WrappedProviderService, useValue: mockWrappedProvider },
        { provide: OperationLogStoreService, useValue: mockOpLogStore },
        { provide: LegacyPfDbService, useValue: mockLegacyPfDb },
        { provide: GlobalConfigService, useValue: mockGlobalConfigService },
        { provide: TranslateService, useValue: mockTranslateService },
        { provide: MatDialog, useValue: mockMatDialog },
        { provide: SnackService, useValue: mockSnackService },
        { provide: DataInitService, useValue: mockDataInitService },
        { provide: UserInputWaitStateService, useValue: mockUserInputWaitState },
        { provide: SuperSyncStatusService, useValue: mockSuperSyncStatusService },
        { provide: SuperSyncWebSocketService, useValue: mockSuperSyncWsService },
        { provide: WsTriggeredDownloadService, useValue: mockWsDownloadService },
        {
          provide: TrackingPresenceService,
          // stop() returns a flush handle the wrapper waits on before
          // closing the socket — see disconnectWebSocket().
          useValue: jasmine.createSpyObj('TrackingPresenceService', {
            start: undefined,
            stop: Promise.resolve(),
          }),
        },
        {
          provide: RemoteTrackingAndroidNotifierService,
          useValue: jasmine.createSpyObj('RemoteTrackingAndroidNotifierService', [
            'start',
            'stop',
          ]),
        },
      ],
    });

    service = TestBed.inject(SyncWrapperService);
  });

  describe('sync() method', () => {
    it('should return HANDLED_ERROR when sync already in progress', async () => {
      // Start first sync but don't await it
      const firstSync = service.sync();

      // Try to start another sync while first is in progress
      const secondResult = await service.sync();

      expect(secondResult).toBe('HANDLED_ERROR');

      // Clean up first sync
      await firstSync;
    });

    it('should set isSyncInProgress true during sync, false after', async () => {
      expect(service.isSyncInProgressSync()).toBe(false);

      const syncPromise = service.sync();

      // Should be true during sync
      expect(service.isSyncInProgressSync()).toBe(true);

      await syncPromise;

      // Should be false after sync
      expect(service.isSyncInProgressSync()).toBe(false);
    });

    it('should reset isSyncInProgress even on error', async () => {
      mockWrappedProvider.getOperationSyncCapable.and.returnValue(
        Promise.reject(new Error('Test error')),
      );

      expect(service.isSyncInProgressSync()).toBe(false);

      await service.sync();

      // Should be false after error
      expect(service.isSyncInProgressSync()).toBe(false);
    });

    it('should return InSync on successful sync', async () => {
      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
    });

    // discussion #7196: sync button must distinguish "data changed" from
    // "already up to date" instead of always showing "Already in sync".
    it('should return InSync when nothing changed (no download, nothing uploaded)', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({ kind: 'no_new_ops' as const }),
      );
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
    });

    it('should return UpdateRemote when local ops were uploaded', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({ kind: 'no_new_ops' as const }),
      );
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 3,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      expect(result).toBe(SyncStatus.UpdateRemote);
    });

    // #8731: an encryption-mandatory provider with no key skips upload (GHSA-9v8x
    // guard) while pending ops remain unsynced. This must NOT be reported as IN_SYNC.
    it('should report UNKNOWN_OR_CHANGED (not InSync) when upload was skipped for a missing mandatory key', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({ kind: 'no_new_ops' as const }),
      );
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
          encryptionRequiredKeyMissing: true,
        }),
      );

      const result = await service.sync();

      expect(result).toBe(SyncStatus.UpdateRemote);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    // A SuperSync provider as the encryption-setup re-check sees it: op-sync
    // capable, with or without a configured key.
    const makeSuperSyncProvider = (
      encryptKey: string | undefined,
    ): SyncProviderBase<SyncProviderId.SuperSync> =>
      ({
        id: SyncProviderId.SuperSync,
        supportsOperationSync: true,
        providerMode: 'superSyncOps',
        getEncryptKey: () => Promise.resolve(encryptKey),
      }) as unknown as SyncProviderBase<SyncProviderId.SuperSync>;

    const armEncryptionRequiredSnack = async (): Promise<SnackParams> => {
      mockProviderManager.getActiveProvider.and.returnValue(
        makeSuperSyncProvider(undefined),
      );
      mockSyncService.downloadRemoteOps.and.resolveTo({ kind: 'no_new_ops' as const });
      mockSyncService.uploadPendingOps.and.resolveTo({
        kind: 'completed' as const,
        uploadedCount: 0,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
        encryptionRequiredKeyMissing: true,
      });
      const result = await service.sync(true);
      expect(result).toBe(SyncStatus.UpdateRemote);
      return mockSnackService.open.calls.mostRecent().args[0] as SnackParams;
    };

    it('should offer encryption setup when a user-triggered sync is paused for a missing mandatory key', async () => {
      const openedSnack = await armEncryptionRequiredSnack();

      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.ENCRYPTION_REQUIRED_FOR_SUPERSYNC,
          actionStr: T.F.SYNC.FORM.SUPER_SYNC.SETUP_ENCRYPTION_BTN,
          actionFn: jasmine.any(Function),
          config: { duration: 0 },
        }),
      );

      // Clicking the action runs the guarded flow: a fresh preflight sync,
      // then a still-needed re-check, and only then the destructive dialog.
      await (openedSnack.actionFn as (() => Promise<void>) | undefined)?.();

      expect(mockSyncService.downloadRemoteOps).toHaveBeenCalledTimes(2);
      // The preflight suppresses the encryption-required snack — no duplicate.
      expect(mockSnackService.open).toHaveBeenCalledTimes(1);
      expect(mockMatDialog.open).toHaveBeenCalledWith(jasmine.any(Function), {
        data: { providerType: 'supersync', initialSetup: false },
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
      });
    });

    it('should NOT open the destructive setup dialog from a stale snack click when the remote got encrypted meanwhile', async () => {
      const openedSnack = await armEncryptionRequiredSnack();

      // Another device enabled encryption between snack and click: the
      // click-time preflight download now hits undecryptable content.
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new DecryptNoPasswordError({ reason: 'peer enabled encryption' }),
      );
      mockMatDialog.open.and.returnValue({
        afterClosed: () => of(undefined),
      } as unknown as MatDialogRef<unknown>);

      await (openedSnack.actionFn as (() => Promise<void>) | undefined)?.();

      // The delete-and-reupload dialog must never open on stale state — the
      // enter-password flow owns recovery for a peer-encrypted remote.
      expect(mockMatDialog.open).not.toHaveBeenCalledWith(jasmine.any(Function), {
        data: { providerType: 'supersync', initialSetup: false },
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
      });
      expect(mockMatDialog.open).toHaveBeenCalledWith(
        DialogEnterEncryptionPasswordComponent,
        jasmine.anything(),
      );
    });

    it('should report already-encrypted instead of opening the dialog when a key exists by click time', async () => {
      const openedSnack = await armEncryptionRequiredSnack();

      // By click time this device has a key (e.g. entered via the password flow).
      mockProviderManager.getActiveProvider.and.returnValue(
        makeSuperSyncProvider('some-derived-key'),
      );

      await (openedSnack.actionFn as (() => Promise<void>) | undefined)?.();

      expect(mockMatDialog.open).not.toHaveBeenCalled();
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.APP.B_SUPER_SYNC_ENCRYPTION.ALREADY_ENCRYPTED,
        }),
      );
    });

    it('should leave the missing-key prompt to the already-armed fresh-setup modal', async () => {
      mockSyncService.uploadPendingOps.and.resolveTo({
        kind: 'completed' as const,
        uploadedCount: 0,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
        encryptionRequiredKeyMissing: true,
      });
      const promptSpy = spyOn(
        service as unknown as {
          _promptSuperSyncEncryptionIfNeeded: () => Promise<void>;
        },
        '_promptSuperSyncEncryptionIfNeeded',
      ).and.resolveTo();
      service.markPromptEncryptionAfterSetupSync();

      const result = await service.sync(true);

      expect(result).toBe(SyncStatus.UpdateRemote);
      expect(mockSnackService.open).not.toHaveBeenCalled();
      expect(promptSpy).toHaveBeenCalled();
    });

    it('should report ERROR when pending ops depend on a rejected full-state upload', async () => {
      mockSyncService.downloadRemoteOps.and.resolveTo({ kind: 'no_new_ops' as const });
      mockSyncService.uploadPendingOps.and.resolveTo({
        kind: 'completed' as const,
        uploadedCount: 0,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
        blockedByRejectedFullState: true,
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should return UpdateRemote when remote ops were downloaded', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'ops_processed' as const,
          newOpsCount: 5,
          localWinOpsCreated: 0,
        }),
      );
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      expect(result).toBe(SyncStatus.UpdateRemote);
    });
  });

  describe('syncInterval$', () => {
    it('should use 1 minute for SuperSync when websocket is disconnected', async () => {
      expect(await firstValueFrom(service.syncInterval$)).toBe(60000);
    });

    it('should use 5 minutes for SuperSync when websocket is connected', async () => {
      mockSuperSyncWsService.isConnected.set(true);
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      expect(await firstValueFrom(service.syncInterval$)).toBe(300000);
    });

    it('should return 0 for manual sync only', async () => {
      configSubject.next(
        createMockSyncConfig(SyncProviderId.WebDAV, { isManualSyncOnly: true }),
      );

      expect(await firstValueFrom(service.syncInterval$)).toBe(0);
      expect((await firstValueFrom(service.syncCfg$)).isManualSyncOnly).toBe(true);
    });

    it('should ignore a manual sync only value left over from a file provider for SuperSync (#12693)', async () => {
      configSubject.next(
        createMockSyncConfig(SyncProviderId.SuperSync, { isManualSyncOnly: true }),
      );

      expect(await firstValueFrom(service.syncInterval$)).toBe(60000);
      // Read by the sync on quit and the push when the app goes to the background.
      expect((await firstValueFrom(service.syncCfg$)).isManualSyncOnly).toBe(false);
    });

    it('should use configured interval for non-SuperSync providers', async () => {
      configSubject.next(
        createMockSyncConfig(SyncProviderId.WebDAV, { syncInterval: 120000 }),
      );

      expect(await firstValueFrom(service.syncInterval$)).toBe(120000);
    });
  });

  describe('configuredAuthForSyncProviderIfNecessary()', () => {
    [
      { force: false, syncs: 0, title: 'leaves the sync to the caller on first setup' },
      { force: true, syncs: 1, title: 'syncs by itself after a forced re-auth' },
    ].forEach(({ force, syncs, title }) => {
      it(
        title,
        fakeAsync(() => {
          mockProviderManager.getProviderById.and.resolveTo({
            id: SyncProviderId.Dropbox,
            isReady: async () => false,
            privateCfg: { load: async () => null },
            getAuthHelper: async () => ({
              authUrl: 'https://www.dropbox.com/oauth2/authorize',
              codeVerifier: 'code-verifier',
              verifyCodeChallenge: async () => ({ accessToken: 'a', refreshToken: 'r' }),
            }),
          } as unknown as SyncProviderBase<SyncProviderId.Dropbox>);
          mockMatDialog.open.and.returnValue({
            afterClosed: () => of('auth-code'),
          } as unknown as MatDialogRef<DialogGetAndEnterAuthCodeComponent>);
          const syncSpy = spyOn(service, 'sync').and.resolveTo('HANDLED_ERROR');
          let result: { wasConfigured: boolean } | undefined;

          service
            .configuredAuthForSyncProviderIfNecessary(SyncProviderId.Dropbox, force)
            .then((r) => (result = r));
          tick(2000);

          expect(result).toEqual({ wasConfigured: true });
          expect(syncSpy).toHaveBeenCalledTimes(syncs);
        }),
      );
    });

    it('shows a temporary service error with the Dropbox request ID for HTTP 504', async () => {
      const headers = new Headers();
      headers.set('X-Dropbox-Request-Id', '<b>dbx-request-123</b>&"');
      const response = new Response('gateway timeout', {
        status: 504,
        statusText: 'Gateway Timeout',
        headers,
      });
      const provider = {
        id: SyncProviderId.Dropbox,
        isReady: jasmine.createSpy('isReady').and.resolveTo(false),
        getAuthHelper: jasmine.createSpy('getAuthHelper').and.resolveTo({
          authUrl: 'https://www.dropbox.com/oauth2/authorize',
          codeVerifier: 'code-verifier',
          verifyCodeChallenge: jasmine
            .createSpy('verifyCodeChallenge')
            .and.rejectWith(new HttpNotOkAPIError(response, 'gateway timeout')),
        }),
      } as unknown as SyncProviderBase<SyncProviderId.Dropbox>;
      mockProviderManager.getProviderById.and.resolveTo(provider);
      mockMatDialog.open.and.returnValue({
        afterClosed: () => of('auth-code'),
      } as unknown as MatDialogRef<DialogGetAndEnterAuthCodeComponent>);

      const result = await service.configuredAuthForSyncProviderIfNecessary(
        SyncProviderId.Dropbox,
      );

      expect(result).toEqual({ wasConfigured: false });
      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: T.F.SYNC.S.AUTH_SERVICE_UNAVAILABLE_WITH_REFERENCE,
        translateParams: {
          status: '504',
          reference: '&lt;b&gt;dbx-request-123&lt;/b&gt;&amp;&quot;',
        },
        type: 'ERROR',
        config: { duration: 0 },
      });
    });

    it('shows a temporary service error without a reference when none is returned', async () => {
      const response = new Response('internal server error', {
        status: 500,
        statusText: 'Internal Server Error',
      });
      const provider = {
        id: SyncProviderId.Dropbox,
        isReady: jasmine.createSpy('isReady').and.resolveTo(false),
        getAuthHelper: jasmine.createSpy('getAuthHelper').and.resolveTo({
          authUrl: 'https://www.dropbox.com/oauth2/authorize',
          codeVerifier: 'code-verifier',
          verifyCodeChallenge: jasmine
            .createSpy('verifyCodeChallenge')
            .and.rejectWith(new HttpNotOkAPIError(response, 'internal server error')),
        }),
      } as unknown as SyncProviderBase<SyncProviderId.Dropbox>;
      mockProviderManager.getProviderById.and.resolveTo(provider);
      mockMatDialog.open.and.returnValue({
        afterClosed: () => of('auth-code'),
      } as unknown as MatDialogRef<DialogGetAndEnterAuthCodeComponent>);

      await service.configuredAuthForSyncProviderIfNecessary(SyncProviderId.Dropbox);

      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: T.F.SYNC.S.AUTH_SERVICE_UNAVAILABLE,
        translateParams: { status: '500' },
        type: 'ERROR',
        config: { duration: 0 },
      });
    });
  });

  describe('websocket integration', () => {
    it('should disconnect websocket when provider changes away from SuperSync', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.WebDAV));
      await Promise.resolve();

      expect(mockWsDownloadService.stop).toHaveBeenCalled();
      expect(mockSuperSyncWsService.disconnect).toHaveBeenCalled();
    });

    it('should disconnect websocket when sync is disabled with SuperSync still selected', async () => {
      configSubject.next(
        createMockSyncConfig(SyncProviderId.SuperSync, { isEnabled: true }),
      );
      await Promise.resolve();
      mockWsDownloadService.stop.calls.reset();
      mockSuperSyncWsService.disconnect.calls.reset();

      configSubject.next(
        createMockSyncConfig(SyncProviderId.SuperSync, { isEnabled: false }),
      );
      await Promise.resolve();
      await Promise.resolve();

      expect(mockWsDownloadService.stop).toHaveBeenCalled();
      expect(mockSuperSyncWsService.disconnect).toHaveBeenCalled();
    });

    it('should close the websocket only after the presence stop frame flushed', async () => {
      const presence = TestBed.inject(
        TrackingPresenceService,
      ) as jasmine.SpyObj<TrackingPresenceService>;
      mockSuperSyncWsService.disconnect.calls.reset();
      let releaseFlush = (): void => undefined;
      presence.stop.and.returnValue(
        new Promise<void>((resolve) => {
          releaseFlush = resolve;
        }),
      );

      service.disconnectWebSocket();
      await Promise.resolve();

      // the final `stopped` frame needs the socket alive to reach the wire
      expect(presence.stop).toHaveBeenCalled();
      expect(mockSuperSyncWsService.disconnect).not.toHaveBeenCalled();

      releaseFlush();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockSuperSyncWsService.disconnect).toHaveBeenCalled();
    });

    it('should connect websocket after successful SuperSync sync', async () => {
      const mockProvider = {
        getWebSocketParams: jasmine.createSpy().and.returnValue(
          Promise.resolve({
            baseUrl: 'https://sync.example.com',
            accessToken: 'token-123',
          }),
        ),
      };
      mockProviderManager.getProviderById.and.returnValue(
        Promise.resolve(mockProvider as any),
      );

      await service.sync();
      // Flush microtasks: connectWebSocket() is fire-and-forget (not awaited in _sync).
      // Two flushes needed: one for getProviderById, one for getWebSocketParams + connect.
      await Promise.resolve();
      await Promise.resolve();

      expect(mockProviderManager.getProviderById).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
      expect(mockProvider.getWebSocketParams).toHaveBeenCalled();
      expect(mockSuperSyncWsService.connect).toHaveBeenCalledWith(
        'https://sync.example.com',
        'token-123',
        mockProvider as any,
      );
      expect(mockWsDownloadService.start).toHaveBeenCalled();
    });

    it('should no-op connectWebSocket when provider is not SuperSync', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.WebDAV));
      await service.connectWebSocket();
      await Promise.resolve();

      expect(mockProviderManager.getProviderById).not.toHaveBeenCalled();
    });

    it('should no-op connectWebSocket when sync is disabled with SuperSync still selected', async () => {
      const mockProvider = {
        getWebSocketParams: jasmine.createSpy().and.returnValue(
          Promise.resolve({
            baseUrl: 'https://sync.example.com',
            accessToken: 'token-123',
          }),
        ),
      };
      mockProviderManager.getProviderById.and.returnValue(
        Promise.resolve(mockProvider as unknown as SyncProviderBase<SyncProviderId>),
      );
      configSubject.next(
        createMockSyncConfig(SyncProviderId.SuperSync, { isEnabled: false }),
      );

      await service.connectWebSocket();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockProvider.getWebSocketParams).not.toHaveBeenCalled();
      expect(mockSuperSyncWsService.connect).not.toHaveBeenCalled();
      expect(mockWsDownloadService.start).not.toHaveBeenCalled();
    });

    it('should no-op connectWebSocket when getWebSocketParams returns null', async () => {
      const mockProvider = {
        getWebSocketParams: jasmine.createSpy().and.returnValue(Promise.resolve(null)),
      };
      mockProviderManager.getProviderById.and.returnValue(
        Promise.resolve(mockProvider as any),
      );

      await service.connectWebSocket();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockProvider.getWebSocketParams).toHaveBeenCalled();
      expect(mockSuperSyncWsService.connect).not.toHaveBeenCalled();
    });

    it('should skip WS connection after sync if already connected', async () => {
      mockSuperSyncWsService.isConnected.set(true);

      await service.sync();
      await Promise.resolve();
      await Promise.resolve();

      expect(mockSuperSyncWsService.connect).not.toHaveBeenCalled();
    });

    // The gate must run on EVERY sync cycle, not only inside connectWebSocket():
    // the socket stays connected for days, so gating there would make toggling
    // the setting silently do nothing until a reconnect (a failed opt-out).
    it('should start tracking presence on sync when opted in, even with WS already connected', async () => {
      mockSuperSyncWsService.isConnected.set(true);
      // The opt-in is a per-device flag in the provider's private config
      // (never the synced global config), so the gate reads it from there.
      mockProviderManager.getProviderById.and.resolveTo({
        privateCfg: {
          load: jasmine.createSpy('load').and.resolveTo({
            isTrackingPresenceEnabled: true,
          }),
        },
      } as any);
      const presence = TestBed.inject(
        TrackingPresenceService,
      ) as jasmine.SpyObj<TrackingPresenceService>;

      await service.sync();
      // Gate is fire-and-forget with two async hops (getProviderById +
      // privateCfg.load); drain enough microtasks for start()/stop() to run.
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }

      expect(presence.start).toHaveBeenCalled();
      expect(presence.stop).not.toHaveBeenCalled();
    });

    it('should stop tracking presence on sync when not opted in, even with WS already connected', async () => {
      mockSuperSyncWsService.isConnected.set(true);
      mockProviderManager.getProviderById.and.resolveTo({
        privateCfg: {
          load: jasmine.createSpy('load').and.resolveTo({
            isTrackingPresenceEnabled: false,
          }),
        },
      } as any);
      const presence = TestBed.inject(
        TrackingPresenceService,
      ) as jasmine.SpyObj<TrackingPresenceService>;

      await service.sync();
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }

      expect(presence.stop).toHaveBeenCalled();
      expect(presence.start).not.toHaveBeenCalled();
    });
  });

  describe('_sync() - Provider handling', () => {
    it('should call _syncVectorClockToPfapi for WebDAV provider', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.WebDAV));
      mockOpLogStore.getVectorClockEntry.and.returnValue(
        Promise.resolve({
          clock: { clientA: 5 },
          lastUpdate: Date.now(),
        }),
      );

      await service.sync();

      // Should have loaded and saved meta model for vector clock sync
      expect(mockLegacyPfDb.loadMetaModel).toHaveBeenCalled();
      expect(mockLegacyPfDb.saveMetaModel).toHaveBeenCalled();
    });

    it('should call _syncVectorClockToPfapi for Dropbox provider', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.Dropbox));
      mockOpLogStore.getVectorClockEntry.and.returnValue(
        Promise.resolve({
          clock: { clientA: 5 },
          lastUpdate: Date.now(),
        }),
      );

      await service.sync();

      expect(mockLegacyPfDb.loadMetaModel).toHaveBeenCalled();
      expect(mockLegacyPfDb.saveMetaModel).toHaveBeenCalled();
    });

    it('should NOT call _syncVectorClockToPfapi for SuperSync provider', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      // Should NOT have tried to sync vector clock for SuperSync
      expect(mockLegacyPfDb.saveMetaModel).not.toHaveBeenCalled();
    });

    it('should return InSync when provider does not support operation sync', async () => {
      mockWrappedProvider.getOperationSyncCapable.and.returnValue(Promise.resolve(null));

      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
      expect(mockSyncService.downloadRemoteOps).not.toHaveBeenCalled();
      expect(mockSyncService.uploadPendingOps).not.toHaveBeenCalled();
    });
  });

  describe('_sync() - Provider switch detection', () => {
    it('should pass forceFromSeq0 when the sync target has changed', async () => {
      mockProviderManager.isSyncTargetSwitch.and.resolveTo(true);
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      expect(mockSyncService.downloadRemoteOps).toHaveBeenCalledWith(
        mockSyncCapableProvider,
        {
          forceFromSeq0: true,
          isNeverSynced: false,
          fenceEpoch: 0,
          keepDecryptedPrefix: true,
        },
      );
    });

    it('should NOT pass forceFromSeq0 when the sync target is the same', async () => {
      mockProviderManager.isSyncTargetSwitch.and.resolveTo(false);
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      expect(mockSyncService.downloadRemoteOps).toHaveBeenCalledWith(
        mockSyncCapableProvider,
        {
          forceFromSeq0: undefined,
          isNeverSynced: false,
          fenceEpoch: 0,
          keepDecryptedPrefix: true,
        },
      );
    });

    it('should update lastSyncedProviderId after successful download', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      expect(mockProviderManager.setLastSyncedProviderId).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should NOT update lastSyncedProviderId when download is cancelled', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'cancelled' as const,
        }),
      );

      await service.sync();

      expect(mockProviderManager.setLastSyncedProviderId).not.toHaveBeenCalled();
    });

    it('should stop with ERROR when download is blocked by an incompatible op', async () => {
      mockSyncService.downloadRemoteOps.and.resolveTo({
        kind: 'blocked_incompatible',
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setLastSyncedProviderId).not.toHaveBeenCalled();
      expect(mockSyncService.uploadPendingOps).not.toHaveBeenCalled();
    });

    it('should skip the upload phase when empty-server seeding created no SYNC_IMPORT (#9921)', async () => {
      mockSyncService.downloadRemoteOps.and.resolveTo({
        kind: 'server_migration_skipped',
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
      expect(mockProviderManager.setLastSyncedProviderId).not.toHaveBeenCalled();
      expect(mockSyncService.uploadPendingOps).not.toHaveBeenCalled();
    });
  });

  describe('_sync() - Sync flow', () => {
    it('should download before upload', async () => {
      const callOrder: string[] = [];
      mockSyncService.downloadRemoteOps.and.callFake(async () => {
        callOrder.push('download');
        return { kind: 'no_new_ops' as const };
      });
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        callOrder.push('upload');
        return {
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      await service.sync();

      expect(callOrder).toEqual(['download', 'upload']);
    });

    it('should re-upload when localWinOpsCreated > 0 from download', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'ops_processed' as const,
          newOpsCount: 5,
          localWinOpsCreated: 3, // LWW created 3 local-win ops
        }),
      );
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 3,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      await service.sync();

      // Upload should be called twice: initial + re-upload for LWW ops
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
    });

    it('should re-upload when localWinOpsCreated > 0 from upload', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );
      // First upload returns localWinOpsCreated > 0
      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 1) {
          return {
            kind: 'completed' as const,
            uploadedCount: 2,
            piggybackedOpsCount: 0,
            localWinOpsCreated: 2, // LWW created ops from piggybacked
            permanentRejectionCount: 0,
            hasMorePiggyback: false,
            rejectedOps: [],
          };
        }
        return {
          kind: 'completed' as const,
          uploadedCount: 2,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      await service.sync();

      // Upload should be called twice
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
    });

    it('should NOT re-upload when no localWinOpsCreated', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'ops_processed' as const,
          newOpsCount: 5,
          localWinOpsCreated: 0,
        }),
      );
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 3,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      await service.sync();

      // Upload should be called only once
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(1);
    });
  });

  describe('Status handling', () => {
    it('should set setSyncStatus IN_SYNC after successful sync', async () => {
      await service.sync();

      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });

    it('should NOT set IN_SYNC when error occurs', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('Network error')),
      );

      await service.sync();

      // setSyncStatus is called with 'SYNCING' at start, but should NOT be called with 'IN_SYNC' on error
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    // Issue #7330: post-sync state validation failure must not be reported
    // as IN_SYNC. After the latch refactor, validation failure is signalled
    // via SyncSessionValidationService — the wrapper reads it once before
    // claiming IN_SYNC. Tests below simulate validation failure by flipping
    // the latch from inside a mocked sync call (mirroring what
    // RemoteOpsProcessingService.validateAfterSync does in production).
    it('should set ERROR (not IN_SYNC) when validation latch is flipped during download', async () => {
      const latch = TestBed.inject(SyncSessionValidationService);
      mockSyncService.downloadRemoteOps.and.callFake(async () => {
        latch.setFailed();
        return {
          kind: 'ops_processed' as const,
          newOpsCount: 3,
          localWinOpsCreated: 0,
        };
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should set ERROR (not IN_SYNC) when validation latch is flipped during upload', async () => {
      const latch = TestBed.inject(SyncSessionValidationService);
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        latch.setFailed();
        return {
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 2,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    // Issue #7330 follow-up: a retry-pass piggybacked download can flip the
    // latch — the wrapper must still report ERROR.
    it('should set ERROR (not IN_SYNC) when validation latch is flipped during LWW re-upload', async () => {
      const latch = TestBed.inject(SyncSessionValidationService);
      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 1) {
          // Initial upload returns localWinOpsCreated to enter the retry loop.
          return {
            kind: 'completed' as const,
            uploadedCount: 1,
            piggybackedOpsCount: 0,
            localWinOpsCreated: 2,
            permanentRejectionCount: 0,
            hasMorePiggyback: false,
            rejectedOps: [],
          };
        }
        // Retry pass flips the latch (simulating validation failure during
        // a piggybacked download triggered by uploadPendingOps).
        latch.setFailed();
        return {
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 1,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    // #7521 follow-up: when re-upload retries exhaust AND the latch is
    // flipped, prefer ERROR over UNKNOWN_OR_CHANGED — validation failure is
    // a more serious signal than unuploaded ops.
    it('should set ERROR (not UNKNOWN_OR_CHANGED) when retries exhaust AND latch is flipped', async () => {
      const latch = TestBed.inject(SyncSessionValidationService);
      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 2) {
          // One retry flips the latch; subsequent retries don't, but the
          // latch persists for the rest of the session.
          latch.setFailed();
        }
        return {
          kind: 'completed' as const,
          uploadedCount: 1,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 1,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    // #7330 follow-up: when retries exhaust AND the initial download flipped
    // the latch (before the retry loop), the wrapper must still report ERROR.
    it('should set ERROR (not UNKNOWN_OR_CHANGED) when retries exhaust AND initial download flipped the latch', async () => {
      const latch = TestBed.inject(SyncSessionValidationService);
      mockSyncService.downloadRemoteOps.and.callFake(async () => {
        latch.setFailed();
        return {
          kind: 'ops_processed' as const,
          newOpsCount: 3,
          localWinOpsCreated: 0,
        };
      });
      mockSyncService.uploadPendingOps.and.callFake(async () => ({
        kind: 'completed' as const,
        uploadedCount: 1,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 1,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
      }));

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
    });

    // #7330: the USE_REMOTE conflict-resolution path returns
    // `kind: 'no_new_ops'` after applying remote state. If validation
    // failed during that apply, the latch is flipped — the wrapper must
    // surface this as ERROR rather than IN_SYNC.
    it('should set ERROR when downloadRemoteOps returns no_new_ops AND latch is flipped', async () => {
      const latch = TestBed.inject(SyncSessionValidationService);
      mockSyncService.downloadRemoteOps.and.callFake(async () => {
        latch.setFailed();
        return { kind: 'no_new_ops' as const };
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should set ERROR and return HANDLED_ERROR when upload has rejected ops with "Payload too complex"', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 1,
          hasMorePiggyback: false,
          rejectedOps: [{ opId: 'test-op', error: 'Payload too complex (max depth 50)' }],
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should set ERROR and return HANDLED_ERROR when upload has rejected ops with "Payload too large"', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 1,
          hasMorePiggyback: false,
          rejectedOps: [{ opId: 'test-op', error: 'Payload too large' }],
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should set ERROR and return HANDLED_ERROR when upload has PAYLOAD_TOO_LARGE errorCode', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 1,
          hasMorePiggyback: false,
          rejectedOps: [{ opId: 'test-op', errorCode: 'PAYLOAD_TOO_LARGE' }],
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockTranslateService.instant).toHaveBeenCalledWith(
        T.F.SYNC.S.ERROR_PAYLOAD_TOO_LARGE,
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should set ERROR for non-payload rejected ops', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 1,
          hasMorePiggyback: false,
          rejectedOps: [{ opId: 'test-op', error: 'Some other rejection' }],
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
    });

    it('should set IN_SYNC when some ops uploaded and none rejected', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 5,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      // 5 ops uploaded → data changed this sync (discussion #7196)
      expect(result).toBe(SyncStatus.UpdateRemote);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });

    it('should set ERROR when multiple ops rejected', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 3,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 2,
          hasMorePiggyback: false,
          rejectedOps: [
            { opId: 'op1', error: 'Conflict' },
            { opId: 'op2', error: 'Validation failed' },
          ],
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
    });

    it('should set IN_SYNC when uploadResult is blocked_fresh_client', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({ kind: 'blocked_fresh_client' as const }),
      );

      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });

    it('should stop with ERROR when upload piggyback is blocked by an incompatible op', async () => {
      mockSyncService.uploadPendingOps.and.resolveTo({
        kind: 'blocked_incompatible',
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
    });

    it('should set IN_SYNC when permanentRejectionCount is 0 even with empty rejectedOps array', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });
  });

  describe('Error handling', () => {
    it('should surface incomplete remote application as a sticky translated error', async () => {
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new IncompleteRemoteOperationsError(),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: T.F.SYNC.S.INCOMPLETE_REMOTE_OPERATIONS,
        type: 'ERROR',
        config: { duration: 0 },
      });
    });

    it('should preserve an existing persistent recovery action for incomplete remote work', async () => {
      mockSnackService.hasPendingPersistentAction.and.returnValue(true);
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new IncompleteRemoteOperationsError(new Error('archive failed')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    // On auto-sync the CORS hint stays silent: on the web a dropped connection
    // looks the same (#12000). show-setup-hint.spec.ts covers that case.
    it('should handle PotentialCorsError with snack message', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new PotentialCorsError('https://example.com')),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
        }),
      );
    });

    describe('untrusted WebDAV server certificate (#2855)', () => {
      const certError = (): WebDavNativeRequestError =>
        new WebDavNativeRequestError(
          'SSL certificate error: Trust anchor for certification path not found.',
          'SSL_CERT_ERROR',
        );

      it('sets ERROR status and shows the certificate hint on a manual sync', async () => {
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(certError()));

        const result = await service.sync(true);

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
        expect(mockSnackService.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            msg: T.F.SYNC.S.ERROR_UNTRUSTED_CERTIFICATE_ANDROID,
            type: 'ERROR',
          }),
        );
      });

      it('sets ERROR status without a snack on an automatic sync', async () => {
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(certError()));

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
        expect(mockSnackService.open).not.toHaveBeenCalled();
      });
    });

    it('should handle OperationIntegrityError with a calm ERROR snack, not the password dialog', async () => {
      // GHSA-8pxh-mgc7-gp3g: decryption succeeded but metadata was tampered (or a
      // plaintext op arrived while encryption is mandatory). Must fail closed with
      // a non-jargon message and NOT route to the enter-password recovery dialog.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new OperationIntegrityError('tampered. GHSA-8pxh-mgc7-gp3g')),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.INTEGRITY_TAMPER_DETECTED,
          type: 'ERROR',
        }),
      );
      // The raw GHSA/technical string must never reach the user.
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: jasmine.stringMatching(/GHSA-/) }),
      );
      const openedSnack = mockSnackService.open.calls.mostRecent().args[0];
      expect(typeof openedSnack).not.toBe('string');
      if (typeof openedSnack !== 'string') {
        expect(openedSnack.actionStr).toBeUndefined();
        expect(openedSnack.actionFn).toBeUndefined();
      }
    });

    it('offers recovery without a persistent snack that would block feedback after manual sync', async () => {
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new UnsupportedMultiEntityConflictError(
          'remote',
          ActionType.TASK_SHARED_UPDATE_MULTIPLE,
          2,
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: T.F.SYNC.S.UNSUPPORTED_MULTI_ENTITY_CONFLICT,
        type: 'ERROR',
        actionStr: T.F.SYNC.S.BTN_RESOLVE_CONFLICT,
        actionFn: jasmine.any(Function),
        translateParams: {
          details:
            'SYNC_MULTI_ENTITY_UNSUPPORTED side=remote ' +
            `actionType=${ActionType.TASK_SHARED_UPDATE_MULTIPLE} entityCount=2`,
        },
      });
      expect(mockMatDialog.open).not.toHaveBeenCalled();
      const snack = mockSnackService.open.calls.mostRecent().args[0] as SnackParams;
      const syncSpy = spyOn(service, 'sync').and.resolveTo('HANDLED_ERROR');
      await snack.actionFn!();
      expect(syncSpy).toHaveBeenCalledWith(true);
    });

    it('opens the conflict dialog and resumes background sync after a choice', async () => {
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new ManualConflictResolutionRequiredError(),
      );
      mockSyncService.forceUploadLocalState = jasmine
        .createSpy('forceUploadLocalState')
        .and.resolveTo({ hasUnresolvedOps: false });
      mockMatDialog.open.and.returnValue({
        afterClosed: () => of('USE_LOCAL'),
      } as MatDialogRef<DialogSyncConflictComponent>);

      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
      expect(mockMatDialog.open).toHaveBeenCalledWith(
        DialogSyncConflictComponent,
        jasmine.objectContaining({ disableClose: true }),
      );
      expect(mockSyncService.forceUploadLocalState).toHaveBeenCalledOnceWith(
        mockSyncCapableProvider,
      );
      expect(mockSnackService.open).not.toHaveBeenCalled();
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });

    // The diagnostic embeds `entityCount=N`. _isTimeoutError matches /\b504\b/,
    // and `=` is a non-word char, so a bulk op over exactly 504 entities used to
    // be misread as a gateway timeout — which stays silent on automatic syncs,
    // leaving a permanent wedge with no snack and no ERROR status.
    it('does not let entityCount=504 fall through to the gateway-timeout branch', async () => {
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new UnsupportedMultiEntityConflictError(
          'local',
          ActionType.TASK_SHARED_MOVE_TO_ARCHIVE,
          504,
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.UNSUPPORTED_MULTI_ENTITY_CONFLICT,
          actionStr: T.F.SYNC.S.BTN_RESOLVE_CONFLICT,
        }),
      );
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.SYNC.S.TIMEOUT_ERROR }),
      );
    });

    describe('unsupported multi-entity conflict recovery', () => {
      beforeEach(() => {
        configSubject.next(createMockSyncConfig(SyncProviderId.WebDAV));
        mockOpLogStore.getUnsynced.and.resolveTo([
          {
            seq: 1,
            source: 'local',
            appliedAt: 1,
            op: new TestClient('local').createOperation({
              actionType: ActionType.TASK_SHARED_MOVE_TO_ARCHIVE,
              opType: OpType.Update,
              entityType: 'TASK',
              entityId: 'task-a',
              entityIds: ['task-a', 'task-b'],
              payload: { tasks: [] },
            }),
          },
        ]);
        mockSyncService.downloadRemoteOps.and.rejectWith(
          new UnsupportedMultiEntityConflictError(
            'local',
            ActionType.TASK_SHARED_MOVE_TO_ARCHIVE,
            8,
          ),
        );
        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.resolveTo({ hasUnresolvedOps: false });
        mockSyncService.forceDownloadRemoteState = jasmine
          .createSpy('forceDownloadRemoteState')
          .and.resolveTo();
      });

      for (const choice of ['USE_LOCAL', 'USE_REMOTE', undefined] as const) {
        it(`offers explicit recovery on manual sync: ${choice ?? 'cancel'}`, async () => {
          mockMatDialog.open.and.returnValue({
            afterClosed: () => of(choice),
          } as MatDialogRef<DialogSyncConflictComponent>);

          const result = await service.sync(true);

          expect(mockMatDialog.open).toHaveBeenCalledWith(
            DialogSyncConflictComponent,
            jasmine.objectContaining({ disableClose: true }),
          );
          const data = mockMatDialog.open.calls.mostRecent().args[1]!
            .data as ConflictData;
          expect(data.localUnsyncedOpsCount).toBe(1);
          expect(data.remote.lastUpdate).toBeNull();
          expect(data.remote.vectorClock).toBeUndefined();
          // The reportable code must stay reachable for users who only ever
          // sync manually and therefore never see the snack.
          expect(data.remote.lastUpdateAction).toContain('SYNC_MULTI_ENTITY_UNSUPPORTED');
          if (choice === 'USE_LOCAL') {
            expect(mockSyncService.forceUploadLocalState).toHaveBeenCalledOnceWith(
              mockSyncCapableProvider,
            );
          } else {
            expect(mockSyncService.forceUploadLocalState).not.toHaveBeenCalled();
          }
          if (choice === 'USE_REMOTE') {
            expect(mockSyncService.forceDownloadRemoteState).toHaveBeenCalledOnceWith(
              mockSyncCapableProvider,
            );
          } else {
            expect(mockSyncService.forceDownloadRemoteState).not.toHaveBeenCalled();
          }
          expect(result).toBe(choice ? SyncStatus.InSync : 'HANDLED_ERROR');
          if (!choice) {
            expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
            expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
          }
        });
      }
    });

    it('should escape the diagnostic before it reaches the [innerHtml] snack', async () => {
      // Belt-and-braces: sync-errors.spec.ts asserts the message can never carry
      // these characters, so this only pins the escaping seam itself.
      const error = new UnsupportedMultiEntityConflictError('remote', 'x', 0);
      error.message = 'SYNC_MULTI_ENTITY_UNSUPPORTED <img src=x> &';
      mockSyncService.downloadRemoteOps.and.rejectWith(error);

      await service.sync();

      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          translateParams: {
            details: 'SYNC_MULTI_ENTITY_UNSUPPORTED &lt;img src=x&gt; &amp;',
          },
        }),
      );
    });

    it('routes an OperationIntegrityError whose op id contains "504" to the tamper handler, not the timeout branch', async () => {
      // Regression: the error message embeds the offending op's uuidv7 id. The
      // precise instanceof branch must win over _isTimeoutError's
      // String(error).includes('504') heuristic — otherwise an id that happens to
      // contain "504" is misclassified as a gateway timeout and shows the wrong
      // "try again" message (and skips ERROR status). GHSA-8pxh-mgc7-gp3g.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new OperationIntegrityError(
            'Operation 01920504-6b0a-7f3c-8e2d-000000000000 failed metadata integrity check. GHSA-8pxh-mgc7-gp3g',
          ),
        ),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.SYNC.S.INTEGRITY_TAMPER_DETECTED }),
      );
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.SYNC.S.TIMEOUT_ERROR }),
      );
    });

    it('suppresses the OperationIntegrityError snack on an automatic sync but still flags ERROR', async () => {
      // Persistent condition (tampered/misconfigured server): re-showing the snack
      // on every auto-sync cycle would spam the user, so only surface it on an
      // explicit sync — matching the sibling PlaintextWhenEncryptionExpectedError
      // branch. The ERROR status still keeps the sync indicator honest.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new OperationIntegrityError('tampered. GHSA-8pxh-mgc7-gp3g')),
      );

      const result = await service.sync(); // isUserTriggered = false (auto sync)

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.SYNC.S.INTEGRITY_TAMPER_DETECTED }),
      );
    });

    it('should handle NetworkUnavailableSPError with WARNING snackbar when user-triggered', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new NetworkUnavailableSPError()),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.NETWORK_ERROR,
          type: 'WARNING',
        }),
      );
    });

    it('should handle FileSyncTargetChangedError as a silent self-healing re-sync', async () => {
      // The file target changed mid-upload; the guarded write was abandoned.
      // This is benign — the next sync re-reads/re-uploads against the current
      // target — so it must report UNKNOWN_OR_CHANGED with no error snackbar.
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.reject(new FileSyncTargetChangedError(0, 1)),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ type: 'ERROR' }),
      );
    });

    it('should handle NetworkUnavailableSPError silently for automatic syncs', async () => {
      // The auto-sync fired on Android resume hits a not-yet-ready network and
      // throws this transient error; the next cycle retries, so no snack should
      // flash for the user (regression guard for the resume "network" snack).
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new NetworkUnavailableSPError()),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.NETWORK_ERROR,
        }),
      );
    });

    it('should silence a generic transient network error (file-based providers) for automatic syncs', async () => {
      // File-based providers (Dropbox/WebDAV) do NOT throw NetworkUnavailableSPError;
      // a resume-time connectivity failure surfaces as a generic Error (here the
      // Android UnknownHostException message). isTransientNetworkError() routes it
      // to the same silent-for-automatic path so the resume snack is gone
      // regardless of provider — not just SuperSync.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new Error('Unable to resolve host "example.com": No address associated'),
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      // Neither the network WARNING nor the catch-all ERROR snack should fire.
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('should show the WARNING snack for a generic transient network error when user-triggered', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new Error('Unable to resolve host "example.com": No address associated'),
        ),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.NETWORK_ERROR,
          type: 'WARNING',
        }),
      );
    });

    it('should treat native WebDAV timeout codes as transient network errors', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new WebDavNativeRequestError('Network error: Request timeout', 'TIMEOUT_ERROR'),
        ),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.NETWORK_ERROR,
          type: 'WARNING',
        }),
      );
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.TIMEOUT_ERROR,
        }),
      );
    });

    it('should surface a timeout error for user-triggered syncs', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('Request timeout after 90s')),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.TIMEOUT_ERROR,
        }),
      );
    });

    it('should silence a timeout error for automatic syncs', async () => {
      // A timeout is self-healing like a transient network error; an automatic
      // resume sync should not flash the "try again" snack nobody is waiting on.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('Request timeout after 90s')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('should silence a server 504 / gateway timeout for automatic syncs', async () => {
      // 504/gateway-timeout is matched by _isTimeoutError. Pin that it routes to
      // the (now-silenced-for-automatic) timeout branch rather than the catch-all
      // ERROR snack, so a future refactor that re-classifies 504 is caught.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('HTTP 504 Gateway Timeout')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('does not misclassify a non-timeout error with an embedded "504" token as a gateway timeout', async () => {
      // _isTimeoutError bounds '504' to word boundaries, so a '504' buried inside
      // a longer token (here a byte offset) is NOT read as an HTTP 504. Such an
      // error must fall through to the generic ERROR handler, not the timeout
      // branch (which would show the wrong "try again" message / silence it).
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('write failed at offset 1234504')),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.SYNC.S.TIMEOUT_ERROR }),
      );
    });

    it('should surface a lock-acquisition timeout for user-triggered syncs', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new LockAcquisitionTimeoutError('sp_op_log', 30000)),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.LOCK_TIMEOUT_ERROR,
        }),
      );
    });

    it('should silence a lock-acquisition timeout for automatic syncs', async () => {
      // #7562: a lock timeout is self-healing (the next cycle retries once the
      // holder frees) and since #8306 it no longer wedges the write queue, so an
      // automatic resume/interval sync should not flash the "try again" snack.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new LockAcquisitionTimeoutError('sp_op_log', 30000)),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('should NOT treat a raw HTTP-status Error as a network error', async () => {
      // Regression guard: an error whose message contains "500"/"Internal Server
      // Error" must NOT be classified as a transient *network* error
      // (isTransientNetworkError checks connectivity phrases, not server status),
      // so it falls through to the catch-all ERROR branch and is surfaced.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('HTTP 500 Internal Server Error — db down')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.NETWORK_ERROR,
        }),
      );
    });

    it('should handle AuthFailSPError with config dialog action', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSuperSyncStatusService.clearScope).toHaveBeenCalled();
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
          actionFn: jasmine.any(Function),
        }),
      );
    });

    it('should handle MissingCredentialsSPError with config dialog action', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new MissingCredentialsSPError('Dropbox no token')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSuperSyncStatusService.clearScope).toHaveBeenCalled();
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
          actionFn: jasmine.any(Function),
        }),
      );
    });

    it('should handle MissingRefreshTokenAPIError with config dialog action', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new MissingRefreshTokenAPIError()),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSuperSyncStatusService.clearScope).toHaveBeenCalled();
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
          actionFn: jasmine.any(Function),
        }),
      );
    });

    it('should NOT call clearAuthCredentials on first AuthFailSPError for SuperSync', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );

      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should drop the credential cache on each AuthFailSPError — the 401 may be another tab having rotated the token', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );

      await service.sync();

      // Without this, a second tab keeps serving its cached revoked token,
      // strikes out, and clearAuthCredentials wipes the fresh token another
      // tab just stored ("sign out other devices").
      expect(mockProviderManager.invalidateCredentialCache).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should NOT call clearAuthCredentials on second consecutive AuthFailSPError for SuperSync', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );

      await service.sync();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should call clearAuthCredentials on third consecutive AuthFailSPError for SuperSync', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );

      await service.sync();
      await service.sync();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should reset auth failure counter after successful sync', async () => {
      // Fail twice
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );
      await service.sync();
      await service.sync();
      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();

      // Succeed once (reset counter)
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({ kind: 'no_new_ops' as const }),
      );
      await service.sync();

      // Fail once more — should NOT clear (counter was reset)
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );
      mockProviderManager.clearAuthCredentials.calls.reset();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should reset auth failure counter when a non-auth error occurs between auth errors', async () => {
      // Fail twice with auth error
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );
      await service.sync();
      await service.sync();
      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();

      // Non-auth error resets the counter
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('network timeout')),
      );
      await service.sync();

      // Next two auth failures should NOT clear (counter was reset by non-auth error)
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new AuthFailSPError()),
      );
      mockProviderManager.clearAuthCredentials.calls.reset();
      await service.sync();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should call clearAuthCredentials on MissingCredentialsSPError', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new MissingCredentialsSPError('no token')),
      );

      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should call clearAuthCredentials on MissingRefreshTokenAPIError', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new MissingRefreshTokenAPIError()),
      );

      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should still show snack when clearAuthCredentials throws', async () => {
      mockProviderManager.clearAuthCredentials.and.returnValue(
        Promise.reject(new Error('IndexedDB error')),
      );
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new MissingCredentialsSPError('no token')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
          actionFn: jasmine.any(Function),
        }),
      );
    });

    it('should handle JsonParseError with force-overwrite action and corrupted-data message (#5574, #4616)', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new JsonParseError(new SyntaxError('Unexpected end of JSON'))),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.ERROR_REMOTE_FILE_CORRUPTED,
          type: 'ERROR',
          actionFn: jasmine.any(Function),
          actionStr: jasmine.any(String),
        }),
      );
    });

    it('should handle InvalidFilePrefixError with force-overwrite action and corrupted-data message (#9627)', async () => {
      // The remote file's head is not `pf_...__`, so it is rejected before the
      // decrypt/decompress/JSON stages its siblings cover. Same user-facing
      // situation as JsonParseError and EmptyRemoteBodySPError — remote is
      // unreadable, local data is intact — so it gets the same actionable snack
      // instead of falling through to the generic handler, which surfaced the
      // raw internal message that became this issue's title.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new InvalidFilePrefixError({
            expectedPrefix: 'pf_',
            endSeparator: '__',
            inputLength: 294912,
            prefixAt: -1,
            headShape: 'base64',
          }),
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.ERROR_REMOTE_FILE_CORRUPTED,
          type: 'ERROR',
          actionFn: jasmine.any(Function),
          actionStr: jasmine.any(String),
        }),
      );

      // The branch is shared with JsonParseError, so the trigger label is the
      // only thing distinguishing the two in the log. Invoke the action rather
      // than asserting `jasmine.any(Function)` — otherwise a label regression
      // (both reporting 'JsonParseError') passes silently.
      const forceUploadSpy = spyOn(service, 'forceUpload').and.resolveTo(undefined);
      const openedSnack = mockSnackService.open.calls.mostRecent().args[0] as SnackParams;
      await (openedSnack.actionFn as (() => Promise<void>) | undefined)?.();
      expect(forceUploadSpy).toHaveBeenCalledWith('InvalidFilePrefixError');
    });

    it('should NOT offer force-overwrite for InvalidFilePrefixError with a markup head', async () => {
      // A markup head means the download was a response page (WebDAV
      // multistatus, proxy/captive-portal) — the stored remote file is likely
      // intact, so offering the overwrite here would clobber healthy remote
      // data over a transient network/login problem.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new InvalidFilePrefixError({
            expectedPrefix: 'pf_',
            endSeparator: '__',
            inputLength: 1543,
            prefixAt: -1,
            headShape: 'markup',
          }),
        ),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.ERROR_REMOTE_RESPONSE_NOT_SYNC_DATA,
          type: 'ERROR',
        }),
      );
      const callArgs = mockSnackService.open.calls.mostRecent().args[0];
      expect(callArgs['actionFn']).toBeUndefined();
    });

    it('should NOT offer force-overwrite when the server answered with a web page (#12691)', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new WebPageResponseSPError()),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      const callArgs = mockSnackService.open.calls.mostRecent().args[0];
      expect(callArgs).toEqual(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.ERROR_REMOTE_RESPONSE_NOT_SYNC_DATA,
          type: 'ERROR',
        }),
      );
      expect(callArgs['actionFn']).toBeUndefined();
    });

    it('should only set the error status when a background sync gets a web page (#12691)', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new WebPageResponseSPError()),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('should handle SyncDataCorruptedError with version-mismatch message (no force-overwrite)', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new SyncDataCorruptedError('Unsupported version: 1', 'sync-data.json'),
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      // Must show the version-mismatch message (not generic "corrupted data")
      // Must NOT offer force-upload: remote may be a newer version from another client
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.ERROR_SYNC_VERSION_MISMATCH,
          type: 'ERROR',
        }),
      );
      const callArgs = mockSnackService.open.calls.mostRecent().args[0];
      expect(callArgs['actionFn']).toBeUndefined();
    });

    it('should ask to update the app for a newer remote version (no force-overwrite) (#8764)', async () => {
      // version 3 > FILE_VERSION 2 — remote is from a future app version
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(
          new SyncDataCorruptedError('Unsupported version: 3', 'sync-data.json', true),
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.VERSION_TOO_OLD,
          type: 'ERROR',
        }),
      );
      // No force-upload button — overwriting a newer remote would destroy data
      const callArgs = mockSnackService.open.calls.mostRecent().args[0];
      expect(callArgs['actionFn']).toBeUndefined();
    });

    it('asks to update the app when the server requires a newer version, without signing out', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new ClientUpdateRequiredSPError()),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.S.VERSION_TOO_OLD,
          actionStr: T.PS.UPDATE_APP,
          type: 'ERROR',
        }),
      );
    });

    describe('LocalDataConflictError handling', () => {
      beforeEach(() => {
        mockOpLogStore.getVectorClockEntry.and.returnValue(
          Promise.resolve({
            clock: { clientA: 5 },
            lastUpdate: Date.now(),
          }),
        );
      });

      it('should catch LocalDataConflictError and open conflict dialog', async () => {
        const conflictError = new LocalDataConflictError(
          3, // unsyncedCount
          { tasks: [{ id: 'remote-task' }] }, // remoteSnapshotState
          { clientB: 5 }, // remoteVectorClock
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        // Mock dialog to return USE_LOCAL
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.resolveTo({ hasUnresolvedOps: false });

        await service.sync();

        // Should open conflict dialog
        expect(mockMatDialog.open).toHaveBeenCalled();
      });

      it('uses the remote file timestamp in the conflict dialog', async () => {
        const remoteLastModified = 1_720_000_000_000;
        const conflictError = new LocalDataConflictError(
          3,
          { tasks: [{ id: 'remote-task' }] },
          { clientB: 5 },
          null,
          remoteLastModified,
        );
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of(undefined),
        } as any);

        await service.sync();

        const dialogConfig = mockMatDialog.open.calls.mostRecent().args[1] as {
          data: ConflictData;
        };
        expect(dialogConfig.data.remote.lastUpdate).toBe(remoteLastModified);
      });

      it('does not present an ops-only remote side as full data (#9391)', async () => {
        // Shape thrown for a fresh client that received remote ops, no snapshot.
        const conflictError = new LocalDataConflictError(1, null, undefined, null);
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of(undefined),
        } as MatDialogRef<DialogSyncConflictComponent>);

        await service.sync();

        const dialogConfig = mockMatDialog.open.calls.mostRecent().args[1] as {
          data: ConflictData;
        };
        expect(dialogConfig.data.remote.isFullData).toBe(false);
        expect(dialogConfig.data.localUnsyncedOpsCount).toBe(1);
      });

      it('reports a wholly fresh ops-only local count as unknown, not 0 (#9391)', async () => {
        // Wholly fresh client: meaningful store data but no pending ops at all.
        const conflictError = new LocalDataConflictError(0, null, undefined, null);
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of(undefined),
        } as MatDialogRef<DialogSyncConflictComponent>);

        await service.sync();

        const { data } = mockMatDialog.open.calls.mostRecent().args[1] as {
          data: ConflictData;
        };
        // Undefined + no last-synced clock → the dialog renders "unknown" and
        // confirms both overwrite choices.
        expect(data.localUnsyncedOpsCount).toBeUndefined();
        expect(data.local.lastSyncedVectorClock).toBeNull();
        expect(data.local.lastUpdateAction).toBe('?');
      });

      it('reports a fresh snapshot conflict local count as unknown, not 0 (#9391)', async () => {
        // File-based fresh join: meaningful store data, no pending ops, remote snapshot.
        const conflictError = new LocalDataConflictError(
          0,
          { tasks: [] },
          { clientB: 5 },
          null,
        );
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of(undefined),
        } as MatDialogRef<DialogSyncConflictComponent>);

        await service.sync();

        const { data } = mockMatDialog.open.calls.mostRecent().args[1] as {
          data: ConflictData;
        };
        expect(data.localUnsyncedOpsCount).toBeUndefined();
        expect(data.local.lastUpdateAction).toBe('?');
      });

      it('still presents a remote snapshot as full data', async () => {
        const conflictError = new LocalDataConflictError(
          3,
          { tasks: [{ id: 'remote-task' }] },
          { clientB: 5 },
        );
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of(undefined),
        } as MatDialogRef<DialogSyncConflictComponent>);

        await service.sync();

        const dialogConfig = mockMatDialog.open.calls.mostRecent().args[1] as {
          data: ConflictData;
        };
        expect(dialogConfig.data.remote.isFullData).toBe(true);
        expect(dialogConfig.data.remote.mainModelData).toEqual({
          tasks: [{ id: 'remote-task' }],
        } as unknown as ConflictData['remote']['mainModelData']);
        expect(dialogConfig.data.remote.lastUpdateAction).toBe('Remote data');
        expect(dialogConfig.data.localUnsyncedOpsCount).toBe(3);
      });

      it('should call forceUploadLocalState when user chooses USE_LOCAL', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.resolveTo({ hasUnresolvedOps: false });

        const result = await service.sync();

        expect(mockSyncService.forceUploadLocalState).toHaveBeenCalledWith(
          mockSyncCapableProvider,
        );
        expect(result).toBe(SyncStatus.InSync);
      });

      it('should leave sync pending when the overwrite succeeds with unresolved later ops', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);
        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.resolveTo({ hasUnresolvedOps: true });

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
          'UNKNOWN_OR_CHANGED',
        );
        expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
      });

      it('should call forceDownloadRemoteState when user chooses USE_REMOTE', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_REMOTE'),
        } as any);

        mockSyncService.forceDownloadRemoteState = jasmine
          .createSpy('forceDownloadRemoteState')
          .and.resolveTo();

        const result = await service.sync();

        expect(mockSyncService.forceDownloadRemoteState).toHaveBeenCalledWith(
          mockSyncCapableProvider,
        );
        expect(result).toBe(SyncStatus.InSync);
      });

      for (const [choice, isMarked] of [
        ['USE_LOCAL', true],
        ['USE_REMOTE', true],
        [undefined, false],
      ] as const) {
        it(`${isMarked ? 'ends' : 'keeps'} the provider switch on ${choice ?? 'cancel'} (#12690)`, async () => {
          mockProviderManager.isSyncTargetSwitch.and.resolveTo(true);
          mockProviderManager.getActiveProvider.and.returnValue({
            id: SyncProviderId.SuperSync,
          } as any);
          mockSyncService.downloadRemoteOps.and.rejectWith(
            new LocalDataConflictError(0, null, undefined, null),
          );
          mockMatDialog.open.and.returnValue({ afterClosed: () => of(choice) } as any);
          mockSyncService.forceUploadLocalState = jasmine
            .createSpy('forceUploadLocalState')
            .and.resolveTo({ hasUnresolvedOps: false });
          mockSyncService.forceDownloadRemoteState = jasmine
            .createSpy('forceDownloadRemoteState')
            .and.resolveTo();

          await service.sync();

          expect(mockProviderManager.setLastSyncedProviderId.calls.allArgs()).toEqual(
            isMarked ? [[SyncProviderId.SuperSync]] : [],
          );
        });
      }

      it('should return HANDLED_ERROR when user cancels conflict dialog', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        // User cancels dialog (returns undefined)
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of(undefined),
        } as any);

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockSnackService.open).toHaveBeenCalled();
        expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('ERROR');
        // Issue #7339: previously, filter(undefined) on the dialog stream caused
        // firstValueFrom() to throw EmptyError, which surfaced as the generic
        // ERROR snack. After the fix, an undefined close (e.g., iOS app
        // lifecycle killing the dialog) flows through as a clean cancellation.
        expect(mockSnackService.open).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ type: 'ERROR' }),
        );
      });

      it('should return HANDLED_ERROR when forceUploadLocalState fails', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.rejectWith(new Error('Upload failed'));

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
        expect(mockSnackService.open).toHaveBeenCalledWith(
          jasmine.objectContaining({ type: 'ERROR' }),
        );
        expect(mockSnackService.open).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ msg: T.F.SYNC.S.FORCE_UPLOAD_FAILED }),
        );
      });

      it('self-heals silently when the target changes during USE_LOCAL force upload', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);
        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.rejectWith(new FileSyncTargetChangedError(0, 1));

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
          'UNKNOWN_OR_CHANGED',
        );
        // Benign target switch → no error snackbar.
        expect(mockSnackService.open).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ type: 'ERROR' }),
        );
      });

      it('should translate a typed force-upload failure during conflict resolution', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);
        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.rejectWith(new ForceUploadFailedError());

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
        expect(mockSnackService.open).toHaveBeenCalledWith({
          msg: T.F.SYNC.S.FORCE_UPLOAD_FAILED,
          type: 'ERROR',
        });
      });

      it('should show the translated plaintext-rejection message when USE_REMOTE hits a downgraded remote', async () => {
        // GHSA-vrc7-775g-ggqc: the re-download after USE_REMOTE fails closed on
        // a plaintext remote; the dedicated branch must surface the translated
        // REMOTE_NOT_ENCRYPTED message, not the raw error text via the generic
        // resolution handler.
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.rejectWith(conflictError);
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_REMOTE'),
        } as any);
        mockSyncService.forceDownloadRemoteState = jasmine
          .createSpy('forceDownloadRemoteState')
          .and.rejectWith(
            new PlaintextWhenEncryptionExpectedError({
              isCompressed: false,
              modelVersion: 1,
            }),
          );

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
        expect(mockSnackService.open).toHaveBeenCalledWith({
          msg: T.F.SYNC.S.REMOTE_NOT_ENCRYPTED,
          type: 'ERROR',
          config: { duration: 15000 },
        });
      });

      // GHSA-9544-hjjr-fg8h: USE_LOCAL force-uploads, which refuses to send
      // plaintext when the key is missing. Route to the enter-password recovery
      // dialog instead of a dead-end error snack.
      it('should open the enter-password dialog (not an error snack) when USE_LOCAL hits a missing key', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.rejectWith(new EncryptNoPasswordError('key missing'));

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockMatDialog.open).toHaveBeenCalledWith(
          DialogEnterEncryptionPasswordComponent,
          jasmine.anything(),
        );
        expect(mockSnackService.open).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ type: 'ERROR' }),
        );
      });

      // Issue #7330: even when forceDownloadRemoteState succeeds, if it
      // flips the session-validation latch, the wrapper must not claim IN_SYNC.
      it('should return HANDLED_ERROR with ERROR status when forceDownloadRemoteState flips the latch', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_REMOTE'),
        } as any);

        const latch = TestBed.inject(SyncSessionValidationService);
        mockSyncService.forceDownloadRemoteState = jasmine
          .createSpy('forceDownloadRemoteState')
          .and.callFake(async () => {
            latch.setFailed();
          });

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      });

      it('should return HANDLED_ERROR when forceDownloadRemoteState fails', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_REMOTE'),
        } as any);

        mockSyncService.forceDownloadRemoteState = jasmine
          .createSpy('forceDownloadRemoteState')
          .and.rejectWith(new Error('Download failed'));

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockSnackService.open).toHaveBeenCalledWith(
          jasmine.objectContaining({
            type: 'ERROR',
          }),
        );
        expect(mockSnackService.open).not.toHaveBeenCalledWith(
          jasmine.objectContaining({ msg: T.F.SYNC.S.FORCE_UPLOAD_FAILED }),
        );
      });

      it('should return HANDLED_ERROR when provider becomes unavailable during resolution', async () => {
        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        // First call returns provider (for initial sync), second call returns null (during resolution)
        let callCount = 0;
        mockWrappedProvider.getOperationSyncCapable.and.callFake(() => {
          callCount++;
          if (callCount === 1) {
            return Promise.resolve(mockSyncCapableProvider);
          }
          return Promise.resolve(null);
        });

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
      });

      it('should call startWaiting before showing dialog and stop after resolution', async () => {
        const stopWaitingSpy = jasmine.createSpy('stopWaiting');
        mockUserInputWaitState.startWaiting.and.returnValue(stopWaitingSpy);

        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.resolveTo({ hasUnresolvedOps: false });

        await service.sync();

        expect(mockUserInputWaitState.startWaiting).toHaveBeenCalledWith('data-conflict');
        expect(stopWaitingSpy).toHaveBeenCalled();
      });

      it('should call stopWaiting even when resolution fails', async () => {
        const stopWaitingSpy = jasmine.createSpy('stopWaiting');
        mockUserInputWaitState.startWaiting.and.returnValue(stopWaitingSpy);

        const conflictError = new LocalDataConflictError(
          2,
          { tasks: [] },
          { clientB: 3 },
        );
        mockSyncService.downloadRemoteOps.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUploadLocalState = jasmine
          .createSpy('forceUploadLocalState')
          .and.rejectWith(new Error('Upload failed'));

        await service.sync();

        // stopWaiting should be called even on error (finally block)
        expect(stopWaitingSpy).toHaveBeenCalled();
      });
    });

    it('should handle permission errors with appropriate message', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('EACCES: permission denied')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
        }),
      );
    });

    it('should handle unknown errors with generic snack', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.reject(new Error('Some unexpected error')),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: 'Some unexpected error',
        type: 'ERROR',
        translateParams: { err: 'Some unexpected error' },
      });
    });

    it('should translate FORCE_UPLOAD failures raised during op-log sync', async () => {
      mockSyncService.uploadPendingOps.and.rejectWith(new ForceUploadFailedError());

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: T.F.SYNC.S.FORCE_UPLOAD_FAILED,
        type: 'ERROR',
      });
    });

    it('should keep sync pending when nested force upload has unresolved ops', async () => {
      mockSyncService.uploadPendingOps.and.rejectWith(new ForceUploadPendingOpsError());

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ type: 'ERROR' }),
      );
    });

    it('should preserve a persistent recovery action when sync rethrows', async () => {
      mockSnackService.hasPendingPersistentAction.and.returnValue(true);
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new Error('Interrupted rebuild could not resume'),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('should treat UploadRevToMatchMismatchAPIError as transient: set UNKNOWN_OR_CHANGED, no error snackbar', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.reject(
          new UploadRevToMatchMismatchAPIError('Concurrent upload detected'),
        ),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockSnackService.open).not.toHaveBeenCalled();
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('ERROR');
    });

    it('should surface uploads rejected cycle after cycle once (#10808)', async () => {
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.reject(new UploadRevToMatchMismatchAPIError('retries exhausted')),
      );
      const rejectedNotices = (): number =>
        mockSnackService.open.calls
          .allArgs()
          .filter(
            ([params]) =>
              typeof params === 'object' &&
              params.msg === T.F.SYNC.S.UPLOAD_REJECTED_REPEATEDLY,
          ).length;

      expect(await service.sync()).toBe('HANDLED_ERROR');
      expect(await service.sync()).toBe('HANDLED_ERROR');
      expect(rejectedNotices()).toBe(0);
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('ERROR');

      expect(await service.sync()).toBe('HANDLED_ERROR');
      expect(await service.sync()).toBe('HANDLED_ERROR');
      expect(rejectedNotices()).toBe(1);
      expect(mockProviderManager.setSyncStatus.calls.mostRecent().args).toEqual([
        'ERROR',
      ]);
    });

    it('should explain a rejected plaintext remote for a user-triggered encrypted sync', async () => {
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new PlaintextWhenEncryptionExpectedError({
          isCompressed: false,
          modelVersion: 1,
        }),
      );

      const result = await service.sync(true);

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).toHaveBeenCalledWith({
        msg: T.F.SYNC.S.REMOTE_NOT_ENCRYPTED,
        type: 'ERROR',
        config: { duration: 15000 },
      });
    });

    it('should reject a plaintext remote silently during automatic encrypted sync', async () => {
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new PlaintextWhenEncryptionExpectedError({
          isCompressed: false,
          modelVersion: 1,
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    // Disable Encryption reads this to tell the stop apart from other failures.
    it('should record that the sync stopped on a plaintext remote', async () => {
      mockProviderManager.isRemoteRejectedAsUnencrypted = false;
      mockSyncService.downloadRemoteOps.and.rejectWith(
        new PlaintextWhenEncryptionExpectedError({
          isCompressed: false,
          modelVersion: 1,
        }),
      );

      expect(await service.sync(true)).toBe('HANDLED_ERROR');

      expect(mockProviderManager.isRemoteRejectedAsUnencrypted).toBe(true);
    });

    it('should not record a plaintext remote for another sync error', async () => {
      mockProviderManager.isRemoteRejectedAsUnencrypted = false;
      mockSyncService.downloadRemoteOps.and.rejectWith(new Error('network down'));

      await service.sync(true);

      expect(mockProviderManager.isRemoteRejectedAsUnencrypted).toBe(false);
    });
  });

  describe('isSyncInProgressSync()', () => {
    it('should return false initially', () => {
      expect(service.isSyncInProgressSync()).toBe(false);
    });
  });

  describe('isEncryptionOperationInProgress', () => {
    it('should return false initially', () => {
      expect(service.isEncryptionOperationInProgress).toBe(false);
    });

    it('should return true during runWithSyncBlocked execution', async () => {
      let capturedValue = false;

      await service.runWithSyncBlocked(async () => {
        capturedValue = service.isEncryptionOperationInProgress;
      });

      expect(capturedValue).toBe(true);
    });

    it('should return false after runWithSyncBlocked completes', async () => {
      await service.runWithSyncBlocked(async () => {
        // do nothing
      });

      expect(service.isEncryptionOperationInProgress).toBe(false);
    });

    it('should return false after runWithSyncBlocked throws', async () => {
      try {
        await service.runWithSyncBlocked(async () => {
          throw new Error('Test error');
        });
      } catch {
        // expected
      }

      expect(service.isEncryptionOperationInProgress).toBe(false);
    });
  });

  describe('_promptSuperSyncEncryptionIfNeeded() — post-sync encryption prompt', () => {
    let privateCfgLoad: jasmine.Spy;
    // Drive openDialogs through a getter over a closure variable so mutations are
    // reliably observed by the service (Jasmine property-bag values are not).
    let openDialogs: unknown[];

    beforeEach(() => {
      openDialogs = [];
      Object.defineProperty(mockMatDialog, 'openDialogs', {
        configurable: true,
        get: () => openDialogs,
      });
      privateCfgLoad = jasmine
        .createSpy('privateCfg.load')
        .and.resolveTo({ isEncryptionEnabled: false, encryptKey: '' });
      mockProviderManager.getActiveProvider.and.returnValue({
        id: SyncProviderId.SuperSync,
        privateCfg: { load: privateCfgLoad },
      } as any);
      mockMatDialog.open.and.returnValue({ afterClosed: () => of(undefined) } as any);
      // Arm the one-shot setup-sync flag the prompt consumes; without it the method
      // early-returns (the migration banner owns established accounts) and never
      // evaluates the dialog logic these tests cover.
      service.markPromptEncryptionAfterSetupSync();
    });

    const callPrompt = (): Promise<void> =>
      (service as any)._promptSuperSyncEncryptionIfNeeded();

    const waitMs = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms));

    it('opens the encryption dialog immediately when no other dialog is open', async () => {
      openDialogs = [];

      await callPrompt();

      expect(mockMatDialog.open).toHaveBeenCalled();
    });

    it('defers the prompt while a dialog is open, then opens it once it closes (#8670)', async () => {
      // Simulate the sync-config dialog still playing its close animation: with the
      // E2EE-mandatory upload guard the first sync now completes almost instantly,
      // so the prompt fires while the config dialog is still in openDialogs.
      openDialogs = [{}];

      const done = callPrompt();
      // Prompt must NOT open while the dialog is still there (several poll cycles)…
      await waitMs(250);
      expect(mockMatDialog.open).not.toHaveBeenCalled();

      // …but must open once the dialog finishes closing (never dropped).
      openDialogs = [];
      await done;
      expect(mockMatDialog.open).toHaveBeenCalled();
    });

    it('does not prompt if encryption gets configured while waiting for the dialog to close', async () => {
      openDialogs = [{}];

      const done = callPrompt();
      await waitMs(250);

      // The open dialog configured encryption itself (e.g. an enter-password flow);
      // once it closes the re-check must see the key and skip the enable prompt.
      privateCfgLoad.and.resolveTo({ isEncryptionEnabled: true, encryptKey: 'key' });
      openDialogs = [];
      await done;

      expect(mockMatDialog.open).not.toHaveBeenCalled();
    });

    it('syncs after setup only once a running upload releases the sync cycle', async () => {
      const guard = TestBed.inject(SyncCycleGuardService);
      const syncSpy = spyOn(service, 'sync').and.resolveTo(SyncStatus.InSync);
      mockMatDialog.open.and.returnValue({
        afterClosed: () => of({ success: true }),
      } as any);
      guard.tryBegin();

      await callPrompt();
      await waitMs(0);
      expect(syncSpy).not.toHaveBeenCalled();

      guard.end();
      await waitMs(0);
      expect(syncSpy).toHaveBeenCalledTimes(1);
    });

    it('skips when encryption is already enabled', async () => {
      privateCfgLoad.and.resolveTo({ isEncryptionEnabled: true, encryptKey: 'key' });
      openDialogs = [];

      await callPrompt();

      expect(mockMatDialog.open).not.toHaveBeenCalled();
    });

    it('does not prompt if the active provider is no longer SuperSync after the wait', async () => {
      openDialogs = [{}];

      const done = callPrompt();
      await waitMs(250);

      // The closing dialog switched provider / disabled SuperSync while we waited;
      // the disableClose setup dialog must not open for a stale provider.
      configSubject.next(createMockSyncConfig(SyncProviderId.Dropbox));
      openDialogs = [];
      await done;

      expect(mockMatDialog.open).not.toHaveBeenCalled();
    });
  });

  describe('runWithSyncBlocked()', () => {
    it('should execute the operation and return its result', async () => {
      const result = await service.runWithSyncBlocked(async () => {
        return 'test-result';
      });

      expect(result).toBe('test-result');
    });

    it('should propagate errors from the operation', async () => {
      const testError = new Error('Test operation error');

      await expectAsync(
        service.runWithSyncBlocked(async () => {
          throw testError;
        }),
      ).toBeRejectedWith(testError);
    });

    it('bumps the sync epoch before the operation runs (#9074)', async () => {
      let bumpCountWhenOpRan = -1;

      await service.runWithSyncBlocked(async () => {
        bumpCountWhenOpRan = mockProviderManager.bumpSyncEpoch.calls.count();
      });

      expect(bumpCountWhenOpRan).toBe(1);
      expect(mockProviderManager.bumpSyncEpoch.calls.count()).toBe(1);
    });

    it('blocks new cycles first, then drains an active side-channel cycle (#9074)', fakeAsync(() => {
      const guard = TestBed.inject(SyncCycleGuardService);
      // Simulate an in-flight side channel (immediate upload / WS download).
      expect(guard.tryBegin()).toBe(true);

      let opRan = false;
      let result: unknown;
      service
        .runWithSyncBlocked(async () => {
          opRan = true;
          return 'done';
        })
        .then((r) => (result = r));
      tick(0);

      // Flag is up BEFORE the drain completes (no new cycle can start), and
      // the operation must not run while the stale cycle holds the guard.
      expect(service.isEncryptionOperationInProgress).toBe(true);
      expect(opRan).toBe(false);

      guard.end();
      tick(0);

      expect(opRan).toBe(true);
      expect(result).toBe('done');
      expect(service.isEncryptionOperationInProgress).toBe(false);
    }));

    it('throws and clears the block flag when the guard drain times out (#9074)', fakeAsync(() => {
      const guard = TestBed.inject(SyncCycleGuardService);
      expect(guard.tryBegin()).toBe(true);

      let error: Error | undefined;
      let opRan = false;
      service
        .runWithSyncBlocked(async () => {
          opRan = true;
        })
        .catch((e: Error) => (error = e));

      tick(SYNC_WAIT_TIMEOUT_MS + 1);

      expect(opRan).toBe(false);
      expect(error?.message).toContain('did not finish in time');
      expect(service.isEncryptionOperationInProgress).toBe(false);
      guard.end();
    }));

    it('serializes concurrent destructive operations (#9074)', async () => {
      const order: string[] = [];

      const first = service.runWithSyncBlocked(async () => {
        order.push('first-start');
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push('first-end');
      });
      const second = service.runWithSyncBlocked(async () => {
        order.push('second');
      });

      await Promise.all([first, second]);

      expect(order).toEqual(['first-start', 'first-end', 'second']);
      // One bump per invocation — the second must re-bump so cycles fenced by
      // the first cannot resume under the second's epoch.
      expect(mockProviderManager.bumpSyncEpoch.calls.count()).toBe(2);
    });

    it('should block sync during operation', async () => {
      let syncResultDuringOperation: SyncStatus | 'HANDLED_ERROR' | undefined;

      await service.runWithSyncBlocked(async () => {
        // Try to sync during encryption operation
        syncResultDuringOperation = await service.sync();
      });

      // Sync should have been blocked and returned HANDLED_ERROR
      expect(syncResultDuringOperation).toBe('HANDLED_ERROR');
    });

    it('should allow sync after operation completes', async () => {
      await service.runWithSyncBlocked(async () => {
        // do nothing
      });

      // Sync should work after encryption operation completes
      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
    });

    it('should wait for ongoing sync to complete before starting operation', async () => {
      const callOrder: string[] = [];

      // Start a sync that takes a bit
      let syncResolve: () => void;
      const syncPromise = new Promise<void>((resolve) => {
        syncResolve = resolve;
      });

      mockSyncService.downloadRemoteOps.and.callFake(async () => {
        callOrder.push('sync-download-start');
        await syncPromise;
        callOrder.push('sync-download-end');
        return { kind: 'no_new_ops' as const };
      });

      // Start sync
      const syncCall = service.sync();

      // Give sync time to start
      await new Promise((r) => setTimeout(r, 10));

      // Start encryption operation - should wait for sync
      const encryptionOpPromise = service.runWithSyncBlocked(async () => {
        callOrder.push('encryption-op');
      });

      // Let sync complete
      syncResolve!();
      await syncCall;
      await encryptionOpPromise;

      // Encryption operation should have waited for sync to complete
      expect(callOrder).toEqual([
        'sync-download-start',
        'sync-download-end',
        'encryption-op',
      ]);
    });
  });

  describe('sync() with encryption operation blocking', () => {
    it('should return HANDLED_ERROR when encryption operation is in progress', async () => {
      // Manually set the flag (simulating runWithSyncBlocked is active)
      service['_isEncryptionOperationInProgress$'].next(true);

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');

      // Clean up
      service['_isEncryptionOperationInProgress$'].next(false);
    });

    it('should not call download or upload when encryption operation is in progress', async () => {
      service['_isEncryptionOperationInProgress$'].next(true);

      await service.sync();

      expect(mockSyncService.downloadRemoteOps).not.toHaveBeenCalled();
      expect(mockSyncService.uploadPendingOps).not.toHaveBeenCalled();

      // Clean up
      service['_isEncryptionOperationInProgress$'].next(false);
    });
  });

  describe('syncProviderId$', () => {
    it('should emit SyncProviderId from sync config', (done) => {
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      service.syncProviderId$.subscribe((providerId) => {
        expect(providerId).toBe(SyncProviderId.SuperSync);
        done();
      });
    });

    it('should return null for null sync provider', (done) => {
      configSubject.next(createMockSyncConfig(null));

      service.syncProviderId$.subscribe((providerId) => {
        expect(providerId).toBeNull();
        done();
      });
    });
  });

  describe('superSyncIsConfirmedInSync$', () => {
    let signalService: SyncWrapperService;
    let isConfirmedSignal: ReturnType<typeof signal<boolean>>;
    let signalConfigSubject: BehaviorSubject<any>;

    const createSignalMockConfig = (provider: SyncProviderId | null): { sync: any } => ({
      sync: {
        syncProvider: provider,
        syncInterval: 60000,
      },
    });

    const createServiceWithSignal = (initialValue: boolean): SyncWrapperService => {
      isConfirmedSignal = signal(initialValue);
      signalConfigSubject = new BehaviorSubject(
        createSignalMockConfig(SyncProviderId.SuperSync),
      );

      const signalMockSuperSyncStatusService = {
        isConfirmedInSync: isConfirmedSignal,
        hasNoPendingOps: signal(true), // When isConfirmedInSync is true, hasNoPendingOps is also true
        markRemoteChecked: jasmine.createSpy('markRemoteChecked'),
        clearScope: jasmine.createSpy('clearScope'),
        updatePendingOpsStatus: jasmine.createSpy('updatePendingOpsStatus'),
      };

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          SyncWrapperService,
          { provide: SyncProviderManager, useValue: mockProviderManager },
          { provide: OperationLogSyncService, useValue: mockSyncService },
          { provide: WrappedProviderService, useValue: mockWrappedProvider },
          { provide: OperationLogStoreService, useValue: mockOpLogStore },
          { provide: LegacyPfDbService, useValue: mockLegacyPfDb },
          {
            provide: GlobalConfigService,
            useValue: { cfg$: signalConfigSubject.asObservable() },
          },
          { provide: TranslateService, useValue: mockTranslateService },
          { provide: MatDialog, useValue: mockMatDialog },
          { provide: SnackService, useValue: mockSnackService },
          { provide: DataInitService, useValue: mockDataInitService },
          { provide: UserInputWaitStateService, useValue: mockUserInputWaitState },
          { provide: SuperSyncStatusService, useValue: signalMockSuperSyncStatusService },
          {
            provide: TrackingPresenceService,
            // stop() returns a flush handle the wrapper waits on before
            // closing the socket — see disconnectWebSocket().
            useValue: jasmine.createSpyObj('TrackingPresenceService', {
              start: undefined,
              stop: Promise.resolve(),
            }),
          },
          {
            provide: RemoteTrackingAndroidNotifierService,
            useValue: jasmine.createSpyObj('RemoteTrackingAndroidNotifierService', [
              'start',
              'stop',
            ]),
          },
        ],
      });

      return TestBed.inject(SyncWrapperService);
    };

    describe('with SuperSync provider', () => {
      it('should return true when SuperSyncStatusService.isConfirmedInSync is true', (done) => {
        signalService = createServiceWithSignal(true);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.SuperSync));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(true);
          done();
        });
      });

      it('should return false when SuperSyncStatusService.isConfirmedInSync is false', (done) => {
        signalService = createServiceWithSignal(false);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.SuperSync));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(false);
          done();
        });
      });
    });

    describe('with file-based providers', () => {
      it('should return false for WebDAV when status service returns false', (done) => {
        signalService = createServiceWithSignal(false);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.WebDAV));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(false);
          done();
        });
      });

      it('should return true for WebDAV when status service returns true', (done) => {
        signalService = createServiceWithSignal(true);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.WebDAV));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(true);
          done();
        });
      });

      it('should return false for Dropbox when status service returns false', (done) => {
        signalService = createServiceWithSignal(false);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.Dropbox));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(false);
          done();
        });
      });

      it('should return true for Dropbox when status service returns true', (done) => {
        signalService = createServiceWithSignal(true);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.Dropbox));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(true);
          done();
        });
      });

      it('should return false for LocalFile when status service returns false', (done) => {
        signalService = createServiceWithSignal(false);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.LocalFile));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(false);
          done();
        });
      });

      it('should return true for LocalFile when status service returns true', (done) => {
        signalService = createServiceWithSignal(true);
        signalConfigSubject.next(createSignalMockConfig(SyncProviderId.LocalFile));

        signalService.superSyncIsConfirmedInSync$.subscribe((isConfirmed) => {
          expect(isConfirmed).toBe(true);
          done();
        });
      });
    });
  });

  describe('hasNoPendingOps$', () => {
    let signalService: SyncWrapperService;
    let hasNoPendingOpsSignal: ReturnType<typeof signal<boolean>>;

    const createServiceWithPendingOpsSignal = (
      hasNoPendingOps: boolean,
    ): SyncWrapperService => {
      hasNoPendingOpsSignal = signal(hasNoPendingOps);

      const signalMockSuperSyncStatusService = {
        isConfirmedInSync: signal(false),
        hasNoPendingOps: hasNoPendingOpsSignal,
        markRemoteChecked: jasmine.createSpy('markRemoteChecked'),
        clearScope: jasmine.createSpy('clearScope'),
        updatePendingOpsStatus: jasmine.createSpy('updatePendingOpsStatus'),
      };

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          SyncWrapperService,
          { provide: SyncProviderManager, useValue: mockProviderManager },
          { provide: OperationLogSyncService, useValue: mockSyncService },
          { provide: WrappedProviderService, useValue: mockWrappedProvider },
          { provide: OperationLogStoreService, useValue: mockOpLogStore },
          { provide: LegacyPfDbService, useValue: mockLegacyPfDb },
          {
            provide: GlobalConfigService,
            useValue: { cfg$: configSubject.asObservable() },
          },
          { provide: TranslateService, useValue: mockTranslateService },
          { provide: MatDialog, useValue: mockMatDialog },
          { provide: SnackService, useValue: mockSnackService },
          { provide: DataInitService, useValue: mockDataInitService },
          { provide: UserInputWaitStateService, useValue: mockUserInputWaitState },
          { provide: SuperSyncStatusService, useValue: signalMockSuperSyncStatusService },
          {
            provide: TrackingPresenceService,
            // stop() returns a flush handle the wrapper waits on before
            // closing the socket — see disconnectWebSocket().
            useValue: jasmine.createSpyObj('TrackingPresenceService', {
              start: undefined,
              stop: Promise.resolve(),
            }),
          },
          {
            provide: RemoteTrackingAndroidNotifierService,
            useValue: jasmine.createSpyObj('RemoteTrackingAndroidNotifierService', [
              'start',
              'stop',
            ]),
          },
        ],
      });

      return TestBed.inject(SyncWrapperService);
    };

    it('should return true when hasNoPendingOps signal is true', (done) => {
      signalService = createServiceWithPendingOpsSignal(true);

      signalService.hasNoPendingOps$.subscribe((hasNoPending) => {
        expect(hasNoPending).toBe(true);
        done();
      });
    });

    it('should return false when hasNoPendingOps signal is false', (done) => {
      signalService = createServiceWithPendingOpsSignal(false);

      signalService.hasNoPendingOps$.subscribe((hasNoPending) => {
        expect(hasNoPending).toBe(false);
        done();
      });
    });
  });

  describe('_isTimeoutError', () => {
    it('should detect timeout keyword in error message', () => {
      const timeoutError = new Error('Request timeout after 75s');
      expect(service['_isTimeoutError'](timeoutError)).toBe(true);
    });

    it('should detect 504 status code', () => {
      const error504 = new Error('504 Gateway Timeout');
      expect(service['_isTimeoutError'](error504)).toBe(true);
    });

    it('should detect gateway timeout phrase', () => {
      const gatewayError = new Error('Error: gateway timeout from proxy');
      expect(service['_isTimeoutError'](gatewayError)).toBe(true);
    });

    it('should be case insensitive', () => {
      const uppercaseError = new Error('REQUEST TIMEOUT');
      expect(service['_isTimeoutError'](uppercaseError)).toBe(true);

      const mixedCaseError = new Error('Gateway TIMEOUT occurred');
      expect(service['_isTimeoutError'](mixedCaseError)).toBe(true);
    });

    it('should not false-positive on network errors', () => {
      const networkError = new Error('Network error');
      expect(service['_isTimeoutError'](networkError)).toBe(false);
    });

    it('should not false-positive on auth errors', () => {
      const authError = new Error('401 Unauthorized');
      expect(service['_isTimeoutError'](authError)).toBe(false);
    });

    it('should not false-positive on generic errors', () => {
      const genericError = new Error('Something went wrong');
      expect(service['_isTimeoutError'](genericError)).toBe(false);
    });

    it('should handle non-Error objects', () => {
      expect(service['_isTimeoutError']('timeout string')).toBe(true);
      expect(service['_isTimeoutError']('regular error')).toBe(false);
    });

    it('should handle objects with toString()', () => {
      const errorObj = { toString: () => 'Error: timeout occurred' };
      expect(service['_isTimeoutError'](errorObj)).toBe(true);
    });
  });

  describe('_sync() - LWW retry loop limit', () => {
    it('should stop after MAX_LWW_REUPLOAD_RETRIES when upload always returns localWinOpsCreated', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );
      // Upload always returns localWinOpsCreated: 2 (never resolves)
      mockSyncService.uploadPendingOps.and.returnValue(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 2,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 2,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      // 1 initial upload + MAX_LWW_REUPLOAD_RETRIES retries
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(
        1 + MAX_LWW_REUPLOAD_RETRIES,
      );
      // Should set UNKNOWN_OR_CHANGED since ops remain pending
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      // Should return UpdateRemote to signal that unuploaded ops remain
      expect(result).toBe(SyncStatus.UpdateRemote);
    });

    it('should exit early when retry returns localWinOpsCreated: 0', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        return {
          kind: 'completed' as const,
          uploadedCount: 2,
          piggybackedOpsCount: 0,
          // First call returns 1, second call returns 0 -> exits loop
          localWinOpsCreated: uploadCallCount <= 1 ? 1 : 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      const result = await service.sync();

      // 1 initial upload + 1 retry (which returns 0) = 2 total
      // The retry returns 0 so no more retries needed
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      // ops were uploaded → data changed this sync (discussion #7196)
      expect(result).toBe(SyncStatus.UpdateRemote);
    });

    it('should pass the pre-sync never-synced snapshot into LWW re-upload retries', async () => {
      mockSyncService.hasSyncedOps.and.resolveTo(false);
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        return {
          kind: 'completed' as const,
          uploadedCount: 1,
          piggybackedOpsCount: 0,
          localWinOpsCreated: uploadCallCount === 1 ? 1 : 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      await service.sync();

      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      expect(mockSyncService.uploadPendingOps.calls.argsFor(0)[1]).toEqual({
        isNeverSynced: true,
        fenceEpoch: 0,
      });
      expect(mockSyncService.uploadPendingOps.calls.argsFor(1)[1]).toEqual({
        isNeverSynced: true,
        fenceEpoch: 0,
      });
    });

    it('should stop sync when an LWW re-upload is cancelled', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 1) {
          return {
            kind: 'completed' as const,
            uploadedCount: 1,
            piggybackedOpsCount: 0,
            localWinOpsCreated: 1,
            permanentRejectionCount: 0,
            hasMorePiggyback: false,
            rejectedOps: [],
          };
        }
        return { kind: 'cancelled' as const };
      });

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should stop sync when an LWW re-upload has permanent rejections', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 1) {
          return {
            kind: 'completed' as const,
            uploadedCount: 1,
            piggybackedOpsCount: 0,
            localWinOpsCreated: 1,
            permanentRejectionCount: 0,
            hasMorePiggyback: false,
            rejectedOps: [],
          };
        }
        return {
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 1,
          hasMorePiggyback: false,
          rejectedOps: [{ opId: 'lww-op', error: 'Validation failed' }],
        };
      });

      const result = await service.sync();

      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should not report IN_SYNC when a full-state upload was deferred by a retryable error', async () => {
      // Server migration whose snapshot upload hit a Postgres serialization
      // conflict: nothing reached the server, the op stays pending for the next
      // sync — but the wrapper used to fall through to IN_SYNC.
      mockSyncService.downloadRemoteOps.and.resolveTo({ kind: 'no_new_ops' as const });
      mockSyncService.uploadPendingOps.and.resolveTo({
        kind: 'completed' as const,
        uploadedCount: 0,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
        fullStateUploadDeferred: true,
      });

      const result = await service.sync();

      expect(result).toBe(SyncStatus.UpdateRemote);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should immediately re-upload an op the server rejected with a transient INTERNAL_ERROR', async () => {
      // "Concurrent transaction conflict - please retry": the op stays pending
      // locally, and without a retry in this cycle it sat unsynced until the
      // next auto-sync tick while the header showed unsynced changes.
      mockSyncService.downloadRemoteOps.and.resolveTo({ kind: 'no_new_ops' as const });
      mockSyncService.uploadPendingOps.and.returnValues(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [
            {
              opId: 'op-1',
              error: 'Concurrent transaction conflict - please retry',
              errorCode: 'INTERNAL_ERROR',
            },
          ],
        }),
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 1,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
      );

      const result = await service.sync();

      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      expect(result).toBe(SyncStatus.InSync);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });

    it('should not report IN_SYNC when an op is still transiently rejected after the retry budget', async () => {
      mockSyncService.downloadRemoteOps.and.resolveTo({ kind: 'no_new_ops' as const });
      mockSyncService.uploadPendingOps.and.resolveTo({
        kind: 'completed' as const,
        uploadedCount: 0,
        piggybackedOpsCount: 0,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [
          { opId: 'op-1', error: 'server busy', errorCode: 'INTERNAL_ERROR' },
        ],
      });

      const result = await service.sync();

      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(
        1 + MAX_LWW_REUPLOAD_RETRIES,
      );
      expect(result).toBe(SyncStatus.UpdateRemote);
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should stop sync when an LWW re-upload reaches a rejected full-state barrier', async () => {
      mockSyncService.downloadRemoteOps.and.resolveTo({ kind: 'no_new_ops' as const });
      mockSyncService.uploadPendingOps.and.returnValues(
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 1,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 1,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        }),
        Promise.resolve({
          kind: 'completed' as const,
          uploadedCount: 0,
          piggybackedOpsCount: 0,
          localWinOpsCreated: 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
          blockedByRejectedFullState: true,
        }),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should stop sync when LWW re-upload is cancelled and the pending ops came from download', async () => {
      // downloadResult.localWinOpsCreated > 0 means LWW work originated from
      // the download path. The initial upload produces no LWW ops, so the
      // very first retry is what cancels — guard against a regression where
      // the cancel-path only triggers on upload-originated LWW work.
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'ops_processed' as const,
          newOpsCount: 5,
          localWinOpsCreated: 2,
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 1) {
          return {
            kind: 'completed' as const,
            uploadedCount: 1,
            piggybackedOpsCount: 0,
            localWinOpsCreated: 0,
            permanentRejectionCount: 0,
            hasMorePiggyback: false,
            rejectedOps: [],
          };
        }
        return { kind: 'cancelled' as const };
      });

      const result = await service.sync();

      // initial upload + 1 retry that cancels = 2 calls, no further retries
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });

    it('should treat blocked_fresh_client reupload result as 0 localWinOpsCreated and exit loop', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'no_new_ops' as const,
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        if (uploadCallCount === 1) {
          return {
            kind: 'completed' as const,
            uploadedCount: 1,
            piggybackedOpsCount: 0,
            localWinOpsCreated: 2,
            permanentRejectionCount: 0,
            hasMorePiggyback: false,
            rejectedOps: [],
          };
        }
        // Second call returns blocked_fresh_client (treated as 0 localWinOpsCreated)
        return { kind: 'blocked_fresh_client' as const };
      });

      const result = await service.sync();

      // 1 initial + 1 retry (returns blocked_fresh_client -> treated as 0) = 2 total
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      // first upload moved 1 op → data changed this sync (discussion #7196)
      expect(result).toBe(SyncStatus.UpdateRemote);
    });

    it('should enter while loop when both download and upload produce LWW ops', async () => {
      mockSyncService.downloadRemoteOps.and.returnValue(
        Promise.resolve({
          kind: 'ops_processed' as const,
          newOpsCount: 5,
          localWinOpsCreated: 2, // download produced LWW ops
        }),
      );

      let uploadCallCount = 0;
      mockSyncService.uploadPendingOps.and.callFake(async () => {
        uploadCallCount++;
        return {
          kind: 'completed' as const,
          uploadedCount: 3,
          piggybackedOpsCount: 0,
          // First upload also produces LWW ops, subsequent do not
          localWinOpsCreated: uploadCallCount === 1 ? 1 : 0,
          permanentRejectionCount: 0,
          hasMorePiggyback: false,
          rejectedOps: [],
        };
      });

      const result = await service.sync();

      // pendingLwwOps = download(2) + upload(1) = 3
      // Retry 1: upload returns 0 -> exits loop
      // Total uploads: 1 initial + 1 retry = 2
      expect(mockSyncService.uploadPendingOps).toHaveBeenCalledTimes(2);
      // 5 ops downloaded + 3 uploaded → data changed this sync (discussion #7196)
      expect(result).toBe(SyncStatus.UpdateRemote);
    });
  });
});
