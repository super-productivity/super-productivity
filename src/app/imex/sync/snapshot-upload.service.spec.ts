import { TestBed } from '@angular/core/testing';
import { SnapshotUploadService } from './snapshot-upload.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { FieldSyncService } from '../../field-sync/field-sync.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

describe('SnapshotUploadService', () => {
  let service: SnapshotUploadService;
  let calls: string[];
  let provider: { id: SyncProviderId; privateCfg: { load: () => Promise<object> } };
  let replaceRemote: jasmine.Spy;
  let setProviderConfig: jasmine.Spy;

  beforeEach(() => {
    calls = [];
    provider = {
      id: SyncProviderId.SuperSync,
      privateCfg: { load: async () => ({ accessToken: 'tok', encryptKey: 'old' }) },
    };
    replaceRemote = jasmine
      .createSpy('replaceRemote')
      .and.callFake(async () => void calls.push('server'));
    setProviderConfig = jasmine
      .createSpy('setProviderConfig')
      .and.callFake(async () => void calls.push('config'));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SyncProviderManager,
          useValue: { getActiveProvider: () => provider, setProviderConfig },
        },
        { provide: FieldSyncService, useValue: { replaceRemote } },
      ],
    });
    service = TestBed.inject(SnapshotUploadService);
  });

  it('replaces what the server has, then notes the new password', async () => {
    await service.replaceWithNewPassword('new');

    expect(calls).toEqual(['server', 'config']);
    expect(replaceRemote).toHaveBeenCalledOnceWith(provider, 'new');
    expect(setProviderConfig).toHaveBeenCalledOnceWith(SyncProviderId.SuperSync, {
      accessToken: 'tok',
      encryptKey: 'new',
      isEncryptionEnabled: true,
    });
  });

  it('keeps the old password if the server could not be changed', async () => {
    replaceRemote.and.rejectWith(new Error('offline'));
    await expectAsync(service.replaceWithNewPassword('new')).toBeRejectedWithError(
      'offline',
    );
    expect(setProviderConfig).not.toHaveBeenCalled();
  });

  it('sends nothing without a password', async () => {
    await expectAsync(service.replaceWithNewPassword(undefined)).toBeRejected();
    expect(calls).toEqual([]);
  });

  it('refuses another provider', async () => {
    provider.id = SyncProviderId.WebDAV;
    await expectAsync(service.replaceWithNewPassword('new')).toBeRejected();
    expect(calls).toEqual([]);
  });
});
