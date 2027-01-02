import { TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Action } from '@ngrx/store';
import { BehaviorSubject, of, Subject, Subscription, throwError } from 'rxjs';
import { CalendarIntegrationEffects } from './calendar-integration.effects';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { BannerService } from '../../../core/banner/banner.service';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { CalendarIntegrationService } from '../calendar-integration.service';
import { NavigateToTaskService } from '../../../core-ui/navigate-to-task/navigate-to-task.service';
import { IssueService } from '../../issue/issue.service';
import { DateService } from '../../../core/date/date.service';
import { TaskArchiveOrchestratorService } from '../../tasks/task-archive-orchestrator.service';
import { TranslateService, TranslateStore } from '@ngx-translate/core';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { selectCalendarProviders } from '../../issue/store/issue-provider.selectors';
import { IssueProviderCalendar } from '../../issue/issue.model';
import { CalendarIntegrationEvent } from '../calendar-integration.model';
import { selectTaskFeatureState } from '../../tasks/store/task.selectors';
import { initialTaskState } from '../../tasks/store/task.reducer';
import { Task, TaskState, TaskWithSubTasks } from '../../tasks/task.model';
import { IS_ONLINE$ } from '../../../util/is-online.token';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';

describe('CalendarIntegrationEffects pollChanges$ startup guard', () => {
  let effects: CalendarIntegrationEffects;
  let sub: Subscription;
  let addTaskFromIssueSpy: jasmine.Spy;
  let getAllIssueIdsSpy: jasmine.Spy;
  let getArchivedTasksSpy: jasmine.Spy;
  let todayDateStr$: BehaviorSubject<string>;
  let requestEvents$Spy: jasmine.Spy;
  let getCachedEventsSpy: jasmine.Spy;
  let isOnline$: BehaviorSubject<boolean>;
  let isInitialSyncDoneSyncSpy: jasmine.Spy;
  let isInSyncWindowSpy: jasmine.Spy;
  let unskipCalendarEventsSpy: jasmine.Spy;
  let skipCalendarEventsSpy: jasmine.Spy;
  let localActions$: Subject<Action>;
  let taskStateForSelector: TaskState & {
    dismissedCalendarAutoImportEventIdsByProvider?: Record<string, string[]>;
  };

  const PROVIDER_ID = 'ip-cal-1';

  const buildProvider = (
    overrides: Partial<IssueProviderCalendar> = {},
  ): IssueProviderCalendar =>
    ({
      id: PROVIDER_ID,
      issueProviderKey: 'ICAL',
      isEnabled: true,
      isAutoImportForCurrentDay: true,
      icalUrl: 'https://example.com/cal.ics',
      checkUpdatesEvery: 60 * 60 * 1000,
      showBannerBeforeThreshold: 2 * 60 * 60 * 1000,
      isReferenceCalendar: false,
      isDisabledForWebApp: false,
      filterIncludeRegex: null,
      filterExcludeRegex: null,
      ...overrides,
    }) as unknown as IssueProviderCalendar;

  const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
  const THIRTY_MINUTES_MS = 30 * 60 * 1000;

  // Default event start is far enough out that isCalenderEventDue is false,
  // so the import-only tests don't accidentally exercise the banner branch.
  const buildEvent = (
    id: string,
    overrides: Partial<CalendarIntegrationEvent> = {},
  ): CalendarIntegrationEvent => ({
    id,
    calProviderId: PROVIDER_ID,
    title: `Event ${id}`,
    start: Date.now() + SIX_HOURS_MS,
    duration: THIRTY_MINUTES_MS,
    issueProviderKey: 'ICAL',
    ...overrides,
  });

  const buildLinkedTask = (id: string, issueId: string): Task =>
    ({
      id,
      title: id,
      issueId,
      issueType: 'ICAL',
      issueProviderId: PROVIDER_ID,
    }) as Task;

  const setActiveTasks = (tasks: Task[]): void => {
    taskStateForSelector.ids = tasks.map((t) => t.id);
    taskStateForSelector.entities = Object.fromEntries(tasks.map((t) => [t.id, t]));
  };

  const getBannerIds = (): string[] =>
    (
      effects as unknown as {
        _currentlyShownBanners$: BehaviorSubject<{ id: string }[]>;
      }
    )._currentlyShownBanners$
      .getValue()
      .map((b) => b.id);

  beforeEach(() => {
    addTaskFromIssueSpy = jasmine.createSpy('addTaskFromIssue');
    getAllIssueIdsSpy = jasmine
      .createSpy('getAllIssueIdsForProviderEverywhere')
      .and.resolveTo([]);
    getArchivedTasksSpy = jasmine.createSpy('getArchivedTasks').and.resolveTo([]);
    requestEvents$Spy = jasmine
      .createSpy('requestEvents$')
      .and.returnValue(of([buildEvent('cal-evt-1')]));
    isInitialSyncDoneSyncSpy = jasmine
      .createSpy('isInitialSyncDoneSync')
      .and.returnValue(true);
    isInSyncWindowSpy = jasmine.createSpy('isInSyncWindow').and.returnValue(false);
    getCachedEventsSpy = jasmine.createSpy('getCachedEvents').and.returnValue([]);
    unskipCalendarEventsSpy = jasmine.createSpy('unskipCalendarEvents');
    skipCalendarEventsSpy = jasmine.createSpy('skipCalendarEvents');
    localActions$ = new Subject<Action>();
    isOnline$ = new BehaviorSubject<boolean>(true);

    todayDateStr$ = new BehaviorSubject<string>('2026-05-20');
    taskStateForSelector = { ...initialTaskState };

    TestBed.configureTestingModule({
      providers: [
        CalendarIntegrationEffects,
        provideMockStore({
          selectors: [
            { selector: selectCalendarProviders, value: [buildProvider()] },
            { selector: selectTaskFeatureState, value: taskStateForSelector },
          ],
        }),
        {
          provide: GlobalTrackingIntervalService,
          useValue: { todayDateStr$ },
        },
        {
          provide: BannerService,
          useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
        },
        {
          provide: TaskArchiveOrchestratorService,
          useValue: {
            getAllIssueIdsForProviderEverywhere: getAllIssueIdsSpy,
            getArchivedTasks: getArchivedTasksSpy,
          },
        },
        {
          provide: LocaleDatePipe,
          useValue: { transform: () => '' },
        },
        {
          provide: CalendarIntegrationService,
          useValue: {
            requestEvents$: requestEvents$Spy,
            getCachedEvents: getCachedEventsSpy,
            unskipCalendarEvents: unskipCalendarEventsSpy,
            skipCalendarEvents: skipCalendarEventsSpy,
            skippedEventIds$: new BehaviorSubject<string[]>([]),
          },
        },
        {
          provide: NavigateToTaskService,
          useValue: jasmine.createSpyObj('NavigateToTaskService', ['navigate']),
        },
        {
          provide: IssueService,
          useValue: { addTaskFromIssue: addTaskFromIssueSpy },
        },
        {
          provide: DateService,
          useValue: { isToday: () => true },
        },
        {
          provide: TranslateService,
          useValue: { instant: (k: string) => k, get: (k: string) => of(k) },
        },
        { provide: TranslateStore, useValue: {} },
        {
          provide: SyncTriggerService,
          useValue: { isInitialSyncDoneSync: isInitialSyncDoneSyncSpy },
        },
        {
          provide: HydrationStateService,
          useValue: { isInSyncWindow: isInSyncWindowSpy },
        },
        { provide: IS_ONLINE$, useValue: isOnline$ },
        { provide: LOCAL_ACTIONS, useValue: localActions$ },
      ],
    });

    effects = TestBed.inject(CalendarIntegrationEffects);
  });

  afterEach(() => {
    sub?.unsubscribe();
    // overrideSelector() mutates the globally memoized selector, so without this
    // every later spec in the Karma run would read this empty task state.
    TestBed.inject(MockStore).resetSelectors();
  });

  it('imports a today event when first sync is done and we are NOT in a sync window', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(true);
    isInSyncWindowSpy.and.returnValue(false);

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).toHaveBeenCalledTimes(1);
    expect(addTaskFromIssueSpy.calls.mostRecent().args[0]).toEqual(
      jasmine.objectContaining({
        issueProviderId: PROVIDER_ID,
        issueDataReduced: jasmine.objectContaining({ id: 'cal-evt-1' }),
        isForceDefaultProject: true,
        // Automatic auto-import must not inherit the active context's tag (#8673).
        isAutoImport: true,
      }),
    );
  }));

  it('routes auto-import through the configured calendar provider', fakeAsync(() => {
    const eventStart = new Date('2026-05-20T12:00:00Z').getTime();
    const event = buildEvent('priority-event', { start: eventStart });
    const provider = buildProvider({ defaultTaskPriority: 3 });
    TestBed.inject(MockStore).overrideSelector(selectCalendarProviders, [provider]);
    TestBed.inject(MockStore).refreshState();
    requestEvents$Spy.and.returnValue(of([event]));
    spyOn(TestBed.inject(DateService), 'isToday').and.callFake(
      (start: number) => start === eventStart,
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        issueProviderKey: 'ICAL',
        issueProviderId: provider.id,
        issueDataReduced: event,
        isAutoImport: true,
      }),
    );
  }));

  it('does NOT auto-import an event dismissed by deleting its task', fakeAsync(() => {
    taskStateForSelector.dismissedCalendarAutoImportEventIdsByProvider = {
      [PROVIDER_ID]: ['legacy-cal-evt-1'],
    };
    requestEvents$Spy.and.returnValue(
      of([buildEvent('cal-evt-1', { legacyIds: ['legacy-cal-evt-1'] })]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
  }));

  it('keeps calendar event dismissals scoped to their provider', fakeAsync(() => {
    taskStateForSelector.dismissedCalendarAutoImportEventIdsByProvider = {
      another_provider: ['cal-evt-1'],
    };

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).toHaveBeenCalledTimes(1);
  }));

  it('does NOT import while the initial sync has not completed (cold-start race)', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    isInSyncWindowSpy.and.returnValue(false);

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
  }));

  it('does NOT import while we are inside the sync window (applying remote ops / post-sync cooldown)', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(true);
    isInSyncWindowSpy.and.returnValue(true);

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
  }));

  it('does NOT import if the sync window opens during the IDB-read await (post-await race)', fakeAsync(() => {
    // Gate is open at the start...
    isInitialSyncDoneSyncSpy.and.returnValue(true);
    isInSyncWindowSpy.and.returnValue(false);

    // ...but the IDB read yields and a tab-resume opens a sync window before
    // the import loop runs. The second guard inside the tap must catch this.
    getAllIssueIdsSpy.and.callFake(async () => {
      isInSyncWindowSpy.and.returnValue(true);
      return [];
    });

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
  }));

  it('does NOT import if the event is dismissed during the IDB-read await', fakeAsync(() => {
    getAllIssueIdsSpy.and.callFake(async () => {
      taskStateForSelector.dismissedCalendarAutoImportEventIdsByProvider = {
        [PROVIDER_ID]: ['cal-evt-1'],
      };
      return [];
    });

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
  }));

  it('still queues the banner branch when the import branch is gated off', fakeAsync(() => {
    // Import gate closed
    isInitialSyncDoneSyncSpy.and.returnValue(true);
    isInSyncWindowSpy.and.returnValue(true);

    // Event starts in 30min — within showBannerBeforeThreshold (2h), so
    // isCalenderEventDue is true and the banner branch should fire.
    requestEvents$Spy.and.returnValue(
      of([buildEvent('cal-evt-due', { start: Date.now() + THIRTY_MINUTES_MS })]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
    // The banner branch pushes onto _currentlyShownBanners$. Asserting that
    // BehaviorSubject's value is the cleanest pin on "banner branch is
    // unaffected by the sync guard".
    const banners = (
      effects as unknown as {
        _currentlyShownBanners$: BehaviorSubject<{ id: string }[]>;
      }
    )._currentlyShownBanners$.getValue();
    expect(banners.length).toBe(1);
    expect(banners[0].id).toBe('cal-evt-due');
  }));

  it('does NOT queue the banner branch for an event already linked to an archived task', fakeAsync(() => {
    // Import gate closed: this pins the banner branch itself, not auto-import.
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    getArchivedTasksSpy.and.resolveTo([
      buildLinkedTask('archived-task', 'cal-evt-archived'),
    ]);

    requestEvents$Spy.and.returnValue(
      of([
        buildEvent('cal-evt-archived', {
          start: Date.now() + THIRTY_MINUTES_MS,
        }),
      ]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(getArchivedTasksSpy).toHaveBeenCalledTimes(1);
    expect(getAllIssueIdsSpy).not.toHaveBeenCalled();
    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();

    const banners = (
      effects as unknown as {
        _currentlyShownBanners$: BehaviorSubject<{ id: string }[]>;
      }
    )._currentlyShownBanners$.getValue();
    expect(banners.length).toBe(0);
  }));

  it('still queues the banner branch for an event linked to an active task', fakeAsync(() => {
    // Import gate closed: this pins active linked task banner behavior.
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    // An archived copy of the same event does not hide it: the active task wins.
    setActiveTasks([buildLinkedTask('active-task', 'cal-evt-active')]);
    getArchivedTasksSpy.and.resolveTo([
      buildLinkedTask('old-archived-task', 'cal-evt-active'),
    ]);

    requestEvents$Spy.and.returnValue(
      of([
        buildEvent('cal-evt-active', {
          start: Date.now() + THIRTY_MINUTES_MS,
        }),
      ]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(addTaskFromIssueSpy).not.toHaveBeenCalled();

    const banners = (
      effects as unknown as {
        _currentlyShownBanners$: BehaviorSubject<{ id: string }[]>;
      }
    )._currentlyShownBanners$.getValue();
    expect(banners.length).toBe(1);
    expect(banners[0].id).toBe('cal-evt-active');
  }));

  it('removes an already queued banner when its event becomes linked to an archived task', fakeAsync(() => {
    // Import gate closed: this pins the banner queue reconciliation itself.
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    getArchivedTasksSpy.and.resolveTo([
      buildLinkedTask('archived-task', 'cal-evt-stale'),
    ]);

    const event = buildEvent('cal-evt-stale', {
      start: Date.now() + THIRTY_MINUTES_MS,
    });
    (
      effects as unknown as {
        _currentlyShownBanners$: BehaviorSubject<
          {
            id: string;
            calEv: CalendarIntegrationEvent;
            calProvider: IssueProviderCalendar;
          }[]
        >;
      }
    )._currentlyShownBanners$.next([
      { id: event.id, calEv: event, calProvider: buildProvider() },
    ]);
    requestEvents$Spy.and.returnValue(of([event]));

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    const banners = (
      effects as unknown as {
        _currentlyShownBanners$: BehaviorSubject<{ id: string }[]>;
      }
    )._currentlyShownBanners$.getValue();
    expect(banners.length).toBe(0);
  }));

  it('hides a due event whose archived task was linked through a legacy event id', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    getArchivedTasksSpy.and.resolveTo([buildLinkedTask('archived-task', 'legacy-id')]);
    requestEvents$Spy.and.returnValue(
      of([
        buildEvent('cal-evt-new-id', {
          start: Date.now() + THIRTY_MINUTES_MS,
          legacyIds: ['legacy-id'],
        }),
      ]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(getBannerIds()).toEqual([]);
  }));

  it('reads the archive once per check for all due events', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    requestEvents$Spy.and.returnValue(
      of(
        ['a', 'b', 'c'].map((id) =>
          buildEvent(`cal-evt-${id}`, {
            start: Date.now() + THIRTY_MINUTES_MS,
            legacyIds: [`legacy-${id}`],
          }),
        ),
      ),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(getArchivedTasksSpy).toHaveBeenCalledTimes(1);
    expect(getBannerIds()).toEqual(['cal-evt-a', 'cal-evt-b', 'cal-evt-c']);
  }));

  it('does not read the archive while every due event has an active task', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    setActiveTasks([buildLinkedTask('active-task', 'cal-evt-active')]);
    requestEvents$Spy.and.returnValue(
      of([
        buildEvent('cal-evt-active', {
          start: Date.now() + THIRTY_MINUTES_MS,
          legacyIds: ['legacy-id'],
        }),
      ]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(getArchivedTasksSpy).not.toHaveBeenCalled();
    expect(getBannerIds()).toEqual(['cal-evt-active']);
  }));

  it('does not read the archive while no event is due', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(false);

    sub = effects.pollChanges$.subscribe();
    tick(0);
    flush();

    expect(getArchivedTasksSpy).not.toHaveBeenCalled();
  }));

  it('shows the banner for an event that only comes due hours after the app started', fakeAsync(() => {
    isInitialSyncDoneSyncSpy.and.returnValue(false);
    const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
    requestEvents$Spy.and.returnValue(
      of([buildEvent('cal-evt-later', { start: Date.now() + FIVE_HOURS_MS })]),
    );

    sub = effects.pollChanges$.subscribe();
    tick(0);
    expect(getBannerIds()).toEqual([]);

    // Within the provider's 2 h showBannerBeforeThreshold three hours later.
    const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
    tick(THREE_HOURS_MS + 60_000);

    expect(getBannerIds()).toEqual(['cal-evt-later']);
    sub.unsubscribe();
  }));

  describe('unskipEventsOfDeletedTasks$', () => {
    const buildTask = (id: string, issueType?: 'ICAL' | 'JIRA'): Task =>
      ({
        id,
        issueId: `${id}-issue`,
        issueType,
        issueProviderId: issueType && PROVIDER_ID,
      }) as Task;

    beforeEach(() => {
      sub = effects.unskipEventsOfDeletedTasks$.subscribe();
    });

    it('unskips the events of a deleted task and its subtasks', () => {
      const task = {
        ...buildTask('parent', 'ICAL'),
        subTasks: [buildTask('sub', 'ICAL'), buildTask('other', 'JIRA')],
      } as TaskWithSubTasks;

      localActions$.next(TaskSharedActions.deleteTask({ task }));

      expect(unskipCalendarEventsSpy).toHaveBeenCalledOnceWith([
        'parent-issue',
        'sub-issue',
      ]);
    });

    it('handles a deleted task without a subTasks array', () => {
      const task = buildTask('parent', 'ICAL') as TaskWithSubTasks;

      localActions$.next(TaskSharedActions.deleteTask({ task }));

      expect(unskipCalendarEventsSpy).toHaveBeenCalledOnceWith(['parent-issue']);
    });

    it('unskips the events of bulk deleted tasks', () => {
      const tasks = [buildTask('a', 'ICAL'), buildTask('b')];

      localActions$.next(TaskSharedActions.deleteTasks({ taskIds: ['a', 'b'], tasks }));

      expect(unskipCalendarEventsSpy).toHaveBeenCalledOnceWith(['a-issue']);
    });
  });

  describe('skipEventsOfRestoredTasks$', () => {
    const buildTask = (id: string, issueType?: 'ICAL' | 'JIRA'): Task =>
      ({
        id,
        issueId: `${id}-issue`,
        issueType,
        issueProviderId: issueType && PROVIDER_ID,
      }) as Task;

    const restore = (task: TaskWithSubTasks): void => {
      localActions$.next(
        TaskSharedActions.restoreDeletedTask({
          task,
          tagTaskIdMap: {},
          deletedTaskEntities: { [task.id]: task },
        }),
      );
    };

    beforeEach(() => {
      sub = effects.skipEventsOfRestoredTasks$.subscribe();
    });

    it('skips the events of a restored task and its subtasks', () => {
      const task = {
        ...buildTask('parent', 'ICAL'),
        subTasks: [buildTask('sub', 'ICAL'), buildTask('other', 'JIRA')],
      } as TaskWithSubTasks;

      restore(task);

      expect(skipCalendarEventsSpy).toHaveBeenCalledOnceWith([
        'parent-issue',
        'sub-issue',
      ]);
    });

    it('handles a restored task without a subTasks array', () => {
      restore(buildTask('parent', 'ICAL') as TaskWithSubTasks);

      expect(skipCalendarEventsSpy).toHaveBeenCalledOnceWith(['parent-issue']);
    });

    it('skips the events of a task restored through restoreTask', () => {
      localActions$.next(
        TaskSharedActions.restoreTask({
          task: buildTask('parent', 'ICAL'),
          subTasks: [buildTask('sub', 'ICAL'), buildTask('other', 'JIRA')],
        }),
      );

      expect(skipCalendarEventsSpy).toHaveBeenCalledOnceWith([
        'parent-issue',
        'sub-issue',
      ]);
    });
  });

  describe('offline', () => {
    it('shows banners from cached events when offline at start, without importing or requesting', fakeAsync(() => {
      isOnline$.next(false);
      getCachedEventsSpy.and.returnValue([
        buildEvent('cached-due', { start: Date.now() + THIRTY_MINUTES_MS }),
      ]);

      sub = effects.pollChanges$.subscribe();
      tick(0);
      flush();

      expect(requestEvents$Spy).not.toHaveBeenCalled();
      expect(getCachedEventsSpy).toHaveBeenCalledWith(PROVIDER_ID);
      expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
      expect(getBannerIds()).toEqual(['cached-due']);
    }));

    it('fetches and imports once the connection is back', fakeAsync(() => {
      isOnline$.next(false);
      sub = effects.pollChanges$.subscribe();
      tick(0);
      flush();
      expect(requestEvents$Spy).not.toHaveBeenCalled();

      isOnline$.next(true);
      tick(0);
      flush();

      expect(requestEvents$Spy).toHaveBeenCalledTimes(1);
      expect(addTaskFromIssueSpy).toHaveBeenCalledTimes(1);
    }));

    it('falls back to cached events for banners only when the request fails', fakeAsync(() => {
      requestEvents$Spy.and.returnValue(throwError(() => new Error('offline')));
      getCachedEventsSpy.and.returnValue([
        buildEvent('cached-due', { start: Date.now() + THIRTY_MINUTES_MS }),
      ]);

      sub = effects.pollChanges$.subscribe();
      tick(0);
      flush();

      expect(addTaskFromIssueSpy).not.toHaveBeenCalled();
      expect(getBannerIds()).toEqual(['cached-due']);
    }));
  });
});
