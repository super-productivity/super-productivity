import { MatDialog } from '@angular/material/dialog';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { DialogEditIssueProviderComponent } from '../../issue/dialog-edit-issue-provider/dialog-edit-issue-provider.component';
import { T } from '../../../t.const';
import { TestBed, fakeAsync, tick, flush, flushMicrotasks } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Subject, of, Subscription } from 'rxjs';
import { TimeBlockSyncEffects, COALESCE_MS } from './time-block-sync.effects';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { TaskService } from '../../tasks/task.service';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { SnackService } from '../../../core/snack/snack.service';
import { markAutomaticAction } from './automatic-actions';
import { TimeBlockDeleteSidecarService } from './time-block-delete-sidecar.service';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { selectEnabledIssueProviders } from '../../issue/store/issue-provider.selectors';
import { ICAL_TYPE } from '../../issue/issue.const';
import {
  DEFAULT_TASK,
  Task,
  TaskWithDueDay,
  TaskWithDueTime,
  TaskWithSubTasks,
} from '../../tasks/task.model';
import {
  selectAllTasksWithDueTimeSorted,
  selectAllUndoneTasksWithDueDay,
} from '../../tasks/store/task.selectors';
import { ISSUE_PROVIDER_DEFAULT_COMMON_CFG } from '../../issue/issue.const';
import { IssueProviderPluginType } from '../../issue/issue.model';
import { IssueProviderActions } from '../../issue/store/issue-provider.actions';
import { PlannerActions } from '../../planner/store/planner.actions';
import { DateService } from '../../../core/date/date.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { WorkContextType } from '../../work-context/work-context.model';
import { TASK_FEATURE_NAME } from '../../tasks/store/task.reducer';

