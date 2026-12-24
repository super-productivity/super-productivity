import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { LS } from '../../core/persistence/storage-keys.const';
import { CapacitorPlatformService } from '../../core/platform/capacitor-platform.service';
import { SnackParams } from '../../core/snack/snack.model';
import { SnackService } from '../../core/snack/snack.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { selectTaskFeatureState } from '../../features/tasks/store/task.selectors';
import { initialTaskState } from '../../features/tasks/store/task.reducer';
import { T } from '../../t.const';
import { StoragePersistenceService } from './storage-persistence.service';

describe('StoragePersistenceService', () => {
  const LS_KEYS = [
    LS.EXAMPLE_TASKS_CREATED,
    LS.ONBOARDING_HINTS_DONE,
    LS.STORAGE_WARNING_SHOWN,
    LS.IS_SKIP_TOUR,
  ];
  let snackService: jasmine.SpyObj<SnackService>;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let store: MockStore;
  let persisted: jasmine.Spy;
  let persist: jasmine.Spy;
  let lsBefore: (string | null)[];

  const setup = (isNative = false): StoragePersistenceService => {
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: of(true) },
        },
        { provide: GlobalConfigService, useValue: { sync: signal(undefined) } },
        { provide: CapacitorPlatformService, useValue: { isNative } },
        { provide: SnackService, useValue: snackService },
        { provide: MatDialog, useValue: matDialog },
      ],
    });
    store = TestBed.inject(MockStore);
    setTasks();
    return TestBed.inject(StoragePersistenceService);
  };

  const setTasks = (...ids: string[]): void => {
    store.overrideSelector(selectTaskFeatureState, { ...initialTaskState, ids });
    store.refreshState();
  };

  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    lsBefore = LS_KEYS.map((key) => localStorage.getItem(key));
    LS_KEYS.forEach((key) => localStorage.removeItem(key));
    localStorage.setItem(LS.ONBOARDING_HINTS_DONE, 'true');
    snackService = jasmine.createSpyObj('SnackService', ['open']);
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    persisted = jasmine.createSpy('persisted').and.resolveTo(false);
    persist = jasmine.createSpy('persist').and.resolveTo(false);
    // On the prototype: defining `storage` on `navigator` itself leaks the mock
    // into every later spec in the run.
    spyOnProperty(Navigator.prototype, 'storage', 'get').and.returnValue({
      persisted,
      persist,
    } as unknown as StorageManager);
  });

  afterEach(() => {
    LS_KEYS.forEach((key, i) => {
      const value = lsBefore[i];
      if (value === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, value);
      }
    });
  });

  it('asks at the start when there are tasks', async () => {
    persist.and.resolveTo(true);
    const service = setup();
    setTasks('own');
    service.init();
    await settle();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('does not ask when the browser already keeps the data', async () => {
    persisted.and.resolveTo(true);
    const service = setup();
    setTasks('own');
    service.init();
    await settle();
    expect(persisted).toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('asks a user without tasks once, after the first own task, without warning', async () => {
    localStorage.setItem(LS.EXAMPLE_TASKS_CREATED, 'example');
    const service = setup();
    service.init();
    await settle();
    setTasks('example');
    await settle();
    expect(persist).not.toHaveBeenCalled();

    setTasks('own', 'example');
    await settle();
    setTasks('own2', 'own', 'example');
    await settle();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(snackService.open).not.toHaveBeenCalled();
    expect(localStorage.getItem(LS.STORAGE_WARNING_SHOWN)).toBeNull();
  });

  it('warns on one start only and offers the sync settings', async () => {
    const service = setup();
    setTasks('own');
    service.init();
    await settle();
    service.init();
    await settle();

    expect(persist).toHaveBeenCalledTimes(2);
    expect(snackService.open).toHaveBeenCalledTimes(1);
    const params = snackService.open.calls.mostRecent().args[0] as SnackParams;
    expect(params.msg).toBe(T.GLOBAL_SNACK.PERSISTENCE_DISALLOWED);
    expect(params.actionStr).toBe(T.GLOBAL_SNACK.PERSISTENCE_DISALLOWED_SET_UP_SYNC);
    await params.actionFn!();
    expect(matDialog.open).toHaveBeenCalled();
  });

  it('keeps the warning for later while the first-run tips are open', async () => {
    localStorage.removeItem(LS.ONBOARDING_HINTS_DONE);
    const service = setup();
    setTasks('own');
    service.init();
    await settle();
    expect(snackService.open).not.toHaveBeenCalled();
    expect(localStorage.getItem(LS.STORAGE_WARNING_SHOWN)).toBeNull();
  });

  it('asks native apps at the start, without tasks and without a warning', async () => {
    const service = setup(true);
    service.init();
    await settle();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('shows an error when the request fails', async () => {
    persist.and.rejectWith(new Error('nope'));
    const service = setup();
    setTasks('own');
    service.init();
    await settle();
    expect(snackService.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: 'ERROR',
        msg: T.GLOBAL_SNACK.PERSISTENCE_ERROR,
        translateParams: { err: 'Error: nope' },
      }),
    );
  });

  describe('isBrowserStorageAtRisk()', () => {
    it('follows the browser', async () => {
      const service = setup();
      expect(await service.isBrowserStorageAtRisk()).toBe(true);
      persisted.and.resolveTo(true);
      expect(await service.isBrowserStorageAtRisk()).toBe(false);
    });

    it('is false in the native apps and when the browser cannot tell', async () => {
      persisted.and.rejectWith(new Error('nope'));
      expect(await setup().isBrowserStorageAtRisk()).toBe(false);
      TestBed.resetTestingModule();
      persisted.and.resolveTo(false);
      expect(await setup(true).isBrowserStorageAtRisk()).toBe(false);
    });
  });
});
