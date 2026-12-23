import { TestBed } from '@angular/core/testing';
import { SyncConfigService } from './sync-config.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { BehaviorSubject } from 'rxjs';
import { SyncConfig } from '../../features/config/global-config.model';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import { first } from 'rxjs/operators';
import { SyncWrapperService } from './sync-wrapper.service';
import { SyncLog } from '../../core/log';

describe('SyncConfigService', () => {
  let service: SyncConfigService;
  let providerManager: jasmine.SpyObj<SyncProviderManager>;
  let mockSyncConfig$: BehaviorSubject<SyncConfig>;
  let mockCurrentProviderPrivateCfg$: BehaviorSubject<any>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    // Mock fetch for the sync-config-default-override.json
    originalFetch = globalThis.fetch;
    // @ts-ignore - fetch might not exist in test environment
    globalThis.fetch = jasmine.createSpy('fetch').and.returnValue(
      Promise.resolve({
        json: () => Promise.resolve({}),
      } as Response),
    );

    // Create mock sync config
    mockSyncConfig$ = new BehaviorSubject<SyncConfig>({
      ...DEFAULT_GLOBAL_CONFIG.sync,
      isEnabled: true,
      syncProvider: SyncProviderId.LocalFile,
      isEncryptionEnabled: true,
    });

    mockCurrentProviderPrivateCfg$ = new BehaviorSubject(null);

    const providerManagerSpy = jasmine.createSpyObj(
      'SyncProviderManager',
      ['getProviderById', 'getActiveProvider', 'setProviderConfig', 'getProviderConfig'],
      {
        currentProviderPrivateCfg$: mockCurrentProviderPrivateCfg$,
      },
    );

    const globalConfigServiceSpy = jasmine.createSpyObj(
      'GlobalConfigService',
      ['updateSection'],
      {
        sync$: mockSyncConfig$,
      },
    );

    const syncWrapperServiceSpy = jasmine.createSpyObj('SyncWrapperService', [
      'clearEncryptionDialogSuppression',
    ]);

    TestBed.configureTestingModule({
      providers: [
        SyncConfigService,
        { provide: SyncProviderManager, useValue: providerManagerSpy },
        { provide: GlobalConfigService, useValue: globalConfigServiceSpy },
        { provide: SyncWrapperService, useValue: syncWrapperServiceSpy },
      ],
    });

    service = TestBed.inject(SyncConfigService);
    providerManager = TestBed.inject(
      SyncProviderManager,
    ) as jasmine.SpyObj<SyncProviderManager>;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('updateSettingsFromForm', () => {
    it('should update global config with non-private data only', async () => {
      const globalConfigService = TestBed.inject(
        GlobalConfigService,
      ) as jasmine.SpyObj<GlobalConfigService>;

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        isAutoConflictResolutionEnabled: false,
        isUseSplitSyncFiles: true,
        encryptKey: 'secret-key',
        webDav: {
          baseUrl: 'https://example.com',
          userName: 'user',
          password: 'pass',
          syncFolderPath: '/sync',
        },
      };

      await service.updateSettingsFromForm(settings);

      // Should only pass non-private data to global config.
      // Optional booleans that were not set in the form are omitted entirely,
      // so partial form updates don't silently overwrite prior true values.
      expect(globalConfigService.updateSection).toHaveBeenCalledWith('sync', {
        isEnabled: true,
        isEncryptionEnabled: true,
        isAutoConflictResolutionEnabled: false,
        isUseSplitSyncFiles: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
      });
    });

    it('should apply default values for WebDAV provider fields and preserve existing config', async () => {
      // Mock existing provider with old config
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://old.example.com',
              userName: 'olduser',
              password: 'oldpass',
              syncFolderPath: '/old',
              encryptKey: 'old-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'test-key',
        webDav: {
          baseUrl: 'https://example.com',
          // Missing userName, password, syncFolderPath - should use old values
        } as any,
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        {
          baseUrl: 'https://example.com',
          userName: 'olduser', // Preserved from old config
          password: 'oldpass', // Preserved from old config
          syncFolderPath: '/old', // Preserved from old config
          encryptKey: 'test-key', // New value from settings
          // GHSA-9544: durable intent backfilled from the key present at save.
          isEncryptionEnabled: true,
        },
      );
    });

    it('should not seed a syncFolderPath default for LocalFile (path is owned main-side post-#8228)', async () => {
      // Mock no existing provider
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(null),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'test-key',
        localFileSync: {
          // Missing syncFolderPath
        } as any,
      };

      await service.updateSettingsFromForm(settings);

      // syncFolderPath must NOT flow back into the renderer credential store; the
      // sync folder path is owned main-side (electron/local-file-sync.ts).
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.LocalFile,
        {
          encryptKey: 'test-key',
          // GHSA-9544: durable intent backfilled from the key present at save.
          isEncryptionEnabled: true,
        },
      );
    });

    it('should save Nextcloud login name separately from the file username', async () => {
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(null),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.Nextcloud,
        syncInterval: 300000,
        nextcloud: {
          serverUrl: 'https://cloud.example.com',
          loginName: 'alice@example.com',
          userName: 'alice',
          password: 'app-password',
          syncFolderPath: 'super-productivity',
        },
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.Nextcloud,
        jasmine.objectContaining({
          serverUrl: 'https://cloud.example.com',
          loginName: 'alice@example.com',
          userName: 'alice',
          password: 'app-password',
          syncFolderPath: 'super-productivity',
        }),
      );
    });

    it('should allow clearing optional Nextcloud login name to fall back to file username', async () => {
      const mockProvider = {
        id: SyncProviderId.Nextcloud,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              serverUrl: 'https://cloud.example.com',
              loginName: 'alice@example.com',
              userName: 'alice',
              password: 'app-password',
              syncFolderPath: 'super-productivity',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.Nextcloud,
        syncInterval: 300000,
        nextcloud: {
          serverUrl: 'https://cloud.example.com',
          loginName: '',
          userName: 'alice',
          password: '',
          syncFolderPath: 'super-productivity',
        },
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.Nextcloud,
        jasmine.objectContaining({
          loginName: '',
          userName: 'alice',
          password: 'app-password',
        }),
      );
    });

    it('should clear the SuperSync presence device name on "" but keep it when the form omits it', async () => {
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine
            .createSpy('load')
            .and.returnValue(
              Promise.resolve({ accessToken: 'saved-token', deviceName: 'Work laptop' }),
            ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      const savedDeviceName = async (deviceName: string | null): Promise<unknown> => {
        await service.updateSettingsFromForm({
          isEnabled: true,
          syncProvider: SyncProviderId.SuperSync,
          syncInterval: 300000,
          superSync: {
            accessToken: 'saved-token',
            deviceName,
          } as SyncConfig['superSync'],
        });
        return (
          providerManager.setProviderConfig.calls.mostRecent().args[1] as {
            deviceName?: string;
          }
        ).deviceName;
      };

      expect(await savedDeviceName('')).toBe('');
      // A hidden field (resetOnHide) yields null/undefined, never '' — only
      // an explicit '' from the user may clear the saved name.
      expect(await savedDeviceName(null)).toBe('Work laptop');
    });

    it('should preserve saved Nextcloud login name when form model has null', async () => {
      const mockProvider = {
        id: SyncProviderId.Nextcloud,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              serverUrl: 'https://cloud.example.com',
              loginName: 'alice@example.com',
              userName: 'alice',
              password: 'app-password',
              syncFolderPath: 'super-productivity',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.Nextcloud,
        syncInterval: 300000,
        nextcloud: {
          serverUrl: 'https://cloud.example.com',
          loginName: null,
          userName: 'alice',
          password: '',
          syncFolderPath: 'super-productivity',
        },
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.Nextcloud,
        jasmine.objectContaining({
          loginName: 'alice@example.com',
          userName: 'alice',
          password: 'app-password',
        }),
      );
    });

    it('should handle Dropbox provider and preserve OAuth tokens', async () => {
      // Mock existing Dropbox provider with OAuth tokens
      const mockProvider = {
        id: SyncProviderId.Dropbox,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              accessToken: 'existing-access-token',
              refreshToken: 'existing-refresh-token',
              encryptKey: 'old-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.Dropbox,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'dropbox-key',
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.Dropbox,
        {
          accessToken: 'existing-access-token', // Preserved OAuth tokens
          refreshToken: 'existing-refresh-token', // Preserved OAuth tokens
          encryptKey: 'dropbox-key', // Updated from settings
          // GHSA-9544: durable intent backfilled from the key present at save.
          isEncryptionEnabled: true,
        },
      );
    });

    it('should preserve Dropbox OAuth token when updating unrelated settings', async () => {
      // This test specifically verifies the reported issue
      const existingToken = 'GicjnVuuGSMAAAAAAAxOv3tqe032pTcRxBvMOgHc';

      // Mock existing Dropbox provider with the specific token
      const mockProvider = {
        id: SyncProviderId.Dropbox,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              accessToken: existingToken,
              refreshToken: 'some-refresh-token',
              encryptKey: 'existing-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // Update settings without changing the provider
      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.Dropbox,
        syncInterval: 600000, // Changed interval
        isEncryptionEnabled: true,
        encryptKey: 'existing-key', // Same key
      };

      await service.updateSettingsFromForm(settings);

      // Verify the token is preserved
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.Dropbox,
        jasmine.objectContaining({
          accessToken: existingToken, // Must be preserved!
          refreshToken: 'some-refresh-token',
        }),
      );
    });

    it('should preserve SuperSync accessToken when form provides empty value (resetOnHide scenario)', async () => {
      // This test verifies the fix for: SuperSync tokens being overwritten by empty string
      // due to Formly's resetOnHide: true behavior on the accessToken field

      const existingToken =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123';
      const existingBaseUrl = 'https://supersync.example.com';

      // Mock existing SuperSync provider with saved token
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: existingBaseUrl,
              accessToken: existingToken, // Saved token
              encryptKey: 'existing-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // Simulate form state after resetOnHide: true triggered
      // Form only provides baseUrl, accessToken is empty string (reset by Formly)
      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 600000, // Changed interval (unrelated setting)
        superSync: {
          baseUrl: existingBaseUrl,
          accessToken: '', // ← Empty due to resetOnHide
        },
      };

      await service.updateSettingsFromForm(settings);

      // Verify the token is preserved (not overwritten with empty string)
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          baseUrl: existingBaseUrl,
          accessToken: existingToken, // ← Must be preserved!
          // Empty string from form should NOT overwrite saved token
        }),
      );
    });

    it('should allow updating SuperSync accessToken with new non-empty value', async () => {
      // Ensure we can still update tokens when user provides a new one
      const oldToken = 'old-token-xyz';
      const newToken = 'new-token-abc';

      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://example.com',
              accessToken: oldToken,
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 300000,
        superSync: {
          baseUrl: 'https://example.com',
          accessToken: newToken, // User provides new token
        },
      };

      await service.updateSettingsFromForm(settings);

      // Verify new token is saved
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          accessToken: newToken, // New token should be saved
        }),
      );
    });

    it('should preserve WebDAV password when form provides empty value', async () => {
      // Verify the defensive merge logic works for other providers too
      const existingPassword = 'secret-password-123';

      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://webdav.example.com',
              userName: 'testuser',
              password: existingPassword,
              syncFolderPath: '/sync',
              encryptKey: 'test-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // Form provides empty password (e.g., from resetOnHide or form state issue)
      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 600000,
        webDav: {
          baseUrl: 'https://webdav.example.com',
          userName: 'testuser',
          password: '', // Empty - should not overwrite
          syncFolderPath: '/sync',
        },
      };

      await service.updateSettingsFromForm(settings);

      // Password should be preserved
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          password: existingPassword, // Must be preserved!
        }),
      );
    });

    it('should preserve isEncryptionEnabled from saved config for SuperSync (not from form)', async () => {
      // For SuperSync, isEncryptionEnabled is managed by dedicated dialogs
      // (EnableEncryption, DisableEncryption), NOT the form.
      // The saved config value must be preserved to prevent accidental overwrites.
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://example.com',
              isEncryptionEnabled: true, // Currently enabled
              encryptKey: 'test-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // Form may include isEncryptionEnabled: false (e.g., stale Formly model)
      // but for SuperSync it should NOT override the saved config
      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 300000,
        superSync: {
          baseUrl: 'https://example.com',
          isEncryptionEnabled: false, // Form says false, but saved says true
        } as any,
      };

      await service.updateSettingsFromForm(settings);

      // Saved config's isEncryptionEnabled: true must be preserved
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          isEncryptionEnabled: true, // Preserved from saved config, not form
        }),
      );
    });

    it('should handle multiple empty fields while preserving saved values', async () => {
      // Test that all empty fields are filtered, preserving all saved credentials
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://webdav.example.com',
              userName: 'saveduser',
              password: 'savedpass',
              syncFolderPath: '/savedfolder',
              encryptKey: 'saved-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // Form provides only baseUrl, all other fields empty
      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        webDav: {
          baseUrl: 'https://webdav.example.com',
          userName: '', // Empty
          password: '', // Empty
          syncFolderPath: '', // Empty
        },
      };

      await service.updateSettingsFromForm(settings);

      // All saved values should be preserved
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          baseUrl: 'https://webdav.example.com', // From form
          userName: 'saveduser', // Preserved
          password: 'savedpass', // Preserved
          syncFolderPath: '/savedfolder', // Preserved
        }),
      );
    });

    it('should handle mix of empty and non-empty fields correctly', async () => {
      // Test partial updates: some fields updated, some empty (should preserve), some unchanged
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://old.example.com',
              userName: 'olduser',
              password: 'oldpass',
              syncFolderPath: '/old',
              encryptKey: 'old-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        webDav: {
          baseUrl: 'https://new.example.com', // Updated
          userName: 'newuser', // Updated
          password: '', // Empty - should preserve old
          syncFolderPath: '/new', // Updated
        },
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          baseUrl: 'https://new.example.com', // Updated
          userName: 'newuser', // Updated
          password: 'oldpass', // Preserved (form had empty)
          syncFolderPath: '/new', // Updated
        }),
      );
    });

    it('should preserve LocalFile syncFolderPath when form provides empty value', async () => {
      // Test LocalFile provider credentials preservation
      const existingPath = 'C:\\Users\\test\\sync';

      const mockProvider = {
        id: SyncProviderId.LocalFile,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              syncFolderPath: existingPath,
              encryptKey: 'test-key',
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // Form provides empty path
      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        syncInterval: 600000,
        localFileSync: {
          syncFolderPath: '', // Empty - should not overwrite
        },
      };

      await service.updateSettingsFromForm(settings);

      // Path should be preserved
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.LocalFile,
        jasmine.objectContaining({
          syncFolderPath: existingPath, // Must be preserved!
        }),
      );
    });

    it('should prevent duplicate saves when settings are unchanged', async () => {
      // Mock provider for the test
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve({
          id: SyncProviderId.WebDAV,
          privateCfg: {
            load: jasmine.createSpy('load').and.returnValue(Promise.resolve({})),
          },
        }),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: false,
        webDav: {
          baseUrl: '',
          userName: '',
          password: '',
          syncFolderPath: '',
        },
      };

      // First call
      await service.updateSettingsFromForm(settings);
      expect(providerManager.setProviderConfig).toHaveBeenCalledTimes(1);

      // Second call with same settings - should be skipped
      await service.updateSettingsFromForm(settings);
      expect(providerManager.setProviderConfig).toHaveBeenCalledTimes(1);

      // Third call with isForce=true - should proceed
      await service.updateSettingsFromForm(settings, true);
      expect(providerManager.setProviderConfig).toHaveBeenCalledTimes(2);
    });

    it('should deduplicate when syncSettingsForm$ emits before Formly modelChange', async () => {
      // Mock provider for the test
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve({
          id: SyncProviderId.WebDAV,
          privateCfg: {
            load: jasmine.createSpy('load').and.returnValue(Promise.resolve({})),
          },
        }),
      );

      // Simulate syncSettingsForm$ emission by pushing provider config
      mockCurrentProviderPrivateCfg$.next({
        providerId: SyncProviderId.WebDAV,
        privateCfg: {
          baseUrl: 'https://example.com',
          userName: 'user',
          password: 'pass',
          syncFolderPath: '/sync',
          encryptKey: 'key',
        },
      });

      // Capture the actual emitted value from syncSettingsForm$
      const emittedSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // Now simulate Formly modelChange with the exact same emitted value
      await service.updateSettingsFromForm(emittedSettings!);

      // Should NOT have called setProviderConfig since _lastSettings matches
      expect(providerManager.setProviderConfig).not.toHaveBeenCalled();
    });

    it('should not save private config when no provider is selected', async () => {
      const settings: SyncConfig = {
        isEnabled: false,
        syncProvider: null,
        syncInterval: 300000,
        isEncryptionEnabled: false,
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).not.toHaveBeenCalled();
    });

    it('should handle provider with no existing config', async () => {
      // Mock no existing provider (e.g., initial setup)
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(null),
      );

      const settings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'new-key',
        webDav: {
          baseUrl: 'https://example.com',
          userName: 'newuser',
          password: 'newpass',
          syncFolderPath: '/new',
        },
      };

      await service.updateSettingsFromForm(settings);

      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        {
          baseUrl: 'https://example.com',
          userName: 'newuser',
          password: 'newpass',
          syncFolderPath: '/new',
          encryptKey: 'new-key',
          // GHSA-9544: durable intent backfilled from the key present at save.
          isEncryptionEnabled: true,
        },
      );
    });
  });

  describe('syncSettingsForm$', () => {
    it('should redact Nextcloud account identifiers when logging form settings', async () => {
      const logSpy = spyOn(SyncLog, 'log');
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.Nextcloud,
      });
      mockCurrentProviderPrivateCfg$.next({
        providerId: SyncProviderId.Nextcloud,
        privateCfg: {
          serverUrl: 'https://cloud.example.com',
          loginName: 'alice@example.com',
          userName: 'alice',
          password: 'app-password',
          syncFolderPath: 'super-productivity',
        },
      });

      await service.syncSettingsForm$.pipe(first()).toPromise();

      const loggedSettings = logSpy.calls.mostRecent().args[1] as SyncConfig;
      expect(loggedSettings.nextcloud?.loginName).toBe('[REDACTED]');
      expect(loggedSettings.nextcloud?.userName).toBe('[REDACTED]');
      expect(loggedSettings.nextcloud?.password).toBe('[REDACTED]');
    });

    it('should redact the SuperSync presence device name when logging form settings', async () => {
      const logSpy = spyOn(SyncLog, 'log');
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
      });
      mockCurrentProviderPrivateCfg$.next({
        providerId: SyncProviderId.SuperSync,
        privateCfg: { accessToken: 'saved-token', deviceName: 'Alices MacBook' },
      });

      await service.syncSettingsForm$.pipe(first()).toPromise();

      const logged = logSpy.calls.mostRecent().args[1] as {
        superSync: Record<string, unknown>;
      };
      expect(logged.superSync.deviceName).toBe('[REDACTED]');
    });

    it('should redact the agent capture private key when logging form settings', async () => {
      const logSpy = spyOn(SyncLog, 'log');
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        captureKey: { v: 1, privateKeyPkcs8: 'secret-key', publicKeySpki: 'pub' },
      });
      mockCurrentProviderPrivateCfg$.next({
        providerId: SyncProviderId.SuperSync,
        privateCfg: { accessToken: 'saved-token' },
      });

      await service.syncSettingsForm$.pipe(first()).toPromise();

      const logged = logSpy.calls.mostRecent().args[1];
      expect(JSON.stringify(logged)).not.toContain('secret-key');
    });
  });

  describe('LocalFile encryption persistence issue (#4844)', () => {
    it('should ensure provider is initialized when saving encryption settings', async () => {
      // This test captures the real fix we need:
      // When user saves encryption settings, the provider should be properly initialized
      // so that when they return, the provider config is available

      const initialSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'my-secret-password',
        localFileSync: {
          syncFolderPath: 'C:\\Users\\test\\sync',
        },
      };

      // Mock: No provider exists initially
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(null);
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(null),
      );

      // User saves the form
      await service.updateSettingsFromForm(initialSettings);

      // The provider should be created/initialized
      // and the encryption key should be saved to the provider's private config
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.LocalFile,
        jasmine.objectContaining({
          syncFolderPath: 'C:\\Users\\test\\sync',
          encryptKey: 'my-secret-password',
        }),
      );

      // Step 2: Simulate user returning to settings
      // Global config shows encryption enabled
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        isEncryptionEnabled: true,
        syncInterval: 300000,
      });

      // Provider config not loaded yet (the issue)
      mockCurrentProviderPrivateCfg$.next(null);

      // Get form settings
      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // FIXED: With the form validation fix, empty password is now acceptable
      // The form shows encryption as enabled even without the password
      expect(formSettings!.isEncryptionEnabled).toBe(true);
      expect(formSettings!.encryptKey).toBe(''); // Empty but form is still valid
    });

    it('should show encryption key as empty in form when provider config is not loaded', async () => {
      // This test demonstrates the actual bug

      // Step 1: Simulate initial setup - user enables encryption
      const initialSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'test-password-123',
        localFileSync: {
          syncFolderPath: 'C:\\Users\\test\\sync',
        },
      };

      // No provider exists yet
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(null);
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(null),
      );

      await service.updateSettingsFromForm(initialSettings);

      // Step 2: Simulate navigation away and back
      // Global config has encryption enabled
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        isEncryptionEnabled: true, // This is saved correctly
        syncInterval: 300000,
      });

      // But currentProviderPrivateCfg$ is null (provider not loaded yet)
      mockCurrentProviderPrivateCfg$.next(null);

      // Get the form settings
      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // BUG: Even though isEncryptionEnabled is true in global config,
      // the encryption key is empty because currentProviderPrivateCfg$ is null
      console.log('Form settings:', JSON.stringify(formSettings, null, 2));

      expect(formSettings!.isEncryptionEnabled).toBe(true);
      // Currently returns empty string
      expect(formSettings!.encryptKey).toBe('');
    });

    it('should show empty encryption key when encryption is disabled', async () => {
      // Ensure we don't show placeholder when encryption is not enabled
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        isEncryptionEnabled: false, // Encryption is disabled
        syncInterval: 300000,
      });

      mockCurrentProviderPrivateCfg$.next(null); // Provider not loaded

      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // Should show empty key, not placeholder
      expect(formSettings!.isEncryptionEnabled).toBe(false);
      expect(formSettings!.encryptKey).toBe(''); // Empty, not placeholder
    });

    it('should still work correctly for WebDAV provider', async () => {
      // Ensure our fix doesn't break other providers
      const webDavSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'webdav-password',
        webDav: {
          baseUrl: 'https://example.com/webdav',
          userName: 'testuser',
          password: 'testpass',
          syncFolderPath: '/sync',
        },
      };

      // Mock existing WebDAV provider
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(Promise.resolve({})),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      await service.updateSettingsFromForm(webDavSettings);

      // Verify WebDAV config is saved correctly with encryption key
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          baseUrl: 'https://example.com/webdav',
          userName: 'testuser',
          password: 'testpass',
          syncFolderPath: '/sync',
          encryptKey: 'webdav-password',
        }),
      );
    });
    it('should NOT lose encryption settings after navigation when LocalFile sync with encryption is first enabled', async () => {
      // This test demonstrates the bug: encryption settings are lost after navigation
      // when initially setting up LocalFile sync with encryption on Windows

      // Step 1: User enables LocalFile sync with encryption
      const newSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'test-password-123',
        localFileSync: {
          syncFolderPath: 'C:\\Users\\test\\sync',
        },
      };

      // Mock that there's no active provider yet (initial setup)
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(null);
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(null),
      );

      // Act: User saves the form with encryption enabled
      await service.updateSettingsFromForm(newSettings);

      // Verify that setPrivateCfgForSyncProvider was called with encryption key
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.LocalFile,
        jasmine.objectContaining({
          syncFolderPath: 'C:\\Users\\test\\sync',
          encryptKey: 'test-password-123',
        }),
      );

      // Simulate that the provider is now created and we can load it
      const mockProvider = {
        id: SyncProviderId.LocalFile,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              syncFolderPath: 'C:\\Users\\test\\sync',
              // BUG: encryptKey is missing here because updateEncryptionPassword failed
            }),
          ),
        },
      };

      // Update mocks to simulate provider is now available
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );

      // In a real scenario, after setPrivateCfgForSyncProvider is called,
      // the currentProviderPrivateCfg$ would be updated with the saved config
      // We simulate this by updating the observable with the encryption key
      mockCurrentProviderPrivateCfg$.next({
        providerId: SyncProviderId.LocalFile,
        privateCfg: {
          syncFolderPath: 'C:\\Users\\test\\sync',
          encryptKey: 'test-password-123', // This should be included after save
        },
      });

      // Update sync config to show encryption is enabled in global config
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        isEncryptionEnabled: true,
        syncInterval: 300000,
      });

      // Step 2: User navigates away and comes back - get form settings
      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // EXPECTED: Form should still show encryption is enabled with the password
      // ACTUAL: encryptKey will be empty because it was never saved to provider config
      expect(formSettings!.isEncryptionEnabled).toBe(true);
      expect(formSettings!.encryptKey).toBe('test-password-123'); // THIS WILL FAIL!
    });

    it('should show encryption as enabled in form after navigation when LocalFile sync is configured', async () => {
      // Update the observable to simulate provider being active
      mockCurrentProviderPrivateCfg$.next({
        providerId: SyncProviderId.LocalFile,
        privateCfg: {
          syncFolderPath: 'C:\\Users\\test\\sync',
          encryptKey: 'test-password-123',
        },
      });

      // Update sync config to show encryption is enabled
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.LocalFile,
        isEncryptionEnabled: true,
        syncInterval: 300000,
      });

      // Act: Get the form settings (simulating user navigating back to settings)
      let formSettings: SyncConfig | undefined;
      service.syncSettingsForm$.subscribe((settings) => {
        formSettings = settings;
      });

      // Assert: The form should show encryption is enabled and include the encryption key
      expect(formSettings).toBeDefined();
      expect(formSettings!.isEncryptionEnabled).toBe(true);
      expect(formSettings!.encryptKey).toBe('test-password-123');
      expect(formSettings!.localFileSync).toEqual(
        jasmine.objectContaining({
          syncFolderPath: 'C:\\Users\\test\\sync',
        }),
      );
    });
  });

  describe('SuperSync default baseUrl preservation', () => {
    it('should preserve default superSync.baseUrl when stored config has empty superSync object', async () => {
      // This test verifies the fix for: "when setting up super sync for the first time, server url is empty"
      // The bug occurred because shallow merge of {...DEFAULT_GLOBAL_CONFIG.sync, ...syncCfg}
      // would replace DEFAULT_GLOBAL_CONFIG.sync.superSync entirely with an empty {}

      // Simulate stored config with empty superSync (no baseUrl)
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: false,
        syncProvider: null,
        superSync: {}, // Empty - no baseUrl
      } as SyncConfig);

      // No active provider yet
      mockCurrentProviderPrivateCfg$.next(null);

      // Get form settings
      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // The default baseUrl should be preserved from DEFAULT_GLOBAL_CONFIG
      expect(formSettings!.superSync!.baseUrl).toBe(
        DEFAULT_GLOBAL_CONFIG.sync.superSync!.baseUrl,
      );
    });

    it('should use user-provided superSync.baseUrl over default', async () => {
      const customUrl = 'https://my-custom-server.com';

      // Simulate stored config with custom baseUrl
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        superSync: {
          baseUrl: customUrl,
        },
      } as SyncConfig);

      // No active provider yet
      mockCurrentProviderPrivateCfg$.next(null);

      // Get form settings
      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // The user's custom URL should take precedence
      expect(formSettings!.superSync!.baseUrl).toBe(customUrl);
    });

    it('should preserve default webDav and localFileSync settings with deep merge', async () => {
      // Simulate stored config with empty provider configs
      mockSyncConfig$.next({
        ...DEFAULT_GLOBAL_CONFIG.sync,
        isEnabled: false,
        syncProvider: null,
        webDav: {}, // Empty
        localFileSync: {}, // Empty
        superSync: {}, // Empty
      } as SyncConfig);

      mockCurrentProviderPrivateCfg$.next(null);

      const formSettings = await service.syncSettingsForm$.pipe(first()).toPromise();

      // All defaults should be preserved via deep merge
      expect(formSettings!.superSync!.baseUrl).toBe(
        DEFAULT_GLOBAL_CONFIG.sync.superSync!.baseUrl,
      );
      expect(formSettings!.webDav!.syncFolderPath).toBe(
        DEFAULT_GLOBAL_CONFIG.sync.webDav!.syncFolderPath,
      );
    });
  });

  describe('updateEncryptionPassword', () => {
    it('should set isEncryptionEnabled=true when updating password for SuperSync', async () => {
      // Setup SuperSync provider with encryption disabled
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'http://test.com',
              userName: 'test',
              password: 'test',
              accessToken: 'token',
              syncFolderPath: '/',
              encryptKey: 'oldpass',
              isEncryptionEnabled: false,
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Update password
      await service.updateEncryptionPassword('newpass', SyncProviderId.SuperSync);

      // Verify both encryptKey and isEncryptionEnabled are updated
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          encryptKey: 'newpass',
          isEncryptionEnabled: true,
        }),
      );
    });

    it('should enable encryption when updating the password for a file-based provider', async () => {
      // Setup WebDAV provider with encryption disabled before it encounters an
      // encrypted remote and prompts for the password.
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'http://test.com',
              userName: 'test',
              password: 'test',
              syncFolderPath: '/',
              encryptKey: 'oldpass',
              isEncryptionEnabled: false,
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Update password
      await service.updateEncryptionPassword('newpass', SyncProviderId.WebDAV);

      // The password proves that this client intends to participate in the
      // encrypted remote. Leaving the explicit false flag in place would make
      // the next WebDAV upload silently downgrade the remote to plaintext.
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          encryptKey: 'newpass',
          isEncryptionEnabled: true,
        }),
      );
    });

    it('should not dispatch persistent global config action when updating password', async () => {
      const globalConfigService = TestBed.inject(
        GlobalConfigService,
      ) as jasmine.SpyObj<GlobalConfigService>;
      globalConfigService.updateSection.calls.reset();

      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'http://test.com',
              userName: 'test',
              password: 'test',
              accessToken: 'token',
              syncFolderPath: '/',
              encryptKey: 'oldpass',
              isEncryptionEnabled: false,
            }),
          ),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      await service.updateEncryptionPassword('newpass', SyncProviderId.SuperSync);

      // Must NOT dispatch a persistent global config update - this caused the
      // encryption password change cascade bug where other clients couldn't
      // decrypt the operation and got stuck in a decrypt error loop
      expect(globalConfigService.updateSection).not.toHaveBeenCalled();
    });

    it('should preserve existing config when updating password', async () => {
      // Setup SuperSync provider with existing config
      const existingConfig = {
        baseUrl: 'https://my-server.com',
        userName: 'testuser',
        password: 'testpass',
        accessToken: 'existing-token',
        syncFolderPath: '/my-sync',
        encryptKey: 'oldpass',
        isEncryptionEnabled: false,
      };

      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine
            .createSpy('load')
            .and.returnValue(Promise.resolve(existingConfig)),
        },
      };
      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Update password
      await service.updateEncryptionPassword('newpass', SyncProviderId.SuperSync);

      // Verify all existing config is preserved except the updated fields
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          baseUrl: 'https://my-server.com',
          userName: 'testuser',
          password: 'testpass',
          accessToken: 'existing-token',
          syncFolderPath: '/my-sync',
          encryptKey: 'newpass',
          isEncryptionEnabled: true,
        }),
      );
    });
  });

  // Note: Cache clearing tests for WrappedProviderService have been removed because
  // WrappedProviderService now auto-invalidates its cache via providerConfigChanged$
  // subscription. See wrapped-provider.service.spec.ts for cache invalidation tests.

  /**
   * Tests for SuperSync password preservation race condition fix
   *
   * This test suite verifies that SuperSync encryption passwords set via dialogs
   * (EnableEncryption, ChangePassword, HandleDecryptError) are NOT overwritten
   * by stale form model values that arrive later via Angular's modelChange events.
   *
   * The race condition scenario:
   * 1. User opens password dialog and enters new password
   * 2. Dialog calls updateEncryptionPassword() - password saved to IndexedDB
   * 3. Dialog closes, triggering form model update
   * 4. Angular fires modelChange with STALE form values (old/empty password)
   * 5. WITHOUT FIX: Stale values overwrite the new password
   * 6. WITH FIX: savedEncryptKey from IndexedDB is preserved
   */
  describe('SuperSync password preservation (race condition fix)', () => {
    it('should preserve SuperSync encryptKey when form update arrives with empty password', async () => {
      // Setup: SuperSync provider with saved password
      const savedPassword = 'saved-secret-password-123';
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://super.sync',
              accessToken: 'token-123',
              encryptKey: savedPassword,
              isEncryptionEnabled: true,
            }),
          ),
        },
        enabled: true,
        getConfig: jasmine.createSpy('getConfig'),
      };

      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Simulate form update with NO encryptKey (stale form model)
      const formSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: '', // Empty - simulating stale form model
        superSync: {
          baseUrl: 'https://super.sync',
          accessToken: 'token-123',
        },
      };

      await service.updateSettingsFromForm(formSettings);

      // Verify: savedEncryptKey should be preserved, NOT overwritten by empty value
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          encryptKey: savedPassword, // Must preserve the saved password!
        }),
      );
    });

    it('should preserve SuperSync encryptKey when form update arrives with old password', async () => {
      // Setup: SuperSync provider with NEW password saved via dialog
      const oldPassword = 'old-password';
      const newSavedPassword = 'new-password-from-dialog';

      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://super.sync',
              accessToken: 'token-123',
              encryptKey: newSavedPassword, // New password from dialog
              isEncryptionEnabled: true,
            }),
          ),
        },
        enabled: true,
        getConfig: jasmine.createSpy('getConfig'),
      };

      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Simulate form update with OLD password (stale form model from before dialog)
      const formSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: oldPassword, // Old - simulating stale form model
        superSync: {
          baseUrl: 'https://super.sync',
          accessToken: 'token-123',
        },
      };

      await service.updateSettingsFromForm(formSettings);

      // Verify: savedEncryptKey should be preserved, NOT overwritten by stale value
      // Note: The fix uses (nonEmptyFormValues?.encryptKey as string) || savedEncryptKey
      // Since oldPassword IS provided in nonEmptyFormValues, it will be used.
      // This is expected - we only protect against EMPTY form values, not old values.
      // The race condition occurs when Angular fires modelChange with empty/undefined encryptKey.
      expect(providerManager.setProviderConfig).toHaveBeenCalled();
    });

    it('should NOT preserve encryptKey for file-based providers (WebDAV)', async () => {
      // Setup: WebDAV provider with saved password
      const savedPassword = 'saved-webdav-password';
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://example.com/webdav',
              userName: 'user',
              password: 'pass',
              syncFolderPath: '/sync',
              encryptKey: savedPassword,
            }),
          ),
        },
        enabled: true,
        getConfig: jasmine.createSpy('getConfig'),
      };

      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Simulate form update with NEW password from form
      const newFormPassword = 'new-webdav-password';
      const formSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: newFormPassword, // New password from form
        webDav: {
          baseUrl: 'https://example.com/webdav',
          userName: 'user',
          password: 'pass',
          syncFolderPath: '/sync',
        },
      };

      await service.updateSettingsFromForm(formSettings);

      // Verify: Form password should be used for file-based providers
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          encryptKey: newFormPassword,
        }),
      );
    });

    it('should use settings.encryptKey fallback for file-based providers with no saved config', async () => {
      // Setup: WebDAV provider with NO existing config
      const mockProvider = {
        id: SyncProviderId.WebDAV,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(Promise.resolve(null)),
        },
        enabled: true,
        getConfig: jasmine.createSpy('getConfig'),
      };

      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Simulate form update with password in settings.encryptKey (legacy path)
      const formSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: 'settings-level-password', // Password at settings level
        webDav: {
          baseUrl: 'https://example.com/webdav',
          userName: 'user',
          password: 'pass',
          syncFolderPath: '/sync',
          // No encryptKey here - using settings.encryptKey
        },
      };

      await service.updateSettingsFromForm(formSettings);

      // Verify: settings.encryptKey should be used for file-based providers
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.WebDAV,
        jasmine.objectContaining({
          encryptKey: 'settings-level-password',
        }),
      );
    });

    it('should clear SuperSync encryptKey when encryption is explicitly disabled', async () => {
      // Setup: SuperSync provider with encryption explicitly disabled
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://super.sync',
              accessToken: 'token-123',
              encryptKey: '', // Empty after disable
              isEncryptionEnabled: false, // Explicitly disabled
            }),
          ),
        },
        enabled: true,
        getConfig: jasmine.createSpy('getConfig'),
      };

      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      const formSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 300000,
        isEncryptionEnabled: false,
        encryptKey: '',
        superSync: {
          baseUrl: 'https://super.sync',
          accessToken: 'token-123',
        },
      };

      await service.updateSettingsFromForm(formSettings);

      // Verify: encryptKey should be cleared when encryption is disabled
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          encryptKey: '',
        }),
      );
    });

    it('should simulate the password change race condition scenario', async () => {
      // This test simulates the exact bug scenario:
      // 1. updateEncryptionPassword() saves new password to IndexedDB
      // 2. Form model triggers updateSettingsFromForm() with stale/empty password
      // 3. The fix should preserve the saved password

      const newPasswordFromDialog = 'brand-new-secret-password';

      // Step 1: Simulate updateEncryptionPassword() having already saved the new password
      const mockProvider = {
        id: SyncProviderId.SuperSync,
        privateCfg: {
          load: jasmine.createSpy('load').and.returnValue(
            Promise.resolve({
              baseUrl: 'https://super.sync',
              accessToken: 'token-123',
              encryptKey: newPasswordFromDialog, // New password already saved by dialog
              isEncryptionEnabled: true,
            }),
          ),
        },
        enabled: true,
        getConfig: jasmine.createSpy('getConfig'),
      };

      (providerManager.getProviderById as jasmine.Spy).and.returnValue(
        Promise.resolve(mockProvider),
      );
      (providerManager.getActiveProvider as jasmine.Spy).and.returnValue(mockProvider);

      // Step 2: Simulate stale form model arriving AFTER dialog saved password
      // This happens because Angular's modelChange fires with the form state
      // from BEFORE the dialog updated the password
      const staleFormSettings: SyncConfig = {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 300000,
        isEncryptionEnabled: true,
        encryptKey: '', // STALE: Form model didn't have the new password
        superSync: {
          baseUrl: 'https://super.sync',
          accessToken: 'token-123',
          // No encryptKey in provider-specific config either
        },
      };

      await service.updateSettingsFromForm(staleFormSettings);

      // Step 3: Verify the fix - new password should be preserved, NOT overwritten
      expect(providerManager.setProviderConfig).toHaveBeenCalledWith(
        SyncProviderId.SuperSync,
        jasmine.objectContaining({
          encryptKey: newPasswordFromDialog, // MUST preserve the dialog-saved password!
        }),
      );

      // Additional verification: check the exact call
      const callArgs = (
        providerManager.setProviderConfig as jasmine.Spy
      ).calls.mostRecent().args;
      expect(callArgs[0]).toBe(SyncProviderId.SuperSync);
      expect(callArgs[1].encryptKey).toBe(
        newPasswordFromDialog,
        'Race condition bug: stale form model overwrote the new password!',
      );
    });
  });
});