describe('TimeBlockSyncEffects', () => {
  let effects: TimeBlockSyncEffects;
  let actions$: Subject<any>;
  let sub: Subscription;
  let upsertEventSpy: jasmine.Spy;
  let deleteEventSpy: jasmine.Spy;
  let upsertAllDayEventSpy: jasmine.Spy;
  let timeBlockDef: Record<string, jasmine.Spy>;
  let bulkDeleteSidecarDayOnlyIds: string[];
  /** Whether issue providers other than `provider` are calendars. */
  let isCalendarPlugin: boolean;
  let getByIdOnce$Spy: jasmine.Spy;
  let store: MockStore;
  let provider: IssueProviderPluginType;
  let bulkDeleteSidecarIds: string[];
  let oauthTokensSpy: jasmine.Spy;
  let configFields: Array<{ type: string }>;

  const createTask = (id: string, partial: Partial<Task> = {}): Task => ({
    ...DEFAULT_TASK,
    id,
    projectId: 'project-1',
    title: `Task ${id}`,
    dueWithTime: new Date('2026-05-14T15:00:00Z').getTime(),
    timeEstimate: 30 * 60 * 1000,
    timeSpent: 0,
    ...partial,
  });

  beforeEach(() => {
    actions$ = new Subject<any>();
    upsertEventSpy = jasmine.createSpy('upsertEvent').and.resolveTo(undefined);
    deleteEventSpy = jasmine.createSpy('deleteEvent').and.resolveTo(undefined);
    upsertAllDayEventSpy = jasmine
      .createSpy('upsertAllDayEvent')
      .and.resolveTo(undefined);
    timeBlockDef = {
      upsertEvent: upsertEventSpy,
      upsertAllDayEvent: upsertAllDayEventSpy,
      deleteEvent: deleteEventSpy,
    };
    bulkDeleteSidecarDayOnlyIds = [];
    isCalendarPlugin = true;
    getByIdOnce$Spy = jasmine
      .createSpy('getByIdOnce$')
      .and.callFake((id: string) => of(createTask(id)));

    provider = {
      ...ISSUE_PROVIDER_DEFAULT_COMMON_CFG,
      isEnabled: true,
      pluginId: 'google-calendar-provider',
      id: 'ip-1',
      issueProviderKey: 'plugin:google-calendar',
      pluginConfig: { isAutoTimeBlock: true },
    };
    bulkDeleteSidecarIds = [];
    oauthTokensSpy = jasmine.createSpy('restoreAndCheckOAuthTokens').and.resolveTo(true);
    configFields = [{ type: 'oauthButton' }];

    TestBed.configureTestingModule({
      providers: [
        TimeBlockSyncEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          initialState: { [TASK_FEATURE_NAME]: { ids: [], entities: {} } },
          selectors: [
            { selector: selectEnabledIssueProviders, value: [provider] },
            { selector: selectAllTasksWithDueTimeSorted, value: [] },
            { selector: selectAllUndoneTasksWithDueDay, value: [] },
          ],
        }),
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        {
          provide: PluginBridgeService,
          useValue: { restoreAndCheckOAuthTokens: oauthTokensSpy },
        },
        { provide: TaskService, useValue: { getByIdOnce$: getByIdOnce$Spy } },
        {
          provide: PluginIssueProviderRegistryService,
          useValue: {
            getConfigFields: () => configFields,
            getProvider: (key: string) => {
              if (key === 'plugin:other-calendar') {
                return {
                  pluginId: 'other-calendar',
                  useAgendaView: true,
                  definition: {
                    getHeaders: () => ({}),
                  },
                  allowPrivateNetwork: false,
                };
              }
              if (key === 'plugin:linear-issue-provider') {
                return {
                  pluginId: 'linear-issue-provider',
                  useAgendaView: false,
                  definition: {
                    getHeaders: () => ({}),
                  },
                  allowPrivateNetwork: false,
                };
              }
              return {
                pluginId: 'google-calendar-provider',
                definition: {
                  getHeaders: () => ({}),
                  timeBlock:
                    key === provider.issueProviderKey || isCalendarPlugin
                      ? timeBlockDef
                      : undefined,
                },
                allowPrivateNetwork: false,
              };
            },
          },
        },
        {
          provide: PluginHttpService,
          useValue: { createHttpHelper: () => ({}) },
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          provide: TimeBlockDeleteSidecarService,
          useValue: {
            consume: () => bulkDeleteSidecarIds,
            consumeDayOnly: () => bulkDeleteSidecarDayOnlyIds,
          },
        },
        {
          provide: DateService,
          useValue: { todayStr: () => getDbDateStr() },
        },
        { provide: LOCAL_ACTIONS, useValue: actions$ },
      ],
    });

    effects = TestBed.inject(TimeBlockSyncEffects);
    store = TestBed.inject(MockStore);
    sub = effects.upsertOnTaskChange$.subscribe();
    // The effect compares the last two states; the real store emits one per action.
    store.refreshState();
  });

  const publishConfig = (): void => {
    store.overrideSelector(selectEnabledIssueProviders, [{ ...provider }]);
    store.refreshState();
  };

  const startBackfill = (): Subscription => {
    store.overrideSelector(selectEnabledIssueProviders, []);
    store.refreshState();
    const subscription = effects.backfillOnAutoTimeBlockEnabled$.subscribe();
    publishConfig();
    return subscription;
  };

  afterEach(() => {
    sub?.unsubscribe();
  });

  it('offers Connect for missing provider credentials and opens that provider settings', async () => {
    let actionFn: () => Promise<void> = async () => undefined;
    // The dialog is imported lazily, and a dynamic import() does not resolve
    // under fakeAsync, so only the debounced part runs in the fake zone.
    fakeAsync(() => {
      oauthTokensSpy.and.resolveTo(false);
      upsertEventSpy.and.rejectWith(new Error('Not authenticated'));
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { title: 'New' } },
        }),
      );
      tick(COALESCE_MS);

      const snack = (TestBed.inject(SnackService).open as jasmine.Spy).calls.mostRecent()
        .args[0];
      expect(snack.actionStr).toEqual(jasmine.any(String));
      expect(oauthTokensSpy).toHaveBeenCalledOnceWith(
        'google-calendar-provider',
        provider.id,
      );
      actionFn = snack.actionFn;
      flush();
    })();

    await actionFn();
    expect(TestBed.inject(MatDialog).open).toHaveBeenCalledOnceWith(
      DialogEditIssueProviderComponent,
      {
        restoreFocus: true,
        data: { issueProvider: provider },
      },
    );
  });

  for (const hasOAuth of [true, false]) {
    it(`keeps the plain error for ${hasOAuth ? 'an authenticated' : 'a non-OAuth'} provider`, fakeAsync(() => {
      if (!hasOAuth) configFields = [];
      upsertEventSpy.and.rejectWith(new Error('API failure'));
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { title: 'New' } },
        }),
      );
      tick(COALESCE_MS);

      expect(TestBed.inject(SnackService).open).toHaveBeenCalledOnceWith({
        type: 'ERROR',
        msg: T.F.CALENDARS.S.TIME_BLOCK_ERROR,
        translateParams: { errTxt: 'API failure' },
      });
      expect(TestBed.inject(MatDialog).open).not.toHaveBeenCalled();
      if (!hasOAuth) expect(oauthTokensSpy).not.toHaveBeenCalled();
      flush();
    }));
  }

  it('coalesces a burst of changes for one task into a single upsert', fakeAsync(() => {
    const task = createTask('task-1');
    actions$.next(
      TaskSharedActions.reScheduleTaskWithTime({
        task,
        dueWithTime: task.dueWithTime!,
        isMoveToBacklog: false,
      }),
    );
    actions$.next(
      TaskSharedActions.updateTask({ task: { id: 'task-1', changes: { title: 'New' } } }),
    );
    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { timeEstimate: 60 * 60 * 1000 } },
      }),
    );

    tick(COALESCE_MS);

    expect(upsertEventSpy).toHaveBeenCalledTimes(1);
    expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('task-1');
    flush();
  }));

  it('does not create a time-block mirror for a task imported from the same provider (#9206)', fakeAsync(() => {
    const task = createTask('task-1', {
      issueId: 'primary::event-1',
      issueProviderId: provider.id,
      issueType: 'plugin:google-calendar',
    });
    getByIdOnce$Spy.and.returnValue(of(task));

    actions$.next(
      TaskSharedActions.scheduleTaskWithTime({
        task,
        dueWithTime: task.dueWithTime!,
        isMoveToBacklog: false,
      }),
    );
    tick(COALESCE_MS);

    expect(upsertEventSpy).not.toHaveBeenCalled();
    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(deleteEventSpy.calls.mostRecent().args[0]).toBe(task.id);
    flush();
  }));

  it('does not create a time block for a task imported from an iCal calendar (#12524)', fakeAsync(() => {
    const task = createTask('task-1', {
      issueId: 'ical-uid-1',
      issueProviderId: 'ical-1',
      issueType: ICAL_TYPE,
    });
    getByIdOnce$Spy.and.returnValue(of(task));

    actions$.next(
      TaskSharedActions.scheduleTaskWithTime({
        task,
        dueWithTime: task.dueWithTime!,
        isMoveToBacklog: false,
      }),
    );
    tick(COALESCE_MS);

    expect(upsertEventSpy).not.toHaveBeenCalled();
    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(deleteEventSpy.calls.mostRecent().args[0]).toBe(task.id);
    flush();
  }));

  it('deletes a pre-existing time block when a calendar poll updates an iCal task (#12524)', fakeAsync(() => {
    const task = createTask('task-1', {
      issueId: 'ical-uid-1',
      issueProviderId: 'ical-1',
      issueType: ICAL_TYPE,
    });
    getByIdOnce$Spy.and.returnValue(of(task));

    actions$.next(
      TaskSharedActions.updateTask({
        task: {
          id: task.id,
          changes: { title: 'Moved to 14:00', issueWasUpdated: true },
        },
      }),
    );
    tick(COALESCE_MS);

    expect(upsertEventSpy).not.toHaveBeenCalled();
    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(deleteEventSpy.calls.mostRecent().args[0]).toBe(task.id);
    flush();
  }));

  it('does not create a time block for a task imported from another calendar plugin (#12524)', fakeAsync(() => {
    for (const issueType of ['plugin:other-calendar', 'plugin:google-calendar']) {
      const task = createTask(`task-${issueType}`, {
        issueId: 'other-calendar::event-1',
        issueProviderId: 'ip-2',
        issueType: issueType as Task['issueType'],
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(
        TaskSharedActions.scheduleTaskWithTime({
          task,
          dueWithTime: task.dueWithTime!,
          isMoveToBacklog: false,
        }),
      );
      tick(COALESCE_MS);
    }

    expect(upsertEventSpy).not.toHaveBeenCalled();
    expect(deleteEventSpy).toHaveBeenCalledTimes(2);
    flush();
  }));

  it('still creates a time block for a task imported from a non-calendar issue provider', fakeAsync(() => {
    isCalendarPlugin = false;
    const cases: Array<{ issueType: Task['issueType']; issueProviderId: string }> = [
      { issueType: 'GITHUB', issueProviderId: 'gh-1' },
      { issueType: 'CALDAV', issueProviderId: 'caldav-todo-1' },
      { issueType: 'plugin:linear-issue-provider', issueProviderId: 'linear-1' },
    ];
    for (const { issueType, issueProviderId } of cases) {
      const task = createTask(`task-${issueProviderId}`, {
        issueId: 'issue-1',
        issueProviderId,
        issueType,
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(
        TaskSharedActions.scheduleTaskWithTime({
          task,
          dueWithTime: task.dueWithTime!,
          isMoveToBacklog: false,
        }),
      );
      tick(COALESCE_MS);
    }

    expect(upsertEventSpy).toHaveBeenCalledTimes(cases.length);
    flush();
  }));

  it('still deletes a legacy mirror when a same-provider or iCal task is deleted', fakeAsync(() => {
    const deleteSub = effects.deleteOnTaskDelete$.subscribe();
    const sameProviderTask = {
      ...createTask('task-1', {
        issueId: 'primary::event-1',
        issueProviderId: provider.id,
        issueType: 'plugin:google-calendar',
      }),
      subTasks: [],
    };
    const icalTask = {
      ...createTask('task-2', {
        issueId: 'ical-uid-2',
        issueProviderId: 'ical-1',
        issueType: ICAL_TYPE,
      }),
      subTasks: [],
    };

    actions$.next(TaskSharedActions.deleteTask({ task: sameProviderTask }));
    actions$.next(TaskSharedActions.deleteTask({ task: icalTask }));
    flushMicrotasks();

    expect(deleteEventSpy).toHaveBeenCalledTimes(2);
    expect(deleteEventSpy.calls.allArgs().map((a) => a[0])).toEqual(['task-1', 'task-2']);
    deleteSub.unsubscribe();
    flush();
  }));

  // The keyboard-delete path passes a subtask row's raw entity (#9280).
  it('deletes the block of a deleted subtask that has no subTasks property', fakeAsync(() => {
    const deleteSub = effects.deleteOnTaskDelete$.subscribe();
    const rawSubtask = createTask('sub-1', { parentId: 'parent' }) as TaskWithSubTasks;

    actions$.next(TaskSharedActions.deleteTask({ task: rawSubtask }));
    flushMicrotasks();

    expect(deleteEventSpy.calls.allArgs().map(([id]) => id)).toEqual(['sub-1']);
    deleteSub.unsubscribe();
    flush();
  }));

  it('coalesces independently per task', fakeAsync(() => {
    actions$.next(
      TaskSharedActions.updateTask({ task: { id: 'task-1', changes: { title: 'A' } } }),
    );
    actions$.next(
      TaskSharedActions.updateTask({ task: { id: 'task-2', changes: { title: 'B' } } }),
    );
    actions$.next(
      TaskSharedActions.updateTask({ task: { id: 'task-1', changes: { title: 'A2' } } }),
    );

    tick(COALESCE_MS);

    expect(upsertEventSpy).toHaveBeenCalledTimes(2);
    const ids = upsertEventSpy.calls.allArgs().map((a) => a[0]);
    expect(ids).toContain('task-1');
    expect(ids).toContain('task-2');
    flush();
  }));

  it('ignores updateTask without a synced field change', fakeAsync(() => {
    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { notes: 'irrelevant' } },
      }),
    );

    tick(COALESCE_MS);

    expect(upsertEventSpy).not.toHaveBeenCalled();
    flush();
  }));

  it('does not debounce or replay task changes when auto time-blocking is disabled', fakeAsync(() => {
    provider.pluginConfig = { isAutoTimeBlock: false };

    actions$.next(
      TaskSharedActions.updateTask({ task: { id: 'task-1', changes: { title: 'X' } } }),
    );
    provider.pluginConfig = { isAutoTimeBlock: true };
    tick(COALESCE_MS);

    expect(getByIdOnce$Spy).not.toHaveBeenCalled();
    expect(upsertEventSpy).not.toHaveBeenCalled();
    flush();
  }));

  it('skips the upsert when the task has no dueWithTime after debounce', fakeAsync(() => {
    getByIdOnce$Spy.and.callFake((id: string) =>
      of(createTask(id, { dueWithTime: null })),
    );

    actions$.next(
      TaskSharedActions.updateTask({ task: { id: 'task-1', changes: { title: 'X' } } }),
    );

    tick(COALESCE_MS);

    expect(upsertEventSpy).not.toHaveBeenCalled();
    flush();
  }));

  it('upserts on applyShortSyntax only when it carries scheduling info', fakeAsync(() => {
    const task = createTask('task-1');

    // No schedulingInfo.dueWithTime → must not trigger an upsert.
    actions$.next(
      TaskSharedActions.applyShortSyntax({ task, taskChanges: { title: 'renamed' } }),
    );
    tick(COALESCE_MS);
    expect(upsertEventSpy).not.toHaveBeenCalled();

    // With schedulingInfo.dueWithTime → triggers an upsert.
    actions$.next(
      TaskSharedActions.applyShortSyntax({
        task,
        taskChanges: {},
        schedulingInfo: { dueWithTime: task.dueWithTime! },
      }),
    );
    tick(COALESCE_MS);
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);
    expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('task-1');
    flush();
  }));

  it('serializes a late change behind an in-flight upsert and writes the final state last', fakeAsync(() => {
    let currentTitle = 'first';
    let resolveFirstUpsert!: () => void;
    let upsertCallNr = 0;
    getByIdOnce$Spy.and.callFake((id: string) =>
      of(createTask(id, { title: currentTitle })),
    );
    upsertEventSpy.and.callFake(() => {
      upsertCallNr++;
      if (upsertCallNr === 1) {
        return new Promise<void>((resolve) => {
          resolveFirstUpsert = resolve;
        });
      }
      return Promise.resolve();
    });

    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { title: 'first' } },
      }),
    );
    tick(COALESCE_MS);
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);
    expect(upsertEventSpy.calls.mostRecent().args[1].title).toBe('first');

    currentTitle = 'second';
    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { title: 'second' } },
      }),
    );
    tick(COALESCE_MS);

    expect(upsertEventSpy).toHaveBeenCalledTimes(1);

    resolveFirstUpsert();
    flushMicrotasks();

    expect(upsertEventSpy).toHaveBeenCalledTimes(2);
    expect(upsertEventSpy.calls.mostRecent().args[1].title).toBe('second');
    flush();
  }));

  it('runs a queued delete after an in-flight upsert so unschedule wins', fakeAsync(() => {
    const deleteSub = effects.deleteOnUnschedule$.subscribe();
    let resolveFirstUpsert!: () => void;
    upsertEventSpy.and.returnValue(
      new Promise<void>((resolve) => {
        resolveFirstUpsert = resolve;
      }),
    );

    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { title: 'first' } },
      }),
    );
    tick(COALESCE_MS);
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);

    actions$.next(TaskSharedActions.unscheduleTask({ id: 'task-1' }));
    expect(deleteEventSpy).not.toHaveBeenCalled();

    resolveFirstUpsert();
    flushMicrotasks();

    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(deleteEventSpy.calls.mostRecent().args[0]).toBe('task-1');
    deleteSub.unsubscribe();
    flush();
  }));

  it('keeps a queued delete when a later field update is no-op because the task is unscheduled', fakeAsync(() => {
    const deleteSub = effects.deleteOnUnschedule$.subscribe();
    let currentDueWithTime: number | null = new Date('2026-05-14T15:00:00Z').getTime();
    let resolveFirstUpsert!: () => void;
    getByIdOnce$Spy.and.callFake((id: string) =>
      of(createTask(id, { dueWithTime: currentDueWithTime })),
    );
    upsertEventSpy.and.returnValue(
      new Promise<void>((resolve) => {
        resolveFirstUpsert = resolve;
      }),
    );

    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { title: 'first' } },
      }),
    );
    tick(COALESCE_MS);
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);

    currentDueWithTime = null;
    actions$.next(TaskSharedActions.unscheduleTask({ id: 'task-1' }));
    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { title: 'after unschedule' } },
      }),
    );
    tick(COALESCE_MS);
    expect(deleteEventSpy).not.toHaveBeenCalled();

    resolveFirstUpsert();
    flushMicrotasks();

    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);
    deleteSub.unsubscribe();
    flush();
  }));

  it('queues backfill upserts so a later unschedule delete still wins', fakeAsync(() => {
    const backfillSub = startBackfill();
    const deleteSub = effects.deleteOnUnschedule$.subscribe();
    const oneHourMs = 60 * 60 * 1000;
    const dueWithTime = Date.now() + oneHourMs;
    let currentDueWithTime: number | null = dueWithTime;
    let resolveBackfillUpsert!: () => void;
    store.overrideSelector(selectAllTasksWithDueTimeSorted, [
      createTask('task-1', { dueWithTime }) as TaskWithDueTime,
    ]);
    store.refreshState();
    getByIdOnce$Spy.and.callFake((id: string) =>
      of(createTask(id, { dueWithTime: currentDueWithTime })),
    );
    upsertEventSpy.and.returnValue(
      new Promise<void>((resolve) => {
        resolveBackfillUpsert = resolve;
      }),
    );

    actions$.next(
      IssueProviderActions.updateIssueProvider({
        issueProvider: {
          id: 'ip-1',
          changes: { pluginConfig: { isAutoTimeBlock: true } },
        },
      }),
    );
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);

    currentDueWithTime = null;
    actions$.next(TaskSharedActions.unscheduleTask({ id: 'task-1' }));
    expect(deleteEventSpy).not.toHaveBeenCalled();

    resolveBackfillUpsert();
    flushMicrotasks();

    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    backfillSub.unsubscribe();
    deleteSub.unsubscribe();
    flush();
  }));

  it('does not backfill a second calendar that task edits and deletes skip', fakeAsync(() => {
    const backfillSub = effects.backfillOnAutoTimeBlockEnabled$.subscribe();
    const second = { ...provider, id: 'ip-2' };
    const task = createTask('task-1', { dueWithTime: Date.now() + 3_600_000 });
    store.overrideSelector(selectAllTasksWithDueTimeSorted, [task as TaskWithDueTime]);
    store.overrideSelector(selectEnabledIssueProviders, [provider, second]);
    store.refreshState();
    getByIdOnce$Spy.and.returnValue(of(task));
    actions$.next(IssueProviderActions.addIssueProvider({ issueProvider: second }));
    flushMicrotasks();

    expect(upsertEventSpy).not.toHaveBeenCalled();
    backfillSub.unsubscribe();
  }));

  it('does not backfill a time-block mirror for a same-provider task', fakeAsync(() => {
    const backfillSub = startBackfill();
    const oneHourMs = 60 * 60 * 1000;
    const dueWithTime = Date.now() + oneHourMs;
    const task = createTask('task-1', {
      dueWithTime,
      issueId: 'primary::event-1',
      issueProviderId: provider.id,
      issueType: 'plugin:google-calendar',
    }) as TaskWithDueTime;
    store.overrideSelector(selectAllTasksWithDueTimeSorted, [task]);
    store.refreshState();
    getByIdOnce$Spy.and.returnValue(of(task));

    actions$.next(
      IssueProviderActions.updateIssueProvider({
        issueProvider: {
          id: provider.id,
          changes: { pluginConfig: { isAutoTimeBlock: true } },
        },
      }),
    );
    flushMicrotasks();

    expect(getByIdOnce$Spy).toHaveBeenCalledWith(task.id);
    expect(upsertEventSpy).not.toHaveBeenCalled();
    backfillSub.unsubscribe();
    flush();
  }));

  it('does not backfill time blocks for tasks from iCal or other calendar plugins (#12524)', fakeAsync(() => {
    const backfillSub = startBackfill();
    const oneHourMs = 60 * 60 * 1000;
    const dueWithTime = Date.now() + oneHourMs;
    const icalTask = createTask('task-ical', {
      dueWithTime,
      issueId: 'ical-uid-1',
      issueProviderId: 'ical-1',
      issueType: ICAL_TYPE,
    }) as TaskWithDueTime;
    const otherCalTask = createTask('task-other-cal', {
      dueWithTime,
      issueId: 'other-cal::event-1',
      issueProviderId: 'ip-2',
      issueType: 'plugin:other-calendar',
    }) as TaskWithDueTime;
    const tasksById = new Map<string, Task>([
      [icalTask.id, icalTask],
      [otherCalTask.id, otherCalTask],
    ]);
    store.overrideSelector(selectAllTasksWithDueTimeSorted, [icalTask, otherCalTask]);
    store.refreshState();
    getByIdOnce$Spy.and.callFake((id: string) => of(tasksById.get(id)));

    actions$.next(
      IssueProviderActions.updateIssueProvider({
        issueProvider: {
          id: provider.id,
          changes: { pluginConfig: { isAutoTimeBlock: true } },
        },
      }),
    );
    flushMicrotasks();

    expect(getByIdOnce$Spy).toHaveBeenCalledWith(icalTask.id);
    expect(getByIdOnce$Spy).toHaveBeenCalledWith(otherCalTask.id);
    expect(upsertEventSpy).not.toHaveBeenCalled();
    backfillSub.unsubscribe();
    flush();
  }));

  it('uses the provider config captured when a queued delete is observed', fakeAsync(() => {
    const deleteSub = effects.deleteOnUnschedule$.subscribe();
    provider.pluginConfig = {
      isAutoTimeBlock: true,
      timeBlockCalendarId: 'old-calendar',
    };
    let resolveFirstUpsert!: () => void;
    upsertEventSpy.and.returnValue(
      new Promise<void>((resolve) => {
        resolveFirstUpsert = resolve;
      }),
    );

    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { title: 'first' } },
      }),
    );
    tick(COALESCE_MS);
    expect(upsertEventSpy).toHaveBeenCalledTimes(1);

    actions$.next(TaskSharedActions.unscheduleTask({ id: 'task-1' }));
    provider.pluginConfig = {
      isAutoTimeBlock: false,
      timeBlockCalendarId: 'new-calendar',
    };
    resolveFirstUpsert();
    flushMicrotasks();

    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(deleteEventSpy.calls.mostRecent().args[1].timeBlockCalendarId).toBe(
      'old-calendar',
    );
    deleteSub.unsubscribe();
    flush();
  }));

  describe('event duration', () => {
    const triggerUpsertForTask = (task: Task): void => {
      getByIdOnce$Spy.and.callFake(() => of(task));
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: task.id, changes: { isDone: task.isDone } },
        }),
      );
      tick(COALESCE_MS);
    };

    const lastDurationMs = (): number =>
      upsertEventSpy.calls.mostRecent().args[1].durationMs;

    it('uses the remaining estimate (estimate - spent) for an active task', fakeAsync(() => {
      triggerUpsertForTask(
        createTask('task-1', {
          timeEstimate: 60 * 60 * 1000,
          timeSpent: 51 * 60 * 1000,
          isDone: false,
        }),
      );
      expect(lastDurationMs()).toBe(9 * 60 * 1000);
      flush();
    }));

    it('reflects the actual time spent when a task is done (estimate > spent)', fakeAsync(() => {
      // Regression for #7949 scenario A: must not shrink to estimate - spent.
      triggerUpsertForTask(
        createTask('task-1', {
          timeEstimate: 60 * 60 * 1000,
          timeSpent: 51 * 60 * 1000,
          isDone: true,
        }),
      );
      expect(lastDurationMs()).toBe(51 * 60 * 1000);
      flush();
    }));

    it('reflects the actual time spent when a done task overran its estimate (spent > estimate)', fakeAsync(() => {
      // Regression for #7949 scenario B: must not collapse to the 30min default.
      triggerUpsertForTask(
        createTask('task-1', {
          timeEstimate: 30 * 60 * 1000,
          timeSpent: 50 * 60 * 1000,
          isDone: true,
        }),
      );
      expect(lastDurationMs()).toBe(50 * 60 * 1000);
      flush();
    }));

    it('falls back to the estimate for a done task with no tracked time', fakeAsync(() => {
      triggerUpsertForTask(
        createTask('task-1', {
          timeEstimate: 45 * 60 * 1000,
          timeSpent: 0,
          isDone: true,
        }),
      );
      expect(lastDurationMs()).toBe(45 * 60 * 1000);
      flush();
    }));

    it('falls back to the 30min default for a done task with no estimate and no tracked time', fakeAsync(() => {
      triggerUpsertForTask(
        createTask('task-1', { timeEstimate: 0, timeSpent: 0, isDone: true }),
      );
      expect(lastDurationMs()).toBe(30 * 60 * 1000);
      flush();
    }));
  });

  it('caps bulk-delete HTTP fan-out so it does not burst rate limits', fakeAsync(() => {
    const bulkSub = effects.deleteOnBulkTaskDelete$.subscribe();
    const taskIds = ['t-1', 't-2', 't-3', 't-4', 't-5'];
    bulkDeleteSidecarIds = [...taskIds];

    const resolvers: Array<() => void> = [];
    deleteEventSpy.and.callFake(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    actions$.next(TaskSharedActions.deleteTasks({ taskIds }));

    // At most MAX_PARALLEL_TIME_BLOCK_HTTP (=3) HTTP calls should be in flight.
    expect(deleteEventSpy).toHaveBeenCalledTimes(3);

    resolvers[0]();
    flushMicrotasks();
    expect(deleteEventSpy).toHaveBeenCalledTimes(4);

    resolvers[1]();
    flushMicrotasks();
    expect(deleteEventSpy).toHaveBeenCalledTimes(5);

    resolvers.slice(2).forEach((r) => r());
    flushMicrotasks();
    expect(deleteEventSpy).toHaveBeenCalledTimes(5);
    bulkSub.unsubscribe();
    flush();
  }));

  describe('all-day blocks (isAutoTimeBlockAllDay)', () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const dayStr = (offsetDays: number): string => {
      const offsetMs = offsetDays * dayMs;
      return getDbDateStr(Date.now() + offsetMs);
    };
    const createDayTask = (
      id: string,
      dueDay: string,
      partial: Partial<Task> = {},
    ): Task => createTask(id, { dueWithTime: undefined, dueDay, ...partial });
    const planForDay = (task: Task, day: string): void => {
      actions$.next(PlannerActions.planTaskForDay({ task, day }));
    };

    beforeEach(() => {
      provider.pluginConfig = { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true };
    });

    it('writes nothing for a day task while the option is off (default)', fakeAsync(() => {
      provider.pluginConfig = { isAutoTimeBlock: true };
      const task = createDayTask('task-1', dayStr(1));
      getByIdOnce$Spy.and.returnValue(of(task));

      planForDay(task, dayStr(1));
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-2', changes: { dueDay: undefined } },
        }),
      );
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
      expect(upsertEventSpy).not.toHaveBeenCalled();
      expect(deleteEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('writes an all-day block when a task is planned for a day', fakeAsync(() => {
      const task = createDayTask('task-1', dayStr(1));
      getByIdOnce$Spy.and.returnValue(of(task));

      planForDay(task, dayStr(1));
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy.calls.mostRecent().args.slice(0, 2)).toEqual([
        'task-1',
        { title: 'Task task-1', dueDay: dayStr(1), isDone: false },
      ]);
      expect(upsertEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('writes all-day blocks for tasks added to Today', fakeAsync(() => {
      getByIdOnce$Spy.and.callFake((id: string) => of(createDayTask(id, dayStr(0))));

      actions$.next(
        TaskSharedActions.planTasksForToday({ taskIds: ['task-1', 'task-2'] }),
      );
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy.calls.allArgs().map((args) => args[0])).toEqual([
        'task-1',
        'task-2',
      ]);
      flush();
    }));

    it('writes an all-day block for a new task on a day and a timed one for a new task with a time', fakeAsync(() => {
      const dayTask = createDayTask('day-task', dayStr(0));
      const timedTask = createTask('timed-task');
      getByIdOnce$Spy.and.callFake((id: string) =>
        of(id === dayTask.id ? dayTask : timedTask),
      );
      const add = (task: Task): void =>
        actions$.next(
          TaskSharedActions.addTask({
            task,
            workContextId: 'TODAY',
            workContextType: WorkContextType.TAG,
            isAddToBacklog: false,
            isAddToBottom: false,
          }),
        );

      add(dayTask);
      add(timedTask);
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy.calls.mostRecent().args[0]).toBe('day-task');
      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('timed-task');
      flush();
    }));

    describe('automatic day changes write nothing', () => {
      const addTaskToToday = (task: Task): void =>
        actions$.next(
          TaskSharedActions.addTask({
            task,
            workContextId: 'TODAY',
            workContextType: WorkContextType.TAG,
            isAddToBacklog: false,
            isAddToBottom: false,
          }),
        );

      it('skips a repeat instance created for today', fakeAsync(() => {
        const task = createDayTask('repeat-task', dayStr(0), { repeatCfgId: 'cfg-1' });
        getByIdOnce$Spy.and.returnValue(of(task));

        addTaskToToday(task);
        tick(COALESCE_MS);

        expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
        expect(upsertEventSpy).not.toHaveBeenCalled();
        expect(deleteEventSpy).not.toHaveBeenCalled();
        flush();
      }));

      it('skips an all-day event auto-imported from another calendar provider', fakeAsync(() => {
        const task = createDayTask('imported-task', dayStr(0), {
          issueId: 'ical::event-1',
          issueProviderId: 'other-calendar-provider',
          issueType: 'ICAL',
        });
        getByIdOnce$Spy.and.returnValue(of(task));

        addTaskToToday(task);
        tick(COALESCE_MS);

        expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
        expect(upsertEventSpy).not.toHaveBeenCalled();
        expect(deleteEventSpy).not.toHaveBeenCalled();
        flush();
      }));

      it('skips the day-change self-heal (marked planTasksForToday)', fakeAsync(() => {
        getByIdOnce$Spy.and.callFake((id: string) => of(createDayTask(id, dayStr(0))));

        actions$.next(
          markAutomaticAction(
            TaskSharedActions.planTasksForToday({
              taskIds: ['task-1', 'task-2'],
              today: dayStr(0),
            }),
          ),
        );
        tick(COALESCE_MS);

        expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
        expect(upsertEventSpy).not.toHaveBeenCalled();
        expect(deleteEventSpy).not.toHaveBeenCalled();
        flush();
      }));

      const pollUpdate = (changes: Partial<Task>): void =>
        actions$.next(
          TaskSharedActions.updateTask({
            task: { id: 'task-1', changes: { ...changes, issueWasUpdated: true } },
          }),
        );

      it('skips an issue poll that renames or moves a day task', fakeAsync(() => {
        isCalendarPlugin = false;
        const task = createDayTask('task-1', dayStr(1), {
          issueId: '12',
          issueProviderId: 'github-1',
          issueType: 'GITHUB',
        });
        getByIdOnce$Spy.and.returnValue(of(task));

        pollUpdate({ title: 'New' });
        tick(COALESCE_MS);
        pollUpdate({ title: 'New', dueDay: dayStr(1) });
        tick(COALESCE_MS);

        expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
        expect(deleteEventSpy).not.toHaveBeenCalled();
        flush();
      }));

      it('still updates a timed block on a poll', fakeAsync(() => {
        pollUpdate({ title: 'New' });
        tick(COALESCE_MS);

        expect(upsertEventSpy).toHaveBeenCalledTimes(1);
        flush();
      }));

      it('keeps the write of a user edit that a poll follows', fakeAsync(() => {
        const task = createDayTask('task-1', dayStr(1));
        getByIdOnce$Spy.and.returnValue(of(task));

        planForDay(task, dayStr(1));
        pollUpdate({ title: 'New' });
        tick(COALESCE_MS);

        expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
        flush();
      }));
    });

    for (const [name, issueType] of [
      ['an iCal feed', 'ICAL'],
      ['another calendar plugin', 'plugin:other-calendar'],
    ] as const) {
      it(`does not mirror a day task imported from ${name}, not even on backfill`, fakeAsync(() => {
        const task = createDayTask('task-1', dayStr(1), {
          issueId: 'event-1',
          issueProviderId: 'other-calendar',
          issueType,
        });
        getByIdOnce$Spy.and.returnValue(of(task));
        store.overrideSelector(selectAllUndoneTasksWithDueDay, [task as TaskWithDueDay]);
        const backfillSub = startBackfill();

        planForDay(task, dayStr(1));
        tick(COALESCE_MS);
        actions$.next(
          IssueProviderActions.updateIssueProvider({
            issueProvider: {
              id: provider.id,
              changes: { pluginConfig: provider.pluginConfig },
            },
          }),
        );
        flush();

        expect(getByIdOnce$Spy).toHaveBeenCalledTimes(2);
        expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
        backfillSub.unsubscribe();
      }));
    }

    it('writes a planned task from an issue tracker', fakeAsync(() => {
      isCalendarPlugin = false;
      const task = createDayTask('task-1', dayStr(1), {
        issueId: '12',
        issueProviderId: 'tracker-1',
        issueType: 'plugin:tracker',
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      planForDay(task, dayStr(1));
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
      flush();
    }));

    it('ignores the option when the plugin does not implement all-day blocks', fakeAsync(() => {
      delete timeBlockDef['upsertAllDayEvent'];
      const task = createDayTask('task-1', dayStr(1));
      getByIdOnce$Spy.and.returnValue(of(task));

      planForDay(task, dayStr(1));
      tick(COALESCE_MS);

      expect(upsertEventSpy).not.toHaveBeenCalled();
      expect(deleteEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('marks a completed day task done', fakeAsync(() => {
      getByIdOnce$Spy.and.returnValue(
        of(createDayTask('task-1', '2026-05-14', { isDone: true })),
      );

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: true } },
        }),
      );
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy.calls.mostRecent().args[1].isDone).toBe(true);
      flush();
    }));

    it('does not mirror a day task imported from the same provider', fakeAsync(() => {
      const task = createDayTask('task-1', dayStr(1), {
        issueId: 'cal::event-1',
        issueProviderId: provider.id,
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      planForDay(task, dayStr(1));
      tick(COALESCE_MS);

      expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('replaces a timed block with an all-day one when a planner move drops the time', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      const timedTask = createTask('task-1');
      getByIdOnce$Spy.and.returnValue(of(createDayTask('task-1', '2026-05-15')));

      actions$.next(
        PlannerActions.transferTask({
          task: timedTask,
          prevDay: '2026-05-14',
          newDay: '2026-05-15',
          targetIndex: 0,
          today: '2026-05-14',
        }),
      );
      flushMicrotasks();

      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy.calls.mostRecent().args[1].dueDay).toBe('2026-05-15');
      expect(deleteEventSpy).not.toHaveBeenCalled();
      deleteSub.unsubscribe();
      flush();
    }));

    it('keeps the old delete for a timed block when the option is off', fakeAsync(() => {
      provider.pluginConfig = { isAutoTimeBlock: true };
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      getByIdOnce$Spy.and.returnValue(of(createDayTask('task-1', '2026-05-15')));

      actions$.next(
        PlannerActions.transferTask({
          task: createTask('task-1'),
          prevDay: '2026-05-14',
          newDay: '2026-05-15',
          targetIndex: 0,
          today: '2026-05-14',
        }),
      );
      flushMicrotasks();

      expect(deleteEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
      deleteSub.unsubscribe();
      flush();
    }));

    it('deletes the block when a task loses its day', fakeAsync(() => {
      getByIdOnce$Spy.and.returnValue(
        of(createTask('task-1', { dueWithTime: undefined })),
      );

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { dueDay: undefined } },
        }),
      );
      tick(COALESCE_MS);

      expect(deleteEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('keeps an all-day block for a task unscheduled but left in Today', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      getByIdOnce$Spy.and.returnValue(of(createDayTask('task-1', dayStr(0))));

      actions$.next(
        TaskSharedActions.unscheduleTask({ id: 'task-1', isLeaveInToday: true }),
      );
      flushMicrotasks();

      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
      expect(deleteEventSpy).not.toHaveBeenCalled();
      deleteSub.unsubscribe();
      flush();
    }));

    it('deletes a pre-existing block when unscheduling an iCal task left on a day (#12524)', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      const task = createDayTask('task-1', dayStr(0), {
        issueId: 'ical-uid-1',
        issueProviderId: 'ical-1',
        issueType: ICAL_TYPE,
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(
        TaskSharedActions.unscheduleTask({ id: task.id, isLeaveInToday: true }),
      );
      flushMicrotasks();

      expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
      expect(deleteEventSpy).toHaveBeenCalledTimes(1);
      expect(deleteEventSpy.calls.mostRecent().args[0]).toBe(task.id);
      deleteSub.unsubscribe();
      flush();
    }));

    it('deletes the block of a deleted day task only while the option is on', fakeAsync(() => {
      const deleteSub = effects.deleteOnTaskDelete$.subscribe();
      getByIdOnce$Spy.and.returnValue(of(undefined));
      const task = createDayTask('task-1', '2026-05-14');

      provider.pluginConfig = { isAutoTimeBlock: true };
      actions$.next(TaskSharedActions.deleteTask({ task: { ...task, subTasks: [] } }));
      flushMicrotasks();
      expect(deleteEventSpy).not.toHaveBeenCalled();

      provider.pluginConfig = { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true };
      actions$.next(TaskSharedActions.deleteTask({ task: { ...task, subTasks: [] } }));
      flushMicrotasks();
      expect(deleteEventSpy).toHaveBeenCalledTimes(1);
      deleteSub.unsubscribe();
      flush();
    }));

    it('deletes the timed and all-day blocks of the subtasks of a deleted parent', fakeAsync(() => {
      const deleteSub = effects.deleteOnTaskDelete$.subscribe();
      getByIdOnce$Spy.and.returnValue(of(undefined));
      const parent = {
        ...createTask('parent', { dueWithTime: undefined, dueDay: undefined }),
        subTaskIds: ['sub-timed', 'sub-day', 'sub-unplanned'],
        subTasks: [
          createTask('sub-timed'),
          createDayTask('sub-day', '2026-05-14'),
          createTask('sub-unplanned', { dueWithTime: undefined, dueDay: undefined }),
        ],
      };

      actions$.next(TaskSharedActions.deleteTask({ task: parent }));
      flushMicrotasks();

      expect(deleteEventSpy.calls.allArgs().map(([id]) => id)).toEqual([
        'sub-timed',
        'sub-day',
      ]);
      deleteSub.unsubscribe();
      flush();
    }));

    it('deletes bulk-deleted day tasks only while the option is on', fakeAsync(() => {
      const bulkSub = effects.deleteOnBulkTaskDelete$.subscribe();
      getByIdOnce$Spy.and.returnValue(of(undefined));

      provider.pluginConfig = { isAutoTimeBlock: true };
      bulkDeleteSidecarDayOnlyIds = ['d-1'];
      actions$.next(TaskSharedActions.deleteTasks({ taskIds: ['d-1'] }));
      flushMicrotasks();
      expect(deleteEventSpy).not.toHaveBeenCalled();

      provider.pluginConfig = { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true };
      bulkDeleteSidecarDayOnlyIds = ['d-2'];
      actions$.next(TaskSharedActions.deleteTasks({ taskIds: ['d-2'] }));
      flushMicrotasks();
      expect(deleteEventSpy).toHaveBeenCalledTimes(1);
      expect(deleteEventSpy.calls.mostRecent().args[0]).toBe('d-2');
      bulkSub.unsubscribe();
      flush();
    }));

    describe('setting a day (as a task import does)', () => {
      const setTasks = (tasks: Task[]): void =>
        store.setState({
          [TASK_FEATURE_NAME]: {
            ids: tasks.map((t) => t.id),
            entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
          },
        });
      /** Like the importers: the tasks exist, then each gets its day by `updateTask`. */
      const setDays = (before: Task[], dayById: Record<string, string>): void => {
        let tasks = before;
        setTasks(tasks);
        getByIdOnce$Spy.and.callFake((id: string) => of(tasks.find((t) => t.id === id)));
        for (const [id, dueDay] of Object.entries(dayById)) {
          tasks = tasks.map((t) => (t.id === id ? { ...t, dueDay } : t));
          setTasks(tasks);
          actions$.next(
            TaskSharedActions.updateTask({ task: { id, changes: { dueDay } } }),
          );
        }
        tick(COALESCE_MS);
      };
      const createUnplanned = (id: string, partial: Partial<Task> = {}): Task =>
        createTask(id, { dueWithTime: undefined, ...partial });

      it('writes only open tasks from today on, a few at a time', fakeAsync(() => {
        const ids = (prefix: string, length: number): string[] =>
          Array.from({ length }, (_, i) => `${prefix}-${i}`);
        const past = ids('past', 40);
        const done = ids('done', 5);
        const upcoming = ids('upcoming', 5);
        const resolvers: (() => void)[] = [];
        upsertAllDayEventSpy.and.callFake(
          () => new Promise<void>((resolve) => resolvers.push(resolve)),
        );

        setDays(
          [
            ...[...past, ...upcoming].map((id) => createUnplanned(id)),
            ...done.map((id) => createUnplanned(id, { isDone: true })),
          ],
          Object.fromEntries([
            ...past.map((id, i) => [id, dayStr(-1 - i)]),
            ...done.map((id, i) => [id, dayStr(i)]),
            ...upcoming.map((id, i) => [id, dayStr(i)]),
          ]),
        );

        expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(3);
        while (resolvers.length) {
          resolvers.shift()!();
          flushMicrotasks();
        }
        expect(upsertAllDayEventSpy.calls.allArgs().map(([id]) => id)).toEqual(upcoming);
        expect(deleteEventSpy).not.toHaveBeenCalled();
        flush();
      }));

      it('moves the block of a planned task to its new day', fakeAsync(() => {
        setDays([createDayTask('task1', dayStr(0))], { task1: dayStr(2) });

        expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);
        expect(upsertAllDayEventSpy.calls.mostRecent().args[1].dueDay).toBe(dayStr(2));
        expect(deleteEventSpy).not.toHaveBeenCalled();
        flush();
      }));

      it('moves the block of a finished task to its new day', fakeAsync(() => {
        setDays([createDayTask('task1', dayStr(0), { isDone: true })], {
          task1: dayStr(1),
        });

        expect(upsertAllDayEventSpy.calls.mostRecent().args[1]).toEqual({
          title: 'Task task1',
          dueDay: dayStr(1),
          isDone: true,
        });
        flush();
      }));

      it('deletes the block of a planned task moved to a past day', fakeAsync(() => {
        setDays([createDayTask('task1', dayStr(0))], { task1: dayStr(-1) });

        expect(deleteEventSpy.calls.allArgs().map(([id]) => id)).toEqual(['task1']);
        expect(upsertAllDayEventSpy).not.toHaveBeenCalled();
        flush();
      }));
    });

    it('backfills day tasks from today to the end of the sync range', fakeAsync(() => {
      const backfillSub = startBackfill();
      const dayTasks = [
        createDayTask('past', dayStr(-1)),
        createDayTask('today', dayStr(0)),
        createDayTask('in-range', dayStr(10)),
        createDayTask('out-of-range', dayStr(20)),
      ] as TaskWithDueDay[];
      store.overrideSelector(selectAllUndoneTasksWithDueDay, dayTasks);
      store.refreshState();
      getByIdOnce$Spy.and.callFake((id: string) => of(dayTasks.find((t) => t.id === id)));

      actions$.next(
        IssueProviderActions.updateIssueProvider({
          issueProvider: { id: provider.id, changes: { pluginConfig: {} } },
        }),
      );
      flushMicrotasks();

      expect(upsertAllDayEventSpy.calls.allArgs().map((args) => args[0])).toEqual([
        'today',
        'in-range',
      ]);
      backfillSub.unsubscribe();
      flush();
    }));

    it('backfills timed and day tasks on add and only day tasks on re-enable', fakeAsync(() => {
      store.overrideSelector(selectEnabledIssueProviders, []);
      store.refreshState();
      const backfillSub = effects.backfillOnAutoTimeBlockEnabled$.subscribe();
      const oneHourMs = 60 * 60 * 1000;
      const timed = createTask('timed', {
        dueWithTime: Date.now() + oneHourMs,
      }) as TaskWithDueTime;
      const day = createDayTask('day', dayStr(1)) as TaskWithDueDay;
      store.overrideSelector(selectAllTasksWithDueTimeSorted, [timed]);
      store.overrideSelector(selectAllUndoneTasksWithDueDay, [day]);
      store.refreshState();
      getByIdOnce$Spy.and.callFake((id: string) => of(id === 'day' ? day : timed));
      const configChanged = (): void => {
        publishConfig();
        actions$.next(
          IssueProviderActions.updateIssueProvider({
            issueProvider: {
              id: provider.id,
              changes: { pluginConfig: provider.pluginConfig },
            },
          }),
        );
      };

      provider.pluginConfig = { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true };
      publishConfig();
      actions$.next(IssueProviderActions.addIssueProvider({ issueProvider: provider }));
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);

      provider.pluginConfig = { isAutoTimeBlock: true };
      configChanged();
      flushMicrotasks();
      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(1);

      provider.pluginConfig = { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true };
      configChanged();
      flushMicrotasks();
      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(2);

      configChanged();
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEventSpy).toHaveBeenCalledTimes(2);
      backfillSub.unsubscribe();
      flush();
    }));
  });
});
