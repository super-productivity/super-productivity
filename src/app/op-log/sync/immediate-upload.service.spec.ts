import { TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { ImmediateUploadService } from './immediate-upload.service';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import { FieldSyncService, UploadResult } from '../../field-sync/field-sync.service';
import { SyncProviderId } from '../sync-providers/provider.const';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { SyncCycleGuardService } from './sync-cycle-guard.service';
import { WrappedProviderService } from '../sync-providers/wrapped-provider.service';
import { SyncEpochChangedError } from '../core/errors/sync-errors';
import { BehaviorSubject } from 'rxjs';
import { SnackService } from '../../core/snack/snack.service';

describe('ImmediateUploadService', () => {
  let service: ImmediateUploadService;
  let mockProviderManager: jasmine.SpyObj<SyncProviderManager>;
  let syncEpoch: number;
  let mockSyncService: jasmine.SpyObj<FieldSyncService>;
  let mockDataInitStateService: { isAllDataLoadedInitially$: BehaviorSubject<boolean> };
  let isSyncInProgress$: BehaviorSubject<boolean>;
  let isEncryptionOperationInProgress$: BehaviorSubject<boolean>;
  let mockSnackService: jasmine.SpyObj<SnackService>;
  let mockProvider: any;
  let originalOnLineDescriptor: PropertyDescriptor | undefined;

  const completedResult = (overrides: Partial<UploadResult> = {}): UploadResult => ({
    sent: 0,
    received: 0,
    isKeyMissing: false,
    ...overrides,
  });

  beforeEach(() => {
    // Pin navigator.onLine = true so _canUpload()'s isOnline() guard isn't at
    // the mercy of other specs that mutate the navigator (e.g., the keyboard
    // layout spec replaces the whole object). isOnline() reads navigator.onLine
    // directly, so a leaked false here silently disables the upload pipeline
    // and surfaces as "upload was never called".
    originalOnLineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      configurable: true,
    });

    // SuperSync provider - supports operation sync and immediate upload
    mockProvider = {
      id: SyncProviderId.SuperSync,
      supportsOperationSync: true, // Required for isOperationSyncCapable check
      uploadOperations: jasmine.createSpy('uploadOperations'),
      isReady: jasmine.createSpy('isReady').and.returnValue(Promise.resolve(true)),
    };

    mockProviderManager = jasmine.createSpyObj('SyncProviderManager', [
      'getActiveProvider',
      'isLocalDataFromOtherTarget',
      'setSyncStatus',
    ]);
    mockProviderManager.getActiveProvider.and.returnValue(mockProvider);
    mockProviderManager.isLocalDataFromOtherTarget.and.resolveTo(false);
    syncEpoch = 0;
    Object.defineProperty(mockProviderManager, 'syncEpoch', { get: () => syncEpoch });

    // ImmediateUploadService now calls syncService.upload() which includes:
    // - Server migration detection
    // - Processing of piggybacked ops
    // - Handling of rejected ops
    mockSyncService = jasmine.createSpyObj('FieldSyncService', ['upload']);

    // Mock DataInitStateService with BehaviorSubject that starts as false
    // This prevents constructor from auto-initializing during tests
    mockDataInitStateService = {
      isAllDataLoadedInitially$: new BehaviorSubject<boolean>(false),
    };

    // Inputs of the real SyncBusyService - default to idle
    isSyncInProgress$ = new BehaviorSubject(false);
    isEncryptionOperationInProgress$ = new BehaviorSubject(false);
    mockSnackService = jasmine.createSpyObj('SnackService', [
      'open',
      'hasPendingPersistentAction',
    ]);
    mockSnackService.hasPendingPersistentAction.and.returnValue(false);

    TestBed.configureTestingModule({
      providers: [
        ImmediateUploadService,
        { provide: SyncProviderManager, useValue: mockProviderManager },
        { provide: FieldSyncService, useValue: mockSyncService },
        { provide: DataInitStateService, useValue: mockDataInitStateService },
        {
          provide: SyncWrapperService,
          useValue: {
            isSyncInProgress$,
            isSyncInProgressSync: () => isSyncInProgress$.getValue(),
            isEncryptionOperationInProgress$,
            get isEncryptionOperationInProgress(): boolean {
              return isEncryptionOperationInProgress$.getValue();
            },
          },
        },
        { provide: SnackService, useValue: mockSnackService },
        {
          // Pass-through: the real service would wrap the provider in the
          // #9074 epoch-guard delegate; identity keeps existing expectations.
          provide: WrappedProviderService,
          useValue: {
            getOperationSyncCapable: (p: unknown) => Promise.resolve(p),
          },
        },
      ],
    });

    service = TestBed.inject(ImmediateUploadService);
    // The cycle guard is a root singleton; reset it so a prior test that left
    // it claimed (e.g. an assertion threw before guard.end()) can't poison this
    // one. Mirrors SyncSessionValidationService's per-test reset.
    TestBed.inject(SyncCycleGuardService)._resetForTest();
  });

  afterEach(() => {
    service.ngOnDestroy();
    if (originalOnLineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnLineDescriptor);
    } else {
      delete (navigator as { onLine?: boolean }).onLine;
    }
  });

  describe('after a sync target switch (#12690, #12709)', () => {
    const triggerWithSwitch = (isSwitch: boolean): void => {
      mockProviderManager.isLocalDataFromOtherTarget.and.resolveTo(isSwitch);
      mockSyncService.upload.and.resolveTo(completedResult());
      service.initialize();
      service.trigger();
      tick(2000);
      flush();
    };

    it('should wait for the full sync, which may have to ask first', fakeAsync(() => {
      triggerWithSwitch(true);
      expect(mockSyncService.upload).not.toHaveBeenCalled();
    }));

    it('should keep an edit made during the full sync that ends the switch', fakeAsync(() => {
      isSyncInProgress$.next(true);
      triggerWithSwitch(true);
      expect(mockSyncService.upload).not.toHaveBeenCalled();

      mockProviderManager.isLocalDataFromOtherTarget.and.resolveTo(false);
      isSyncInProgress$.next(false);
      tick(2000);
      flush();
      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
    }));

    it('should upload once the target is the last synced one', fakeAsync(() => {
      triggerWithSwitch(false);
      expect(mockSyncService.upload).toHaveBeenCalled();
    }));
  });

  describe('checkmark (IN_SYNC) behavior', () => {
    it('should show checkmark when upload succeeds and no piggybacked ops', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 3 })),
      );

      service.initialize();
      service.trigger();
      tick(2000); // Drive debounce
      flush(); // Drain the await chain inside withSession()

      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith('IN_SYNC');
    }));

    it('should report UNKNOWN_OR_CHANGED when the initial upload lacks a mandatory encryption key', fakeAsync(() => {
      mockSyncService.upload.and.resolveTo(
        completedResult({
          sent: 1,
          isKeyMissing: true,
        }),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockProviderManager.setSyncStatus).toHaveBeenCalledWith(
        'UNKNOWN_OR_CHANGED',
      );
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('IN_SYNC');
    }));

    it('should NOT show checkmark when piggybacked ops exist', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 2, received: 1 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      // Piggybacked ops are processed internally by syncService.upload()
      // ImmediateUploadService should NOT show checkmark when there are piggybacked ops
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalled();
    }));

    it('should NOT show checkmark when nothing was uploaded', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 0 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalled();
    }));

    it('should NOT show checkmark when upload fails', async () => {
      mockSyncService.upload.and.returnValue(Promise.reject(new Error('Network error')));

      service.initialize();
      service.trigger();

      // Wait for debounce + processing
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Silent failure - no checkmark, no error state
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalled();
    });

    it('should NOT show checkmark when piggybacked ops exist (multiple)', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 5, received: 3 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      // Piggybacked ops are processed internally, no checkmark shown
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalled();
    }));
  });

  // #8309: the immediate-upload side channel must not interleave with another
  // sync cycle (main sync, force flow, or WS download).
  // #12694: a trigger that arrives meanwhile is kept, not dropped.
  describe('while other sync work is running (#8309, #12694)', () => {
    beforeEach(() => {
      mockSyncService.upload.and.resolveTo(completedResult({ sent: 1 }));
      service.initialize();
    });

    const busySources: [string, (isBusy: boolean) => void][] = [
      [
        'sync cycle',
        (isBusy) => {
          const guard = TestBed.inject(SyncCycleGuardService);
          if (isBusy) {
            guard.tryBegin();
          } else {
            guard.end();
          }
        },
      ],
      ['full sync', (isBusy) => isSyncInProgress$.next(isBusy)],
      ['encryption operation', (isBusy) => isEncryptionOperationInProgress$.next(isBusy)],
    ];

    busySources.forEach(([name, setBusy]) => {
      it(`uploads once after a running ${name} has ended`, fakeAsync(() => {
        setBusy(true);
        service.trigger();
        tick(2000);
        service.trigger();
        tick(60000);
        expect(mockSyncService.upload).not.toHaveBeenCalled();

        setBusy(false);
        tick(2000);
        flush();
        expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
      }));
    });

    it('uploads once more for triggers that arrive during its own upload', fakeAsync(() => {
      let finishFirst!: () => void;
      mockSyncService.upload.and.returnValues(
        new Promise((resolve) => {
          finishFirst = () => resolve(completedResult({ sent: 1 }));
        }),
        Promise.resolve(completedResult({ sent: 1 })),
      );
      service.trigger();
      tick(2000);
      service.trigger();
      tick(2000);
      service.trigger();
      tick(6000);
      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);

      finishFirst();
      tick(60000);
      expect(mockSyncService.upload).toHaveBeenCalledTimes(2);
    }));

    it('drops the waiting trigger when the sync target changes meanwhile', fakeAsync(() => {
      isSyncInProgress$.next(true);
      service.trigger();
      tick(2000);

      syncEpoch++;
      isSyncInProgress$.next(false);
      tick(10000);
      expect(mockSyncService.upload).not.toHaveBeenCalled();

      service.trigger();
      tick(2000);
      flush();
      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
    }));

    it('does not repeat a failing upload on its own', fakeAsync(() => {
      mockSyncService.upload.and.callFake(
        () =>
          new Promise((_resolve, reject) =>
            setTimeout(() => reject(new Error('Network error')), 5000),
          ),
      );
      service.trigger();
      tick(2000);
      service.trigger();
      tick(60000);
      expect(mockSyncService.upload).toHaveBeenCalledTimes(2);
    }));

    it('leaves the cycle free right after the running work, then keeps waiting if it is taken', fakeAsync(() => {
      const guard = TestBed.inject(SyncCycleGuardService);
      guard.tryBegin();
      service.trigger();
      tick(2000);

      guard.end();
      tick(0);
      expect(guard.tryBegin()).toBe(true);
      tick(10000);
      expect(mockSyncService.upload).not.toHaveBeenCalled();

      guard.end();
      tick(2000);
      flush();
      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
    }));

    it('releases the guard after the upload so a later cycle can run', fakeAsync(() => {
      const guard = TestBed.inject(SyncCycleGuardService);
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
      // Guard was released in the finally — a subsequent cycle can claim it.
      expect(guard.isActive).toBe(false);
    }));
  });

  describe('guards', () => {
    it('should silently abandon the cycle when the sync epoch changes mid-upload (#9074)', fakeAsync(() => {
      // A provider switch / encryption op mid-flight surfaces as
      // SyncEpochChangedError from a fenced write — the stale cycle must skip
      // silently (no ERROR status), not retry.
      mockSyncService.upload.and.callFake(() =>
        Promise.reject(new SyncEpochChangedError(0, 1, 'provider.uploadOps')),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).toHaveBeenCalled();
      expect(mockProviderManager.setSyncStatus).not.toHaveBeenCalledWith('ERROR');
    }));

    it('should skip upload when provider is not ready', fakeAsync(() => {
      mockProvider.isReady.and.returnValue(Promise.resolve(false));
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).not.toHaveBeenCalled();
    }));

    it('should skip upload for Dropbox (file-based provider)', fakeAsync(() => {
      // File-based providers use periodic sync, not immediate upload
      mockProvider.id = SyncProviderId.Dropbox;
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).not.toHaveBeenCalled();
    }));

    it('should skip upload for WebDAV (file-based provider)', fakeAsync(() => {
      mockProvider.id = SyncProviderId.WebDAV;
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).not.toHaveBeenCalled();
    }));

    it('should skip upload for LocalFile (file-based provider)', fakeAsync(() => {
      mockProvider.id = SyncProviderId.LocalFile;
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      service.initialize();
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).not.toHaveBeenCalled();
    }));
  });

  describe('debouncing', () => {
    it('should debounce rapid triggers into single upload', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      service.initialize();

      // Rapid triggers
      service.trigger();
      service.trigger();
      service.trigger();
      service.trigger();
      service.trigger();

      tick(2000);
      flush();

      // Should only upload once despite 5 triggers
      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
    }));
  });

  describe('constructor initialization', () => {
    it('should auto-initialize when data is loaded', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      // Simulate data loading complete
      mockDataInitStateService.isAllDataLoadedInitially$.next(true);
      tick();

      // Trigger upload - should work because service auto-initialized
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
    }));

    it('should not auto-initialize before data is loaded', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      // Data not loaded (still false)
      // Trigger upload - should NOT work because service not initialized
      service.trigger();
      tick(2000);
      flush();

      expect(mockSyncService.upload).not.toHaveBeenCalled();
    }));

    it('should queue triggers before initialization and replay them when initialized', fakeAsync(() => {
      mockSyncService.upload.and.returnValue(
        Promise.resolve(completedResult({ sent: 1 })),
      );

      // Trigger multiple times before initialization (data not loaded)
      service.trigger();
      service.trigger();
      service.trigger();
      tick(100);

      // No upload should happen yet
      expect(mockSyncService.upload).not.toHaveBeenCalled();

      // Simulate data loading complete - should replay queued triggers
      mockDataInitStateService.isAllDataLoadedInitially$.next(true);
      tick();

      // Wait for debounce - queued triggers should result in one upload
      tick(2000);
      flush();

      // Should upload once (debounce coalesces multiple triggers)
      expect(mockSyncService.upload).toHaveBeenCalledTimes(1);
    }));
  });
});
