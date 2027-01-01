import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { LOCK_NAMES } from '../../op-log/core/operation-log.const';
import { LockService } from '../../op-log/sync/lock.service';
import { ArchiveModel } from '../archive/archive.model';
import { initialTimeTrackingState } from './store/time-tracking.reducer';
import { TimeTrackingState } from './time-tracking.model';
import { TimeTrackingService } from './time-tracking.service';
import { ArchiveStoreService } from '../../op-log/persistence/archive-store.service';
import { ArchiveWriteNotifierService } from '../../op-log/persistence/archive-write-notifier.service';
import { STORE_NAMES } from '../../op-log/persistence/db-keys.const';
import { WorkContextType } from '../work-context/work-context.model';

const archiveWithTimeTracking = (): ArchiveModel => ({
  task: { ids: [], entities: {} },
  timeTracking: {
    project: { project1: {} },
    tag: { tag1: {} },
  },
  lastTimeTrackingFlush: 0,
});

describe('TimeTrackingService archive cleanup', () => {
  let service: TimeTrackingService;
  let storeMock: jasmine.SpyObj<Store>;
  let archiveDbAdapterMock: jasmine.SpyObj<ArchiveDbAdapter>;
  let lockServiceMock: jasmine.SpyObj<LockService>;

  beforeEach(() => {
    storeMock = jasmine.createSpyObj<Store>('Store', ['select', 'dispatch']);
    storeMock.select.and.returnValue(of(initialTimeTrackingState));
    archiveDbAdapterMock = jasmine.createSpyObj<ArchiveDbAdapter>('ArchiveDbAdapter', [
      'loadArchiveYoung',
      'loadArchiveOld',
      'saveArchiveYoung',
      'saveArchiveOld',
    ]);
    archiveDbAdapterMock.loadArchiveYoung.and.callFake(async () =>
      archiveWithTimeTracking(),
    );
    archiveDbAdapterMock.loadArchiveOld.and.callFake(async () =>
      archiveWithTimeTracking(),
    );
    archiveDbAdapterMock.saveArchiveYoung.and.resolveTo(undefined);
    archiveDbAdapterMock.saveArchiveOld.and.resolveTo(undefined);
    lockServiceMock = jasmine.createSpyObj<LockService>('LockService', ['request']);
    lockServiceMock.request.and.callFake(
      <T>(_lockName: string, callback: () => Promise<T>): Promise<T> => callback(),
    );

    TestBed.configureTestingModule({
      providers: [
        TimeTrackingService,
        { provide: Store, useValue: storeMock },
        { provide: ArchiveDbAdapter, useValue: archiveDbAdapterMock },
        { provide: LockService, useValue: lockServiceMock },
      ],
    });
    service = TestBed.inject(TimeTrackingService);
  });

  it('serializes project cleanup behind the archive mutex', async () => {
    await service.cleanupDataEverywhereForProject('project1');

    expect(lockServiceMock.request).toHaveBeenCalledOnceWith(
      LOCK_NAMES.TASK_ARCHIVE,
      jasmine.any(Function),
    );
    expect(archiveDbAdapterMock.saveArchiveYoung).toHaveBeenCalled();
    expect(archiveDbAdapterMock.saveArchiveOld).toHaveBeenCalled();
  });

  it('serializes tag cleanup behind the archive mutex', async () => {
    await service.cleanupArchiveDataForTag('tag1');

    expect(lockServiceMock.request).toHaveBeenCalledOnceWith(
      LOCK_NAMES.TASK_ARCHIVE,
      jasmine.any(Function),
    );
    expect(archiveDbAdapterMock.saveArchiveYoung).toHaveBeenCalled();
    expect(archiveDbAdapterMock.saveArchiveOld).toHaveBeenCalled();
  });
});

describe('TimeTrackingService state$', () => {
  const JUNE_1 = '2026-06-01';
  const JUNE_15 = '2026-06-15';
  const JUNE_16 = '2026-06-16';
  const archiveWithDay = (day: string, s: number): ArchiveModel => ({
    task: { ids: [], entities: {} },
    timeTracking: { project: {}, tag: { TODAY: { [day]: { s } } } },
    lastTimeTrackingFlush: 0,
  });
  const current$ = new BehaviorSubject<TimeTrackingState>(initialTimeTrackingState);
  let service: TimeTrackingService;
  let archiveDb: ArchiveDbAdapter;

  // The real archive storage: the point is that every write reaches the service.
  beforeEach(async () => {
    current$.next(initialTimeTrackingState);
    TestBed.configureTestingModule({
      providers: [{ provide: Store, useValue: { select: () => current$ } }],
    });
    await TestBed.inject(ArchiveStoreService)._clearAllDataForTesting();
    archiveDb = TestBed.inject(ArchiveDbAdapter);
    service = TestBed.inject(TimeTrackingService);
  });

  afterEach(() => TestBed.inject(ArchiveStoreService)._clearAllDataForTesting());

  const today = (): Promise<unknown> =>
    service.getWorkStartEndForWorkContext({ id: 'TODAY', type: WorkContextType.TAG });

  it('delivers what was saved to either archive after the first read', async () => {
    expect(await today()).toEqual({});

    await archiveDb.saveArchiveYoung(archiveWithDay(JUNE_15, 1));
    expect(await today()).toEqual({ [JUNE_15]: { s: 1 } });

    await archiveDb.saveArchiveOld(archiveWithDay(JUNE_1, 2));
    expect(await today()).toEqual({
      [JUNE_15]: { s: 1 },
      [JUNE_1]: { s: 2 },
    });

    await archiveDb.saveArchivesAtomic(
      archiveWithDay(JUNE_16, 3),
      archiveWithDay(JUNE_15, 1),
    );
    expect(await today()).toEqual({
      [JUNE_16]: { s: 3 },
      [JUNE_15]: { s: 1 },
    });
  });

  it('never shows a day that moves to the archive as missing', async () => {
    const day = { [JUNE_15]: { s: 1 } };
    current$.next({ project: {}, tag: { TODAY: day } });
    const seen: unknown[] = [];
    const sub = service.state$.subscribe((state) => seen.push(state.tag['TODAY']));
    await today();

    await archiveDb.saveArchiveYoung(archiveWithDay(JUNE_15, 1));
    current$.next(initialTimeTrackingState);
    await today();
    sub.unsubscribe();

    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((tag) => JSON.stringify(tag) === JSON.stringify(day))).toBeTrue();
  });

  it('reads the archive once for several writes in a row', fakeAsync(() => {
    const load = spyOn(archiveDb, 'loadArchiveYoung').and.callFake(async () =>
      archiveWithDay(JUNE_15, load.calls.count()),
    );
    spyOn(archiveDb, 'loadArchiveOld').and.resolveTo(undefined);
    const { written$ } = TestBed.inject(ArchiveWriteNotifierService);
    let latest: unknown;
    const sub = service.state$.subscribe((state) => (latest = state.tag['TODAY']));
    tick();
    expect(latest).toEqual({ [JUNE_15]: { s: 1 } });

    for (let i = 0; i < 5; i++) {
      written$.next(STORE_NAMES.ARCHIVE_YOUNG);
      tick(50);
    }
    tick(1000);

    expect(load).toHaveBeenCalledTimes(2);
    expect(latest).toEqual({ [JUNE_15]: { s: 2 } });
    sub.unsubscribe();
  }));
});
