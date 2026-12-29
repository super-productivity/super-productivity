import { signal } from '@angular/core';
import { T } from '../../t.const';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { SyncCycleGuardService } from '../../op-log/sync/sync-cycle-guard.service';
import { SYNC_WAIT_TIMEOUT_MS } from './sync.const';
import { BehaviorSubject, firstValueFrom, map, of } from 'rxjs';
import { SyncWrapperService } from './sync-wrapper.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { FieldSyncService } from '../../field-sync/field-sync.service';
import { WrappedProviderService } from '../../op-log/sync-providers/wrapped-provider.service';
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
  PotentialCorsError,
  SyncProviderId,
  SyncStatus,
} from '../../op-log/sync-exports';
import {
  LocalDataConflictError,
  LockAcquisitionTimeoutError,
  MissingRefreshTokenAPIError,
  ClientUpdateRequiredSPError,
  WebDavNativeRequestError,
  EncryptNoPasswordError,
  HttpNotOkAPIError,
} from '../../op-log/core/errors/sync-errors';
import { DialogEnterEncryptionPasswordComponent } from './dialog-enter-encryption-password/dialog-enter-encryption-password.component';
import type { SyncProviderBase } from '../../op-log/sync-providers/provider.interface';
import type { MatDialogRef } from '@angular/material/dialog';
import { DialogGetAndEnterAuthCodeComponent } from './dialog-get-and-enter-auth-code/dialog-get-and-enter-auth-code.component';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';

