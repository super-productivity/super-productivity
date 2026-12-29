import { TestBed } from '@angular/core/testing';
import { WrappedProviderService } from './wrapped-provider.service';
import { SyncProviderManager } from './provider-manager.service';
import { SyncProviderId } from './provider.const';
import { SyncEpochChangedError } from '../core/errors/sync-errors';

describe('WrappedProviderService', () => {
  let service: WrappedProviderService;
  let assertSyncEpochUnchanged: jasmine.Spy;
  let deleteAllData: jasmine.Spy;

  let superSync: any;

  beforeEach(() => {
    assertSyncEpochUnchanged = jasmine.createSpy('assertSyncEpochUnchanged');
    deleteAllData = jasmine.createSpy('deleteAllData').and.resolveTo({ success: true });
    superSync = {
      id: SyncProviderId.SuperSync,
      supportsOperationSync: true,
      deleteAllData,
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: SyncProviderManager, useValue: { assertSyncEpochUnchanged } },
      ],
    });
    service = TestBed.inject(WrappedProviderService);
  });

  it('returns null for a null provider', async () => {
    expect(await service.getOperationSyncCapable(null)).toBeNull();
  });

  it('returns SuperSync as it is when no epoch is given', async () => {
    expect(await service.getOperationSyncCapable(superSync)).toBe(superSync);
  });

  it('says so instead of doing nothing for a provider that keeps files', async () => {
    const webdav = { id: SyncProviderId.WebDAV } as never;
    await expectAsync(service.getOperationSyncCapable(webdav)).toBeRejected();
  });

  describe('with an epoch (#9074)', () => {
    it('checks it before every call and passes the call on', async () => {
      const guarded = await service.getOperationSyncCapable(superSync, { fenceEpoch: 3 });
      expect(await guarded!.deleteAllData()).toEqual({ success: true });
      expect(assertSyncEpochUnchanged).toHaveBeenCalledOnceWith(3, 'deleteAllData');
      expect(deleteAllData).toHaveBeenCalledTimes(1);
    });

    it('stops the call once the epoch is another one', async () => {
      assertSyncEpochUnchanged.and.throwError(new SyncEpochChangedError(3, 4, 'test'));
      const guarded = await service.getOperationSyncCapable(superSync, { fenceEpoch: 3 });
      expect(() => guarded!.deleteAllData()).toThrowError(SyncEpochChangedError);
      expect(deleteAllData).not.toHaveBeenCalled();
    });

    it('reads plain values without a check', async () => {
      const guarded = await service.getOperationSyncCapable(superSync, { fenceEpoch: 3 });
      expect(guarded!.supportsOperationSync).toBeTrue();
      expect(assertSyncEpochUnchanged).not.toHaveBeenCalled();
    });
  });
});
