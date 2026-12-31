import { TestBed } from '@angular/core/testing';
import { SnackService } from '../../core/snack/snack.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { StorageQuotaNoticeService } from './storage-quota-notice.service';

describe('StorageQuotaNoticeService', () => {
  let service: StorageQuotaNoticeService;
  let snackService: jasmine.SpyObj<SnackService>;
  let syncWrapper: jasmine.SpyObj<SyncWrapperService>;

  beforeEach(() => {
    snackService = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    syncWrapper = jasmine.createSpyObj<SyncWrapperService>('SyncWrapperService', [
      'forceUpload',
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: SnackService, useValue: snackService },
        { provide: SyncWrapperService, useValue: syncWrapper },
      ],
    });
    service = TestBed.inject(StorageQuotaNoticeService);
  });

  it('offers to free up space when the server reports a full account', () => {
    expect(service.handle({ errorCode: 'STORAGE_QUOTA_EXCEEDED' })).toBe(true);

    expect(snackService.open).toHaveBeenCalledTimes(1);
    const params = snackService.open.calls.mostRecent().args[0] as {
      msg: string;
      actionStr: string;
      config: unknown;
      actionFn: () => unknown;
    };
    expect(params.msg).toBe('F.SYNC.S.SERVER_STORAGE_FULL');
    expect(params.actionStr).toBe('F.SYNC.S.BTN_FREE_UP_SPACE');
    // sticky, so the generic sync error cannot replace it
    expect(params.config).toEqual({ duration: 0 });

    expect(syncWrapper.forceUpload).not.toHaveBeenCalled();
    params.actionFn();
    expect(syncWrapper.forceUpload).toHaveBeenCalledOnceWith('StorageQuotaExceeded');
  });

  it('reminds at most once an hour while the account stays full', () => {
    jasmine.clock().install();
    try {
      jasmine.clock().mockDate(new Date(2026, 0, 1, 9, 0));
      service.handle('STORAGE_QUOTA_EXCEEDED');
      jasmine.clock().mockDate(new Date(2026, 0, 1, 9, 59));
      expect(service.handle('STORAGE_QUOTA_EXCEEDED')).toBe(true);
      expect(snackService.open).toHaveBeenCalledTimes(1);

      jasmine.clock().mockDate(new Date(2026, 0, 1, 10, 0));
      service.handle('STORAGE_QUOTA_EXCEEDED');
      expect(snackService.open).toHaveBeenCalledTimes(2);
    } finally {
      jasmine.clock().uninstall();
    }
  });

  it('stays silent for other errors', () => {
    expect(service.handle(new Error('Network error'))).toBe(false);

    expect(snackService.open).not.toHaveBeenCalled();
  });
});
