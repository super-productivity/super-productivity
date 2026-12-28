import {
  ComponentFixture,
  fakeAsync,
  flushMicrotasks,
  TestBed,
  tick,
} from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { FormlyModule } from '@ngx-formly/core';
import { of } from 'rxjs';
import { DialogSyncCfgComponent } from './dialog-sync-cfg.component';
import { SyncConfigService } from '../sync-config.service';
import { SyncWrapperService } from '../sync-wrapper.service';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { SyncConfig } from '../../../features/config/global-config.model';
import { SnackService } from '../../../core/snack/snack.service';
import { T } from '../../../t.const';
import { SyncLocalStateService } from '../../../op-log/sync/sync-local-state.service';
import { CertTrustService } from '../../../features/issue/cert-trust.service';

describe('DialogSyncCfgComponent', () => {
  let component: DialogSyncCfgComponent;
  let fixture: ComponentFixture<DialogSyncCfgComponent>;
  let mockDialogRef: jasmine.SpyObj<MatDialogRef<DialogSyncCfgComponent>>;
  let mockSyncConfigService: jasmine.SpyObj<SyncConfigService>;
  let mockSyncWrapperService: jasmine.SpyObj<SyncWrapperService>;
  let mockProviderManager: jasmine.SpyObj<SyncProviderManager>;
  let mockGlobalConfigService: jasmine.SpyObj<GlobalConfigService>;
  let mockSnackService: jasmine.SpyObj<SnackService>;
  let mockMatDialog: jasmine.SpyObj<MatDialog>;
  let mockSyncLocalStateService: jasmine.SpyObj<SyncLocalStateService>;
  let mockCertTrustService: jasmine.SpyObj<CertTrustService>;

  const baseSyncConfig: SyncConfig = {
    isEnabled: false,
    syncProvider: null,
    syncInterval: 300000,
    encryptKey: '',
    isEncryptionEnabled: false,
    localFileSync: {} as any,
    webDav: {} as any,
    nextcloud: {} as any,
    superSync: {} as any,
  } as SyncConfig;

  beforeEach(async () => {
    mockDialogRef = jasmine.createSpyObj('MatDialogRef', ['close']);
    mockSyncConfigService = jasmine.createSpyObj('SyncConfigService', [
      'updateSettingsFromForm',
    ]);
    (mockSyncConfigService as any).syncSettingsForm$ = of(baseSyncConfig);
    mockSyncConfigService.updateSettingsFromForm.and.resolveTo();

    mockSyncWrapperService = jasmine.createSpyObj('SyncWrapperService', [
      'configuredAuthForSyncProviderIfNecessary',
      'sync',
      'markPromptEncryptionAfterSetupSync',
      'forceUpload',
    ]);
    mockSyncWrapperService.sync.and.resolveTo();
    mockSyncLocalStateService = jasmine.createSpyObj('SyncLocalStateService', [
      'confirmOverwriteOfUndecryptableRemoteOps',
    ]);
    mockSyncLocalStateService.confirmOverwriteOfUndecryptableRemoteOps.and.returnValue(
      true,
    );

    mockProviderManager = jasmine.createSpyObj('SyncProviderManager', [
      'getProviderById',
      'notifyProviderTargetChanged',
    ]);

    mockGlobalConfigService = jasmine.createSpyObj('GlobalConfigService', [], {
      sync$: of(baseSyncConfig),
    });

    mockSnackService = jasmine.createSpyObj('SnackService', ['open']);
    mockCertTrustService = jasmine.createSpyObj('CertTrustService', ['setPendingConfig']);
    mockCertTrustService.setPendingConfig.and.resolveTo();
    mockMatDialog = jasmine.createSpyObj('MatDialog', ['open']);
    // Default: the file-based setup encryption dialog is dismissed/skipped.
    mockMatDialog.open.and.returnValue({
      afterClosed: () => of(undefined),
    } as any);

    TestBed.configureTestingModule({
      imports: [DialogSyncCfgComponent, FormlyModule.forRoot()],
      providers: [
        provideTranslateService(),
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: mockDialogRef },
        { provide: SyncConfigService, useValue: mockSyncConfigService },
        { provide: SyncWrapperService, useValue: mockSyncWrapperService },
        { provide: SyncProviderManager, useValue: mockProviderManager },
        { provide: GlobalConfigService, useValue: mockGlobalConfigService },
        { provide: SnackService, useValue: mockSnackService },
        { provide: MatDialog, useValue: mockMatDialog },
        { provide: SyncLocalStateService, useValue: mockSyncLocalStateService },
        { provide: CertTrustService, useValue: mockCertTrustService },
      ],
    });
    // Replace the Formly-based template with a minimal placeholder so we can
    // test the save() business logic without registering every Formly field type.
    TestBed.overrideComponent(DialogSyncCfgComponent, {
      set: { template: '' },
    });
    await TestBed.compileComponents();

    fixture = TestBed.createComponent(DialogSyncCfgComponent);
    component = fixture.componentInstance;
  });

  describe('save() — LocalFile pending folder commit (#9075)', () => {
    let commitSpy: jasmine.Spy;
    let originalEa: unknown;

    const setupSaveWithProvider = (providerId: SyncProviderId): void => {
      const providerStub = {
        id: providerId,
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
        privateCfg: { load: jasmine.createSpy('load').and.resolveTo(null) },
      };
      mockProviderManager.getProviderById.and.resolveTo(providerStub as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: true,
      });
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: providerId,
        isEnabled: true,
      };
    };

    beforeEach(() => {
      commitSpy = jasmine
        .createSpy('commitPickedDirectory')
        .and.resolveTo({ path: '/new-folder', isChanged: true });
      originalEa = (window as { ea?: unknown }).ea;
      (window as { ea?: unknown }).ea = {
        commitPickedDirectory: commitSpy,
        discardPickedDirectory: jasmine
          .createSpy('discardPickedDirectory')
          .and.resolveTo(),
      };
    });

    afterEach(() => {
      // window.ea is global — a leaked stub would flip other specs into
      // "Electron mode".
      (window as { ea?: unknown }).ea = originalEa;
    });

    it('commits the pending folder and asserts the target change on a real move', async () => {
      setupSaveWithProvider(SyncProviderId.LocalFile);

      await component.save();

      expect(commitSpy).toHaveBeenCalledTimes(1);
      expect(mockProviderManager.notifyProviderTargetChanged).toHaveBeenCalledTimes(1);
      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });

    it('does NOT wipe per-target state when re-picking the same folder or without a pick', async () => {
      setupSaveWithProvider(SyncProviderId.LocalFile);
      commitSpy.and.resolveTo({ path: '/same-folder', isChanged: false });
      await component.save();
      expect(mockProviderManager.notifyProviderTargetChanged).not.toHaveBeenCalled();

      // Routine save without a pick this session → main returns null.
      mockDialogRef.close.calls.reset();
      commitSpy.and.resolveTo(null);
      await component.save();
      expect(mockProviderManager.notifyProviderTargetChanged).not.toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });

    it('keeps the dialog open and saves nothing when the commit fails, then retries cleanly', async () => {
      // Folder deleted between pick and Save: the old target must stay live
      // and the user must get the chance to re-pick or cancel.
      setupSaveWithProvider(SyncProviderId.LocalFile);
      commitSpy.and.rejectWith(new Error('ENOENT'));

      await component.save();

      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ type: 'ERROR' }),
      );
      expect(mockSyncConfigService.updateSettingsFromForm).not.toHaveBeenCalled();
      expect(mockDialogRef.close).not.toHaveBeenCalled();

      // A second Save after the user re-picked must go through normally.
      commitSpy.and.resolveTo({ path: '/recovered', isChanged: true });
      await component.save();
      expect(mockProviderManager.notifyProviderTargetChanged).toHaveBeenCalledTimes(1);
      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalledTimes(1);
      expect(mockDialogRef.close).toHaveBeenCalled();
    });

    it('treats a safe Error VALUE from main as the failure path (IPC contract)', async () => {
      setupSaveWithProvider(SyncProviderId.LocalFile);
      commitSpy.and.resolveTo(new Error('COMMIT_PICKED_DIRECTORY failed: Error'));

      await component.save();

      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ type: 'ERROR' }),
      );
      expect(mockSyncConfigService.updateSettingsFromForm).not.toHaveBeenCalled();
      expect(mockDialogRef.close).not.toHaveBeenCalled();
    });

    it('does not commit when saving a different provider after a LocalFile pick', async () => {
      setupSaveWithProvider(SyncProviderId.WebDAV);

      await component.save();

      expect(commitSpy).not.toHaveBeenCalled();
      expect(mockProviderManager.notifyProviderTargetChanged).not.toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });

    it('is a no-op on platforms without a main-side pending slot (Android/web)', async () => {
      (window as { ea?: unknown }).ea = undefined;
      setupSaveWithProvider(SyncProviderId.LocalFile);

      await component.save();

      expect(mockProviderManager.notifyProviderTargetChanged).not.toHaveBeenCalled();
      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });

    it('discards the pending pick when the dialog is destroyed without a save', async () => {
      const discardSpy = (
        window as unknown as { ea: { discardPickedDirectory: jasmine.Spy } }
      ).ea.discardPickedDirectory;

      fixture.destroy();

      expect(discardSpy).toHaveBeenCalledTimes(1);
      expect(commitSpy).not.toHaveBeenCalled();
    });
  });

  describe('save() — auth cancelled (reproduces issue #7131)', () => {
    it('should NOT close dialog when Dropbox auth is cancelled and provider is not ready', async () => {
      const providerNeedingAuth = {
        id: SyncProviderId.Dropbox,
        getAuthHelper: () => Promise.resolve({} as any),
        isReady: jasmine.createSpy('isReady').and.resolveTo(false),
      };
      mockProviderManager.getProviderById.and.resolveTo(providerNeedingAuth as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      });

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.Dropbox,
        isEnabled: true,
      };

      await component.save();

      expect(mockDialogRef.close).not.toHaveBeenCalled();
    });

    it('should NOT save config when Dropbox auth is cancelled and provider is not ready', async () => {
      const providerNeedingAuth = {
        id: SyncProviderId.Dropbox,
        getAuthHelper: () => Promise.resolve({} as any),
        isReady: jasmine.createSpy('isReady').and.resolveTo(false),
      };
      mockProviderManager.getProviderById.and.resolveTo(providerNeedingAuth as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      });

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.Dropbox,
        isEnabled: true,
      };

      await component.save();

      expect(mockSyncConfigService.updateSettingsFromForm).not.toHaveBeenCalled();
    });

    it('should NOT trigger sync when auth is cancelled', async () => {
      const providerNeedingAuth = {
        id: SyncProviderId.Dropbox,
        getAuthHelper: () => Promise.resolve({} as any),
        isReady: jasmine.createSpy('isReady').and.resolveTo(false),
      };
      mockProviderManager.getProviderById.and.resolveTo(providerNeedingAuth as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      });

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.Dropbox,
        isEnabled: true,
      };

      await component.save();

      expect(mockSyncWrapperService.sync).not.toHaveBeenCalled();
    });
  });

  describe('save() — auth succeeds', () => {
    it('should close dialog and save config when Dropbox auth succeeds', async () => {
      const configuredProvider = {
        id: SyncProviderId.Dropbox,
        getAuthHelper: () => Promise.resolve({} as any),
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
      };
      mockProviderManager.getProviderById.and.resolveTo(configuredProvider as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: true,
      });

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.Dropbox,
        isEnabled: true,
      };

      await component.save();

      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });
  });

  describe('save() — SuperSync fresh-setup encryption prompt flag', () => {
    // navigator.onLine is false in the sandbox; pin it explicitly so the
    // online-gated sync branch runs deterministically regardless of environment.
    const setOnline = (isOnline: boolean): void => {
      spyOnProperty(navigator, 'onLine', 'get').and.returnValue(isOnline);
    };
    const forceOnline = (): void => setOnline(true);

    const superSyncProvider = {
      id: SyncProviderId.SuperSync,
      isReady: jasmine.createSpy('isReady').and.resolveTo(true),
    };

    it('flags the setup sync when SuperSync is enabled from a disabled state (fresh setup)', async () => {
      forceOnline();
      mockProviderManager.getProviderById.and.resolveTo(superSyncProvider as any);

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.SuperSync,
        isEnabled: true,
        _isInitialSetup: true,
      };

      await component.save();

      expect(
        mockSyncWrapperService.markPromptEncryptionAfterSetupSync,
      ).toHaveBeenCalledTimes(1);
    });

    it('arms the flag even when offline (setup sync runs once back online)', async () => {
      // Regression guard: the flag must be armed OUTSIDE the isOnline() gate, else
      // an offline SuperSync setup silently syncs unencrypted with no prompt later.
      setOnline(false);
      mockProviderManager.getProviderById.and.resolveTo(superSyncProvider as any);

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.SuperSync,
        isEnabled: true,
        _isInitialSetup: true,
      };

      await component.save();

      expect(
        mockSyncWrapperService.markPromptEncryptionAfterSetupSync,
      ).toHaveBeenCalledTimes(1);
      // Offline → no sync kicked off this session.
      expect(mockSyncWrapperService.sync).not.toHaveBeenCalled();
    });

    it('does NOT flag when re-saving an already-established SuperSync config', async () => {
      forceOnline();
      mockProviderManager.getProviderById.and.resolveTo(superSyncProvider as any);
      (component as any)._initialProviderId = SyncProviderId.SuperSync;

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.SuperSync,
        isEnabled: true,
        _isInitialSetup: false,
      };

      await component.save();

      expect(
        mockSyncWrapperService.markPromptEncryptionAfterSetupSync,
      ).not.toHaveBeenCalled();
    });

    it('flags setup sync when switching to an unconfigured SuperSync provider', async () => {
      forceOnline();
      mockProviderManager.getProviderById.and.resolveTo(superSyncProvider as any);
      (component as any)._initialProviderId = SyncProviderId.WebDAV;
      (component as any)._selectedProviderWasConfigured = false;
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.SuperSync,
        isEnabled: true,
        _isInitialSetup: false,
      };

      await component.save();

      expect(
        mockSyncWrapperService.markPromptEncryptionAfterSetupSync,
      ).toHaveBeenCalledTimes(1);
    });

    it('does NOT flag setup when returning to an already-configured SuperSync provider', async () => {
      forceOnline();
      mockProviderManager.getProviderById.and.resolveTo(superSyncProvider as any);
      (component as any)._initialProviderId = SyncProviderId.WebDAV;
      (component as any)._selectedProviderWasConfigured = true;
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.SuperSync,
        isEnabled: true,
        _isInitialSetup: false,
      };

      await component.save();

      expect(
        mockSyncWrapperService.markPromptEncryptionAfterSetupSync,
      ).not.toHaveBeenCalled();
    });
  });

  describe('save() — file-based pre-upload encryption (collect password)', () => {
    const setOnline = (isOnline: boolean): void => {
      spyOnProperty(navigator, 'onLine', 'get').and.returnValue(isOnline);
    };

    const mockDialogResult = (result: unknown): void => {
      mockMatDialog.open.and.returnValue({ afterClosed: () => of(result) } as any);
    };

    beforeEach(() => {
      mockProviderManager.getProviderById.and.resolveTo({
        id: SyncProviderId.WebDAV,
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
      } as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      } as any);
    });

    const setFreshWebdavCfg = (overrides: Partial<SyncConfig> = {}): void => {
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.WebDAV,
        isEnabled: true,
        isEncryptionEnabled: false,
        _isInitialSetup: true,
        ...overrides,
      };
    };

    const savedConfig = (): SyncConfig =>
      mockSyncConfigService.updateSettingsFromForm.calls.mostRecent()
        .args[0] as SyncConfig;

    it('persists the entered key + isEncryptionEnabled in the SAME config save (first sync encrypts)', async () => {
      setOnline(true);
      mockDialogResult({ success: true, password: 'hunter2-secret' });
      setFreshWebdavCfg();

      await component.save();

      expect(mockMatDialog.open).toHaveBeenCalledTimes(1);
      const cfg = savedConfig();
      expect(cfg.encryptKey).toBe('hunter2-secret');
      expect(cfg.isEncryptionEnabled).toBeTrue();
      // Normal setup sync still runs — encrypted via config, no separate upload.
      expect(mockSyncWrapperService.sync).toHaveBeenCalledOnceWith(true);
    });

    it('saves without encryption when the user skips the prompt', async () => {
      setOnline(true);
      mockDialogResult({ success: false });
      setFreshWebdavCfg();

      await component.save();

      expect(mockMatDialog.open).toHaveBeenCalledTimes(1);
      const cfg = savedConfig();
      expect(cfg.encryptKey).toBe('');
      expect(cfg.isEncryptionEnabled).toBeFalse();
      expect(mockSyncWrapperService.sync).toHaveBeenCalledOnceWith(true);
    });

    it('does NOT prompt when re-saving an already-configured provider (not a fresh setup)', async () => {
      setOnline(true);
      mockDialogResult({ success: true, password: 'unused' });
      (component as any)._initialProviderId = SyncProviderId.WebDAV;
      setFreshWebdavCfg({ _isInitialSetup: false } as any);

      await component.save();

      expect(mockMatDialog.open).not.toHaveBeenCalled();
      expect(savedConfig().isEncryptionEnabled).toBeFalse();
    });

    it('offers encryption setup when switching to an unconfigured WebDAV provider', async () => {
      setOnline(true);
      mockDialogResult({ success: true, password: 'provider-switch-password' });
      (component as any)._initialProviderId = SyncProviderId.SuperSync;
      (component as any)._selectedProviderWasConfigured = false;
      setFreshWebdavCfg({ _isInitialSetup: false } as any);

      await component.save();

      expect(mockMatDialog.open).toHaveBeenCalledTimes(1);
      expect(savedConfig().encryptKey).toBe('provider-switch-password');
      expect(savedConfig().isEncryptionEnabled).toBeTrue();
    });

    it('does NOT offer a new key when returning to a configured WebDAV provider', async () => {
      setOnline(true);
      mockDialogResult({ success: true, password: 'incompatible-new-password' });
      (component as any)._initialProviderId = SyncProviderId.SuperSync;
      (component as any)._selectedProviderWasConfigured = true;
      setFreshWebdavCfg({ _isInitialSetup: false } as any);

      await component.save();

      expect(mockMatDialog.open).not.toHaveBeenCalled();
      expect(savedConfig().encryptKey).toBe('');
      expect(savedConfig().isEncryptionEnabled).toBeFalse();
    });

    it('does NOT prompt when encryption is already enabled', async () => {
      setOnline(true);
      mockDialogResult({ success: true, password: 'unused' });
      mockProviderManager.getProviderById.and.resolveTo({
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.resolveTo({
            encryptKey: 'stored-webdav-key',
            isEncryptionEnabled: true,
          }),
        },
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
      } as any);
      setFreshWebdavCfg({ isEncryptionEnabled: true });

      await component.save();

      expect(mockMatDialog.open).not.toHaveBeenCalled();
      expect(savedConfig().encryptKey).toBe('stored-webdav-key');
      expect(savedConfig().isEncryptionEnabled).toBeTrue();
    });

    it('does NOT prompt for a non-file-based provider (SuperSync)', async () => {
      setOnline(true);
      mockDialogResult({ success: true, password: 'unused' });
      mockProviderManager.getProviderById.and.resolveTo({
        id: SyncProviderId.SuperSync,
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
      } as any);
      setFreshWebdavCfg({ syncProvider: SyncProviderId.SuperSync });

      await component.save();

      expect(mockMatDialog.open).not.toHaveBeenCalled();
      // SuperSync keeps its separate post-setup prompt path.
      expect(
        mockSyncWrapperService.markPromptEncryptionAfterSetupSync,
      ).toHaveBeenCalledTimes(1);
    });

    it('offers the prompt even offline (key is config, applied on the next sync)', async () => {
      setOnline(false);
      mockDialogResult({ success: true, password: 'offline-pw' });
      setFreshWebdavCfg();

      await component.save();

      expect(mockMatDialog.open).toHaveBeenCalledTimes(1);
      const cfg = savedConfig();
      expect(cfg.encryptKey).toBe('offline-pw');
      expect(cfg.isEncryptionEnabled).toBeTrue();
      // Offline → no immediate sync, but encryption is already persisted.
      expect(mockSyncWrapperService.sync).not.toHaveBeenCalled();
    });
  });

  describe('save() — provider without auth requirement', () => {
    it('should close dialog and save config for WebDAV (no getAuthHelper)', async () => {
      const webdavProvider = {
        id: SyncProviderId.WebDAV,
        // no getAuthHelper
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
      };
      mockProviderManager.getProviderById.and.resolveTo(webdavProvider as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      });

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.WebDAV,
        isEnabled: true,
      };

      await component.save();

      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });
  });

  describe('provider changes', () => {
    it('clears the previous provider encryption when the new provider has none', fakeAsync(() => {
      const syncProviderControl = new FormControl<SyncProviderId | null>(null);
      component.form = new FormGroup({
        syncProvider: syncProviderControl,
      }) as unknown as typeof component.form;
      mockProviderManager.getProviderById.and.resolveTo({
        privateCfg: {
          load: jasmine.createSpy('load').and.resolveTo(null),
        },
      } as any);
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.SuperSync,
        encryptKey: 'super-sync-secret',
        isEncryptionEnabled: true,
      };

      component.ngAfterViewInit();
      tick();
      syncProviderControl.setValue(SyncProviderId.WebDAV);
      flushMicrotasks();

      expect((component as any)._tmpUpdatedCfg.encryptKey).toBe('');
      expect((component as any)._tmpUpdatedCfg.isEncryptionEnabled).toBeFalse();
    }));

    it('records the provider active when the dialog opens', () => {
      fixture.destroy();
      (mockSyncConfigService as any).syncSettingsForm$ = of({
        ...baseSyncConfig,
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
      });

      fixture = TestBed.createComponent(DialogSyncCfgComponent);
      component = fixture.componentInstance;

      expect((component as any)._tmpUpdatedCfg._activeProviderId).toBe(
        SyncProviderId.WebDAV,
      );
    });

    it('waits for the selected provider config before saving', fakeAsync(() => {
      let resolvePrivateCfg: (value: null) => void = () => undefined;
      const privateCfgPromise = new Promise<null>((resolve) => {
        resolvePrivateCfg = resolve;
      });
      const syncProviderControl = new FormControl<SyncProviderId | null>(null);
      component.form = new FormGroup({
        syncProvider: syncProviderControl,
        encryptKey: new FormControl('stale-super-sync-key'),
        isEncryptionEnabled: new FormControl(true),
      }) as unknown as typeof component.form;
      mockProviderManager.getProviderById.and.resolveTo({
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(privateCfgPromise),
        },
      } as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      });
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        encryptKey: 'stale-super-sync-key',
        isEncryptionEnabled: true,
      };
      // The setup-encryption dialog is lazy-loaded with a native import(),
      // which fakeAsync cannot flush; skipping it is not what this test covers.
      spyOn(component as any, '_collectFileBasedSetupEncryptionKey').and.resolveTo(null);

      component.ngAfterViewInit();
      tick();
      syncProviderControl.setValue(SyncProviderId.WebDAV);
      void component.save();
      flushMicrotasks();

      expect(mockSyncConfigService.updateSettingsFromForm).not.toHaveBeenCalled();

      resolvePrivateCfg(null);
      flushMicrotasks();

      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalled();
      expect(
        (
          mockSyncConfigService.updateSettingsFromForm.calls.mostRecent()
            .args[0] as SyncConfig
        ).encryptKey,
      ).toBe('');
      expect(
        (
          mockSyncConfigService.updateSettingsFromForm.calls.mostRecent()
            .args[0] as SyncConfig
        ).isEncryptionEnabled,
      ).toBeFalse();
    }));

    it('ignores an older provider load that resolves after the current one', fakeAsync(() => {
      let resolveWebDav: (value: { encryptKey: string }) => void = () => undefined;
      let resolveSuperSync: (value: {
        encryptKey: string;
        isEncryptionEnabled: boolean;
      }) => void = () => undefined;
      const webDavCfg = new Promise<{ encryptKey: string }>((resolve) => {
        resolveWebDav = resolve;
      });
      const superSyncCfg = new Promise<{
        encryptKey: string;
        isEncryptionEnabled: boolean;
      }>((resolve) => {
        resolveSuperSync = resolve;
      });
      const syncProviderControl = new FormControl<SyncProviderId | null>(null);
      component.form = new FormGroup({
        syncProvider: syncProviderControl,
      }) as unknown as typeof component.form;
      mockProviderManager.getProviderById.and.callFake(
        async (providerId) =>
          ({
            privateCfg: {
              load: jasmine
                .createSpy('load')
                .and.returnValue(
                  providerId === SyncProviderId.WebDAV ? webDavCfg : superSyncCfg,
                ),
            },
          }) as any,
      );

      component.ngAfterViewInit();
      tick();
      syncProviderControl.setValue(SyncProviderId.WebDAV);
      syncProviderControl.setValue(SyncProviderId.SuperSync);
      flushMicrotasks();

      resolveSuperSync({
        encryptKey: 'current-super-sync-key',
        isEncryptionEnabled: true,
      });
      flushMicrotasks();
      resolveWebDav({ encryptKey: 'stale-webdav-key' });
      flushMicrotasks();

      expect((component as any)._tmpUpdatedCfg.syncProvider).toBe(
        SyncProviderId.SuperSync,
      );
      expect((component as any)._tmpUpdatedCfg.encryptKey).toBe('current-super-sync-key');
      expect((component as any)._tmpUpdatedCfg.isEncryptionEnabled).toBeTrue();
    }));
  });

  describe('Nextcloud connection test', () => {
    it('uses loginName for auth while preserving file username in the DAV URL', async () => {
      const testWebDavConnection = jasmine
        .createSpy('_testWebDavConnection')
        .and.resolveTo();
      (component as any)._testWebDavConnection = testWebDavConnection;

      await (component as any)._testNextcloudConnection({
        serverUrl: 'https://cloud.example.com',
        loginName: 'alice@example.com',
        userName: 'alice',
        password: 'app-password',
        syncFolderPath: 'super-productivity',
      });

      expect(testWebDavConnection).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({
          baseUrl: 'https://cloud.example.com/remote.php/dav/files/alice/',
          userName: 'alice@example.com',
          password: 'app-password',
          syncFolderPath: 'super-productivity',
        }),
        // The Nextcloud-specific 404 hint message — surfaced only when the
        // base-root probe 404s (auth ok, wrong DAV user id). See issue #7617.
        T.F.SYNC.FORM.NEXTCLOUD.S_TEST_FAIL_USER_NOT_FOUND,
      );
    });

    it('shows the Nextcloud user-not-found hint on a 404, generic failure otherwise', async () => {
      const webDavCfg = {
        baseUrl: 'https://cloud.example.com/remote.php/dav/files/alice/',
        userName: 'alice',
        password: 'app-password',
        syncFolderPath: 'super-productivity',
      } as any;

      // 404: auth succeeded but the DAV path /files/<userName>/ is wrong.
      mockSnackService.open.calls.reset();
      await (component as any)._reportWebdavTestResult(
        { success: false, errorCode: 404, fullUrl: webDavCfg.baseUrl, error: 'x' },
        T.F.SYNC.FORM.NEXTCLOUD.S_TEST_FAIL_USER_NOT_FOUND,
      );
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.FORM.NEXTCLOUD.S_TEST_FAIL_USER_NOT_FOUND,
        }),
      );

      // non-404 falls back to the generic message even with a hint provided.
      mockSnackService.open.calls.reset();
      await (component as any)._reportWebdavTestResult(
        { success: false, errorCode: 401, fullUrl: webDavCfg.baseUrl, error: 'auth' },
        T.F.SYNC.FORM.NEXTCLOUD.S_TEST_FAIL_USER_NOT_FOUND,
      );
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.SYNC.FORM.WEB_DAV.S_TEST_FAIL }),
      );
    });
  });

  describe('certificate trust for the config under test (#11097)', () => {
    it('trusts the unsaved WebDAV config before testing it, until the dialog closes', async () => {
      // Never resolves, so no request goes out in this test.
      mockCertTrustService.setPendingConfig.and.returnValue(new Promise(() => {}));
      const cfg = {
        baseUrl: 'https://nas.lan/dav',
        userName: 'u',
        password: 'p',
        syncFolderPath: '/sp',
      };

      void (component as any)._testWebDavConnection(cfg);
      expect(mockCertTrustService.setPendingConfig).toHaveBeenCalledWith(component, cfg);

      fixture.destroy();
      expect(mockCertTrustService.setPendingConfig).toHaveBeenCalledWith(component, null);
    });
  });

  describe('Nextcloud detect user ID (#7617)', () => {
    it('asks for the login/password before calling the server', async () => {
      await (component as any)._detectNextcloudUserId({
        serverUrl: '',
        loginName: '',
        userName: '',
        password: '',
      });
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.SYNC.FORM.NEXTCLOUD.S_DETECT_USER_ID_NEED_LOGIN,
        }),
      );
    });

    const buildNextcloudForm = (userName: string, loginName: string): void => {
      component.form = new FormGroup({
        nextcloud: new FormGroup({
          userName: new FormControl(userName),
          loginName: new FormControl(loginName),
        }),
      }) as any;
    };
    const valueOf = (key: string): unknown =>
      (component.form.get(`nextcloud.${key}`) as FormControl | null)?.value;

    it('fills the Username field with the detected user ID and confirms', () => {
      buildNextcloudForm('janedoe', 'jane@example.com');

      (component as any)._applyDetectedUserIdResult({ success: true, userId: 'janedoe' });

      expect(valueOf('userName')).toBe('janedoe');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'SUCCESS',
          msg: T.F.SYNC.FORM.NEXTCLOUD.S_DETECT_USER_ID_SUCCESS,
          translateParams: { userId: 'janedoe' },
        }),
      );
    });

    it('preserves the typed login: moves it to Login name when Login name was empty', () => {
      // User put their email in "Username" (which authenticated) and left
      // "Login name" empty — keep the email as login so auth still works.
      buildNextcloudForm('jane@example.com', '');

      (component as any)._applyDetectedUserIdResult({ success: true, userId: 'janedoe' });

      expect(valueOf('userName')).toBe('janedoe');
      expect(valueOf('loginName')).toBe('jane@example.com');
    });

    it('does not overwrite an existing Login name', () => {
      buildNextcloudForm('', 'jane@example.com');

      (component as any)._applyDetectedUserIdResult({ success: true, userId: 'janedoe' });

      expect(valueOf('userName')).toBe('janedoe');
      expect(valueOf('loginName')).toBe('jane@example.com');
    });

    it('leaves Login name empty when Username already equals the detected ID', () => {
      buildNextcloudForm('janedoe', '');

      (component as any)._applyDetectedUserIdResult({ success: true, userId: 'janedoe' });

      expect(valueOf('userName')).toBe('janedoe');
      expect(valueOf('loginName')).toBe('');
    });

    it('surfaces the failure message (e.g. a 401) without touching the form', () => {
      component.form = new FormGroup({
        nextcloud: new FormGroup({ userName: new FormControl('keep-me') }),
      }) as any;

      (component as any)._applyDetectedUserIdResult({
        success: false,
        error: 'Authentication failed (HTTP 401).',
      });

      expect(
        (component.form.get('nextcloud.userName') as FormControl | null)?.value,
      ).toBe('keep-me');
      expect(mockSnackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: 'ERROR',
          msg: T.F.SYNC.FORM.NEXTCLOUD.S_DETECT_USER_ID_FAIL,
          translateParams: { error: 'Authentication failed (HTTP 401).' },
        }),
      );
    });
  });

  describe('save() — already configured provider', () => {
    it('should close dialog when Dropbox is already configured (wasConfigured=false, isReady=true)', async () => {
      const alreadyConfigured = {
        id: SyncProviderId.Dropbox,
        getAuthHelper: () => Promise.resolve({} as any),
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
      };
      mockProviderManager.getProviderById.and.resolveTo(alreadyConfigured as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        wasConfigured: false,
      });

      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.Dropbox,
        isEnabled: true,
      };

      await component.save();

      expect(mockSyncConfigService.updateSettingsFromForm).toHaveBeenCalled();
      expect(mockDialogRef.close).toHaveBeenCalled();
    });
  });

  describe('save() — OneDrive pre-auth cfg write (Task 2 target isolation)', () => {
    const storedCfg = {
      clientId: 'cid',
      tenantId: 'common',
      syncFolderPath: 'Super Productivity',
      accessToken: 'at',
      refreshToken: 'rt',
      tokenExpiresAt: 1,
      accountId: 'acc',
    };
    let setComplete: jasmine.Spy;

    const arrangeOneDrive = (
      formOneDriveCfg: Record<string, unknown>,
      existingCfg: typeof storedCfg | null = storedCfg,
    ): void => {
      setComplete = jasmine.createSpy('setComplete').and.resolveTo(undefined);
      mockProviderManager.getProviderById.and.resolveTo({
        id: SyncProviderId.OneDrive,
        isReady: jasmine.createSpy('isReady').and.resolveTo(true),
        privateCfg: {
          load: jasmine
            .createSpy('load')
            .and.resolveTo(existingCfg && { ...existingCfg }),
          setComplete,
        },
      } as any);
      mockSyncWrapperService.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
        isSuccess: true,
      } as any);
      (component as any)._tmpUpdatedCfg = {
        ...(component as any)._tmpUpdatedCfg,
        syncProvider: SyncProviderId.OneDrive,
        isEnabled: true,
        oneDrive: formOneDriveCfg,
      };
    };

    it('signals a target change when the sync folder moves', async () => {
      // This write bypasses setProviderConfig(), so by the time the save's later
      // setProviderConfig runs, load() already returns the NEW folder and its
      // diff is a no-op. Without the explicit signal the previous folder's seq
      // cursor/revs/clocks stay keyed under 'OneDrive' and get reused against the
      // new folder — the cross-target data loss Task 2 exists to prevent.
      arrangeOneDrive({ ...storedCfg, syncFolderPath: 'Elsewhere' });

      await component.save();

      expect(setComplete).toHaveBeenCalled();
      expect(mockProviderManager.notifyProviderTargetChanged).toHaveBeenCalledTimes(1);
    });

    it('does NOT signal a target change when nothing moved', async () => {
      // This runs on EVERY OneDrive save. Signalling unconditionally would wipe
      // the seq cursor and dead-end the next sync in a spurious conflict dialog.
      arrangeOneDrive({ ...storedCfg });

      await component.save();

      expect(setComplete).toHaveBeenCalledWith(
        jasmine.objectContaining({ accountId: 'acc' }),
      );
      expect(mockProviderManager.notifyProviderTargetChanged).not.toHaveBeenCalled();
    });

    it('uses the common tenant when a new setup leaves Tenant ID empty', async () => {
      arrangeOneDrive({ clientId: 'cid', tenantId: '' }, null);

      await component.save();

      expect(setComplete).toHaveBeenCalledWith(
        jasmine.objectContaining({ clientId: 'cid', tenantId: 'common' }),
      );
    });

    it('keeps the tokens when an emptied Tenant ID still means common', async () => {
      arrangeOneDrive({ ...storedCfg, tenantId: '' });

      await component.save();

      expect(setComplete).toHaveBeenCalledWith(
        jasmine.objectContaining({ tenantId: 'common', refreshToken: 'rt' }),
      );
    });

    it('drops the account with the tokens when the app registration changes', async () => {
      arrangeOneDrive({ ...storedCfg, clientId: 'other' });

      await component.save();

      expect(setComplete).toHaveBeenCalledWith(
        jasmine.objectContaining({ refreshToken: '', accountId: undefined }),
      );
    });
  });

  // #9256: Force Overwrite's clean slate deletes remote ops this device could
  // not decrypt, and a device holding a kept prefix counts as synced.
  describe('forceOverwrite() undecryptable remote ops guard', () => {
    it('does not force upload when the user declines the warning', () => {
      mockSyncLocalStateService.confirmOverwriteOfUndecryptableRemoteOps.and.returnValue(
        false,
      );

      component.forceOverwrite();

      expect(mockSyncWrapperService.forceUpload).not.toHaveBeenCalled();
    });

    it('force uploads when nothing is at stake or the user confirms', () => {
      component.forceOverwrite();

      expect(
        mockSyncLocalStateService.confirmOverwriteOfUndecryptableRemoteOps,
      ).toHaveBeenCalled();
      expect(mockSyncWrapperService.forceUpload).toHaveBeenCalled();
    });
  });
});
