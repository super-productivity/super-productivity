import { TestBed } from '@angular/core/testing';
import { EncryptionPasswordChangeService } from './encryption-password-change.service';
import { SnapshotUploadService } from './snapshot-upload.service';
import { SyncBeforeReplacingRemoteService } from './sync-before-replacing-remote.service';
import { SyncWrapperService } from './sync-wrapper.service';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';

describe('EncryptionPasswordChangeService', () => {
  let service: EncryptionPasswordChangeService;
  let calls: string[];
  let engine: { unreadableCount: number };
  let syncOrThrow: jasmine.Spy;

  beforeEach(() => {
    calls = [];
    engine = { unreadableCount: 0 };
    syncOrThrow = jasmine
      .createSpy('syncOrThrow')
      .and.callFake(async () => void calls.push('sync'));
    TestBed.configureTestingModule({
      providers: [
        { provide: FieldSyncEngineService, useValue: engine },
        { provide: SyncBeforeReplacingRemoteService, useValue: { syncOrThrow } },
        {
          provide: SnapshotUploadService,
          useValue: {
            replaceWithNewPassword: async (key: string) =>
              void calls.push(`replace ${key}`),
          },
        },
        {
          provide: SyncWrapperService,
          useValue: {
            runWithSyncBlocked: (fn: () => Promise<void>) => {
              calls.push('block');
              return fn();
            },
          },
        },
      ],
    });
    service = TestBed.inject(EncryptionPasswordChangeService);
  });

  it('syncs first, so that nothing from another device is lost (#12189)', async () => {
    await service.changePassword('new');
    expect(calls).toEqual(['sync', 'block', 'replace new']);
  });

  it('leaves the server alone if that sync fails', async () => {
    syncOrThrow.and.rejectWith(new Error('offline'));
    await expectAsync(service.changePassword('new')).toBeRejectedWithError('offline');
    expect(calls).toEqual([]);
  });

  it('goes on without a sync if asked to, or if this device cannot read the server', async () => {
    await service.changePassword('new', { skipSync: true });
    engine.unreadableCount = 2;
    await service.changePassword('other');
    expect(calls).toEqual(['block', 'replace new', 'block', 'replace other']);
  });
});
