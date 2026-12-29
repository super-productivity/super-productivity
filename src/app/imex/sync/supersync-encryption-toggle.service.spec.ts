import { TestBed } from '@angular/core/testing';
import { SuperSyncEncryptionToggleService } from './supersync-encryption-toggle.service';
import { SnapshotUploadService } from './snapshot-upload.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SyncProviderId, SyncStatus } from '../../op-log/sync-providers/provider.const';
import {
  OperationSyncCapable,
  SyncProviderBase,
} from '../../op-log/sync-providers/provider.interface';
import type { SuperSyncPrivateCfg } from '@sp/sync-providers/super-sync';
import { OperationLogDownloadService } from '../../op-log/sync/operation-log-download.service';
import { clearSessionKeyCache, getSessionKeyCacheStats } from '@sp/sync-core';
import { SyncWrapperService } from './sync-wrapper.service';
import {
  EMPTY_SESSION_KEY_CACHE,
  seedSessionKeyCacheForOldPassword,
} from './testing/session-key-cache';

describe('SuperSyncEncryptionToggleService', () => {
  let service: SuperSyncEncryptionToggleService;
  let mockSnapshotUploadService: jasmine.SpyObj<SnapshotUploadService>;
  let mockProviderManager: jasmine.SpyObj<SyncProviderManager>;
  let mockSyncWrapper: jasmine.SpyObj<SyncWrapperService>;
  let mockSyncProvider: jasmine.SpyObj<
    SyncProviderBase<SyncProviderId> & OperationSyncCapable
  >;

  const mockExistingCfg: SuperSyncPrivateCfg = {
    baseUrl: 'https://test.example.com',
    accessToken: 'test-token',
    isEncryptionEnabled: false,
    encryptKey: undefined,
  };

  beforeEach(() => {
    mockSyncProvider = jasmine.createSpyObj('SyncProvider', [
      'deleteAllData',
      'setPrivateCfg',
    ]);
    mockSyncProvider.id = SyncProviderId.SuperSync;
    mockSyncProvider.deleteAllData.and.resolveTo({ success: true });
    mockSyncProvider.setPrivateCfg.and.resolveTo();
    mockSyncProvider.privateCfg = {
      load: jasmine.createSpy('load').and.resolveTo(mockExistingCfg),
    } as any;
    mockSyncProvider.supportsOperationSync = true;
    mockSyncProvider.providerMode = 'superSyncOps';

    mockProviderManager = jasmine.createSpyObj('SyncProviderManager', [
      'getActiveProvider',
      'setProviderConfig',
    ]);
    mockProviderManager.getActiveProvider.and.returnValue(mockSyncProvider as any);
    mockProviderManager.setProviderConfig.and.resolveTo();

    mockSnapshotUploadService = jasmine.createSpyObj('SnapshotUploadService', [
      'deleteAndReuploadWithNewEncryption',
    ]);
    mockSnapshotUploadService.deleteAndReuploadWithNewEncryption.and.resolveTo({
      accepted: true,
      serverSeq: 42,
      existingCfg: mockExistingCfg,
    });

    mockSyncWrapper = jasmine.createSpyObj('SyncWrapperService', [
      'sync',
      'runWithSyncBlocked',
    ]);
    mockSyncWrapper.sync.and.resolveTo(SyncStatus.InSync);
    mockSyncWrapper.runWithSyncBlocked.and.callFake(<T>(op: () => Promise<T>) => op());

    TestBed.configureTestingModule({
      providers: [
        SuperSyncEncryptionToggleService,
        { provide: SnapshotUploadService, useValue: mockSnapshotUploadService },
        { provide: SyncProviderManager, useValue: mockProviderManager },
        { provide: SyncWrapperService, useValue: mockSyncWrapper },
        {
          provide: OperationLogDownloadService,
          useValue: { hasUnseenRemoteOps: () => false },
        },
      ],
    });

    service = TestBed.inject(SuperSyncEncryptionToggleService);
  });

  describe('enableEncryption', () => {
    it('should throw when encryptKey is empty', async () => {
      await expectAsync(service.enableEncryption('')).toBeRejectedWithError(
        'Encryption key is required',
      );
    });

    it('should sync, then replace the server data with sync blocked', async () => {
      const calls: string[] = [];
      mockSyncWrapper.sync.and.callFake(async () => {
        calls.push('sync');
        return SyncStatus.UpdateRemote;
      });
      mockSyncWrapper.runWithSyncBlocked.and.callFake(<T>(op: () => Promise<T>) => {
        calls.push('block sync');
        return op();
      });
      mockSnapshotUploadService.deleteAndReuploadWithNewEncryption.and.callFake(
        async () => {
          calls.push('replace');
          return { accepted: true, serverSeq: 42, existingCfg: mockExistingCfg };
        },
      );

      await service.enableEncryption('my-password');

      expect(calls).toEqual(['sync', 'block sync', 'replace']);
    });

    it('should leave the server untouched when that sync fails', async () => {
      mockSyncWrapper.sync.and.resolveTo('HANDLED_ERROR');

      await expectAsync(service.enableEncryption('my-password')).toBeRejected();

      expect(
        mockSnapshotUploadService.deleteAndReuploadWithNewEncryption,
      ).not.toHaveBeenCalled();
    });

    it('should skip when encryption is already enabled with this password', async () => {
      (mockSyncProvider.privateCfg.load as jasmine.Spy).and.resolveTo({
        ...mockExistingCfg,
        isEncryptionEnabled: true,
        encryptKey: 'existing-key',
      });

      await service.enableEncryption('existing-key');

      expect(
        mockSnapshotUploadService.deleteAndReuploadWithNewEncryption,
      ).not.toHaveBeenCalled();
    });

    it('should not report success when another password is in use already', async () => {
      (mockSyncProvider.privateCfg.load as jasmine.Spy).and.resolveTo({
        ...mockExistingCfg,
        isEncryptionEnabled: true,
        encryptKey: 'existing-key',
      });

      await expectAsync(service.enableEncryption('new-key')).toBeRejectedWithError(
        /already on/,
      );

      expect(
        mockSnapshotUploadService.deleteAndReuploadWithNewEncryption,
      ).not.toHaveBeenCalled();
    });

    it('should delegate to deleteAndReuploadWithNewEncryption with correct params', async () => {
      await seedSessionKeyCacheForOldPassword();

      try {
        await service.enableEncryption('my-secret-key');

        expect(
          mockSnapshotUploadService.deleteAndReuploadWithNewEncryption,
        ).toHaveBeenCalledWith({
          encryptKey: 'my-secret-key',
          isEncryptionEnabled: true,
          logPrefix: 'SuperSyncEncryptionToggleService',
          isAfterSync: true,
        });
        // Drops keys derived before the toggle so later syncs re-derive
        expect(getSessionKeyCacheStats()).toEqual(EMPTY_SESSION_KEY_CACHE);
      } finally {
        clearSessionKeyCache();
      }
    });

    it('should NOT revert to a keyless config on failure (would strand the wiped account)', async () => {
      mockSnapshotUploadService.deleteAndReuploadWithNewEncryption.and.rejectWith(
        new Error('Upload failed'),
      );

      await expectAsync(service.enableEncryption('my-secret-key')).toBeRejectedWithError(
        /Failed to upload encrypted snapshot/,
      );

      // The server is already wiped and the new key persisted by
      // deleteAndReuploadWithNewEncryption. Reverting to encryptKey:undefined would
      // block every future upload (mandatory encryption + no key). The toggle service
      // must keep the key, so it must NOT write a keyless config on failure.
      expect(mockProviderManager.setProviderConfig).not.toHaveBeenCalled();
    });

    it('should throw with descriptive message including reason on failure', async () => {
      mockSnapshotUploadService.deleteAndReuploadWithNewEncryption.and.rejectWith(
        new Error('Server rejected'),
      );

      await expectAsync(service.enableEncryption('my-secret-key')).toBeRejectedWithError(
        /Failed to upload encrypted snapshot.*Reason: Server rejected/,
      );
    });

    it('should preserve original error as cause', async () => {
      const originalError = new Error('Network error');
      mockSnapshotUploadService.deleteAndReuploadWithNewEncryption.and.rejectWith(
        originalError,
      );

      try {
        await service.enableEncryption('my-secret-key');
        fail('Expected error to be thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(/Reason: Network error/);
        expect((error as Error).cause).toBe(originalError);
      }
    });
  });
});
