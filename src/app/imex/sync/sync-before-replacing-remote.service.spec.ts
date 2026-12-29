import { TestBed } from '@angular/core/testing';
import { SyncStatus } from '../../op-log/sync-providers/provider.const';
import { SyncCycleGuardService } from '../../op-log/sync/sync-cycle-guard.service';
import { SyncBeforeReplacingRemoteService } from './sync-before-replacing-remote.service';
import { SyncWrapperService } from './sync-wrapper.service';

describe('SyncBeforeReplacingRemoteService', () => {
  let service: SyncBeforeReplacingRemoteService;
  let syncCycleGuard: SyncCycleGuardService;
  let mockSyncWrapper: jasmine.SpyObj<SyncWrapperService>;

  beforeEach(() => {
    mockSyncWrapper = jasmine.createSpyObj('SyncWrapperService', ['sync']);
    mockSyncWrapper.sync.and.resolveTo(SyncStatus.InSync);
    TestBed.configureTestingModule({
      providers: [{ provide: SyncWrapperService, useValue: mockSyncWrapper }],
    });
    service = TestBed.inject(SyncBeforeReplacingRemoteService);
    syncCycleGuard = TestBed.inject(SyncCycleGuardService);
  });

  [SyncStatus.InSync, SyncStatus.UpdateRemote, SyncStatus.UpdateLocal].forEach(
    (status) => {
      it(`should go on after a sync that ended with ${status}`, async () => {
        mockSyncWrapper.sync.and.resolveTo(status);

        await expectAsync(service.syncOrThrow()).toBeResolved();

        // Its own offer to set up encryption would only be in the way here.
        expect(mockSyncWrapper.sync).toHaveBeenCalledOnceWith(true, {
          suppressEncryptionRequiredSnack: true,
        });
      });
    },
  );

  (['HANDLED_ERROR', SyncStatus.Conflict] as const).forEach((status) => {
    it(`should throw after a sync that ended with ${status}`, async () => {
      mockSyncWrapper.sync.and.resolveTo(status);

      await expectAsync(service.syncOrThrow()).toBeRejectedWithError(
        /Sync did not complete/,
      );
    });
  });

  it('should wait for a running sync cycle before starting its own', async () => {
    expect(syncCycleGuard.tryBegin()).toBe(true);

    const syncing = service.syncOrThrow();
    await new Promise((resolve) => setTimeout(resolve));
    expect(mockSyncWrapper.sync).not.toHaveBeenCalled();

    syncCycleGuard.end();
    await syncing;
    expect(mockSyncWrapper.sync).toHaveBeenCalledTimes(1);
  });
});