describe('SyncWrapperService', () => {
  let service: SyncWrapperService;
  let mockProviderManager: jasmine.SpyObj<SyncProviderManager>;
  let mockSyncService: jasmine.SpyObj<FieldSyncService>;
  let mockWrappedProvider: jasmine.SpyObj<WrappedProviderService>;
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

    mockSyncService = jasmine.createSpyObj('FieldSyncService', ['download', 'upload']);
    mockSyncService.download.and.returnValue(Promise.resolve(0));
    mockSyncService.upload.and.returnValue(
      Promise.resolve({ sent: 0, received: 0, isKeyMissing: false }),
    );

    mockWrappedProvider = jasmine.createSpyObj('WrappedProviderService', [
      'getOperationSyncCapable',
    ]);
    mockWrappedProvider.getOperationSyncCapable.and.returnValue(
      Promise.resolve(mockSyncCapableProvider),
    );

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
        { provide: FieldSyncService, useValue: mockSyncService },
        { provide: WrappedProviderService, useValue: mockWrappedProvider },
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
      mockSyncService.download.and.resolveTo(0);
      mockSyncService.upload.and.resolveTo({ sent: 0, received: 0, isKeyMissing: true });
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

      expect(mockSyncService.download).toHaveBeenCalledTimes(2);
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
      mockSyncService.download.and.rejectWith(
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
    it('should return InSync when provider does not support operation sync', async () => {
      mockWrappedProvider.getOperationSyncCapable.and.returnValue(Promise.resolve(null));

      const result = await service.sync();

      expect(result).toBe(SyncStatus.InSync);
      expect(mockSyncService.download).not.toHaveBeenCalled();
      expect(mockSyncService.upload).not.toHaveBeenCalled();
    });
  });

  describe('_sync() - Provider switch detection', () => {
    it('should say so when the sync target has changed', async () => {
      mockProviderManager.isSyncTargetSwitch.and.resolveTo(true);
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      expect(mockSyncService.download).toHaveBeenCalledWith(
        mockSyncCapableProvider,
        true,
      );
    });

    it('should not say so when the sync target is the same', async () => {
      mockProviderManager.isSyncTargetSwitch.and.resolveTo(false);
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      expect(mockSyncService.download).toHaveBeenCalledWith(
        mockSyncCapableProvider,
        false,
      );
    });

    it('should update lastSyncedProviderId after successful download', async () => {
      configSubject.next(createMockSyncConfig(SyncProviderId.SuperSync));

      await service.sync();

      expect(mockProviderManager.setLastSyncedProviderId).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });
  });

  describe('Status handling', () => {
    it('should set setSyncStatus IN_SYNC after successful sync', async () => {
      await service.sync();

      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    });

    it('should NOT set IN_SYNC when error occurs', async () => {
      mockSyncService.download.and.returnValue(
        Promise.reject(new Error('Network error')),
      );

      await service.sync();

      // setSyncStatus is called with 'SYNCING' at start, but should NOT be called with 'IN_SYNC' on error
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    });
  });

  describe('Error handling', () => {
    // On auto-sync the CORS hint stays silent: on the web a dropped connection
    // looks the same (#12000). show-setup-hint.spec.ts covers that case.
    it('should handle PotentialCorsError with snack message', async () => {
      mockSyncService.download.and.returnValue(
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
        mockSyncService.download.and.returnValue(Promise.reject(certError()));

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
        mockSyncService.download.and.returnValue(Promise.reject(certError()));

        const result = await service.sync();

        expect(result).toBe('HANDLED_ERROR');
        expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
        expect(mockSnackService.open).not.toHaveBeenCalled();
      });
    });

    it('should handle NetworkUnavailableSPError with WARNING snackbar when user-triggered', async () => {
      mockSyncService.download.and.returnValue(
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

    it('should handle NetworkUnavailableSPError silently for automatic syncs', async () => {
      // The auto-sync fired on Android resume hits a not-yet-ready network and
      // throws this transient error; the next cycle retries, so no snack should
      // flash for the user (regression guard for the resume "network" snack).
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));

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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));

      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should drop the credential cache on each AuthFailSPError — the 401 may be another tab having rotated the token', async () => {
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));

      await service.sync();

      // Without this, a second tab keeps serving its cached revoked token,
      // strikes out, and clearAuthCredentials wipes the fresh token another
      // tab just stored ("sign out other devices").
      expect(mockProviderManager.invalidateCredentialCache).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should NOT call clearAuthCredentials on second consecutive AuthFailSPError for SuperSync', async () => {
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));

      await service.sync();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should call clearAuthCredentials on third consecutive AuthFailSPError for SuperSync', async () => {
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));

      await service.sync();
      await service.sync();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should reset auth failure counter after successful sync', async () => {
      // Fail twice
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));
      await service.sync();
      await service.sync();
      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();

      // Succeed once (reset counter)
      mockSyncService.download.and.returnValue(Promise.resolve(0));
      await service.sync();

      // Fail once more — should NOT clear (counter was reset)
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));
      mockProviderManager.clearAuthCredentials.calls.reset();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should reset auth failure counter when a non-auth error occurs between auth errors', async () => {
      // Fail twice with auth error
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));
      await service.sync();
      await service.sync();
      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();

      // Non-auth error resets the counter
      mockSyncService.download.and.returnValue(
        Promise.reject(new Error('network timeout')),
      );
      await service.sync();

      // Next two auth failures should NOT clear (counter was reset by non-auth error)
      mockSyncService.download.and.returnValue(Promise.reject(new AuthFailSPError()));
      mockProviderManager.clearAuthCredentials.calls.reset();
      await service.sync();
      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).not.toHaveBeenCalled();
    });

    it('should call clearAuthCredentials on MissingCredentialsSPError', async () => {
      mockSyncService.download.and.returnValue(
        Promise.reject(new MissingCredentialsSPError('no token')),
      );

      await service.sync();

      expect(mockProviderManager.clearAuthCredentials).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
      );
    });

    it('should call clearAuthCredentials on MissingRefreshTokenAPIError', async () => {
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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

    it('asks to update the app when the server requires a newer version, without signing out', async () => {
      mockSyncService.download.and.returnValue(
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
      it('should catch LocalDataConflictError and open conflict dialog', async () => {
        const conflictError = new LocalDataConflictError(3);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        // Mock dialog to return USE_LOCAL
        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUpload = jasmine.createSpy('forceUpload').and.resolveTo();

        await service.sync();

        // Should open conflict dialog
        expect(mockMatDialog.open).toHaveBeenCalled();
      });

      it('should call forceUpload when user chooses USE_LOCAL', async () => {
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUpload = jasmine.createSpy('forceUpload').and.resolveTo();

        const result = await service.sync();

        expect(mockSyncService.forceUpload).toHaveBeenCalledWith(mockSyncCapableProvider);
        expect(result).toBe(SyncStatus.InSync);
      });

      it('should call forceDownload when user chooses USE_REMOTE', async () => {
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_REMOTE'),
        } as any);

        mockSyncService.forceDownload = jasmine
          .createSpy('forceDownload')
          .and.resolveTo();

        const result = await service.sync();

        expect(mockSyncService.forceDownload).toHaveBeenCalledWith(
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
          mockSyncService.download.and.rejectWith(new LocalDataConflictError(0));
          mockMatDialog.open.and.returnValue({ afterClosed: () => of(choice) } as any);
          mockSyncService.forceUpload = jasmine.createSpy('forceUpload').and.resolveTo();
          mockSyncService.forceDownload = jasmine
            .createSpy('forceDownload')
            .and.resolveTo();

          await service.sync();

          expect(mockProviderManager.setLastSyncedProviderId.calls.allArgs()).toEqual(
            isMarked ? [[SyncProviderId.SuperSync]] : [],
          );
        });
      }

      it('should return HANDLED_ERROR when user cancels conflict dialog', async () => {
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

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

      it('should return HANDLED_ERROR when forceUpload fails', async () => {
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUpload = jasmine
          .createSpy('forceUpload')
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

      // GHSA-9544-hjjr-fg8h: USE_LOCAL force-uploads, which refuses to send
      // plaintext when the key is missing. Route to the enter-password recovery
      // dialog instead of a dead-end error snack.
      it('should open the enter-password dialog (not an error snack) when USE_LOCAL hits a missing key', async () => {
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUpload = jasmine
          .createSpy('forceUpload')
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

      it('should return HANDLED_ERROR when forceDownload fails', async () => {
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_REMOTE'),
        } as any);

        mockSyncService.forceDownload = jasmine
          .createSpy('forceDownload')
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
        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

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

        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUpload = jasmine.createSpy('forceUpload').and.resolveTo();

        await service.sync();

        expect(mockUserInputWaitState.startWaiting).toHaveBeenCalledWith('data-conflict');
        expect(stopWaitingSpy).toHaveBeenCalled();
      });

      it('should call stopWaiting even when resolution fails', async () => {
        const stopWaitingSpy = jasmine.createSpy('stopWaiting');
        mockUserInputWaitState.startWaiting.and.returnValue(stopWaitingSpy);

        const conflictError = new LocalDataConflictError(2);
        mockSyncService.download.and.returnValue(Promise.reject(conflictError));

        mockMatDialog.open.and.returnValue({
          afterClosed: () => of('USE_LOCAL'),
        } as any);

        mockSyncService.forceUpload = jasmine
          .createSpy('forceUpload')
          .and.rejectWith(new Error('Upload failed'));

        await service.sync();

        // stopWaiting should be called even on error (finally block)
        expect(stopWaitingSpy).toHaveBeenCalled();
      });
    });

    it('should handle permission errors with appropriate message', async () => {
      mockSyncService.download.and.returnValue(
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
      mockSyncService.download.and.returnValue(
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

    it('should preserve a persistent recovery action when sync rethrows', async () => {
      mockSnackService.hasPendingPersistentAction.and.returnValue(true);
      mockSyncService.download.and.rejectWith(
        new Error('Interrupted rebuild could not resume'),
      );

      const result = await service.sync();

      expect(result).toBe('HANDLED_ERROR');
      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('ERROR');
      expect(mockSnackService.open).not.toHaveBeenCalled();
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

      mockSyncService.download.and.callFake(async () => {
        callOrder.push('sync-download-start');
        await syncPromise;
        callOrder.push('sync-download-end');
        return 0;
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

      expect(mockSyncService.download).not.toHaveBeenCalled();
      expect(mockSyncService.upload).not.toHaveBeenCalled();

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
          { provide: FieldSyncService, useValue: mockSyncService },
          { provide: WrappedProviderService, useValue: mockWrappedProvider },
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
          { provide: FieldSyncService, useValue: mockSyncService },
          { provide: WrappedProviderService, useValue: mockWrappedProvider },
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
});
