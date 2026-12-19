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
import { addSubTask } from '../../tasks/store/task.actions';
import { TaskService } from '../../tasks/task.service';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { SnackService } from '../../../core/snack/snack.service';
import { TimeBlockDeleteSidecarService } from './time-block-delete-sidecar.service';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { selectEnabledIssueProviders } from '../../issue/store/issue-provider.selectors';
import { DEFAULT_TASK, Task, TaskWithDueTime } from '../../tasks/task.model';
import { selectAllTasksWithDueTimeSorted } from '../../tasks/store/task.selectors';
import { IssueProviderActions } from '../../issue/store/issue-provider.actions';
import { WorkContextType } from '../../work-context/work-context.model';

interface TestProvider {
  id: string;
  issueProviderKey: string;
  pluginConfig: Record<string, unknown>;
}

describe('TimeBlockSyncEffects', () => {
  let effects: TimeBlockSyncEffects;
  let actions$: Subject<any>;
  let sub: Subscription;
  let upsertEventSpy: jasmine.Spy;
  let deleteEventSpy: jasmine.Spy;
  let getByIdOnce$Spy: jasmine.Spy;
  let store: MockStore;
  let provider: TestProvider;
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
    getByIdOnce$Spy = jasmine
      .createSpy('getByIdOnce$')
      .and.callFake((id: string) => of(createTask(id)));

    provider = {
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
          selectors: [
            { selector: selectEnabledIssueProviders, value: [provider] },
            { selector: selectAllTasksWithDueTimeSorted, value: [] },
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
            getProvider: () => ({
              pluginId: 'google-calendar-provider',
              definition: {
                getHeaders: () => ({}),
                timeBlock: {
                  upsertEvent: upsertEventSpy,
                  deleteEvent: deleteEventSpy,
                },
              },
              allowPrivateNetwork: false,
            }),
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
          },
        },
        { provide: LOCAL_ACTIONS, useValue: actions$ },
      ],
    });

    effects = TestBed.inject(TimeBlockSyncEffects);
    store = TestBed.inject(MockStore);
    sub = effects.upsertOnTaskChange$.subscribe();
  });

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
    expect(deleteEventSpy).not.toHaveBeenCalled();
    flush();
  }));

  it('still creates a time block for a task imported from a different provider', fakeAsync(() => {
    const task = createTask('task-1', {
      issueId: 'other-calendar::event-1',
      issueProviderId: 'ip-2',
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

    expect(upsertEventSpy).toHaveBeenCalledTimes(1);
    flush();
  }));

  describe('addTask with dueWithTime (#12510)', () => {
    const addTaskAction = (task: Task): ReturnType<typeof TaskSharedActions.addTask> =>
      TaskSharedActions.addTask({
        task,
        workContextId: 'project-1',
        workContextType: WorkContextType.PROJECT,
        isAddToBacklog: false,
        isAddToBottom: false,
      });

    it('upserts a time block when a task is added with dueWithTime', fakeAsync(() => {
      const task = createTask('task-1');
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(addTaskAction(task));
      tick(COALESCE_MS);

      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('task-1');
      expect(upsertEventSpy.calls.mostRecent().args[1]).toEqual({
        title: task.title,
        dueWithTime: task.dueWithTime,
        durationMs: task.timeEstimate,
        isDone: false,
      });
      flush();
    }));

    it('does not queue or upsert when a task is added without dueWithTime', fakeAsync(() => {
      const task = createTask('task-1', { dueWithTime: undefined });

      actions$.next(addTaskAction(task));
      tick(COALESCE_MS);

      expect(getByIdOnce$Spy).not.toHaveBeenCalled();
      expect(upsertEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('does not create a time-block mirror when a timed task is added from the same provider', fakeAsync(() => {
      const task = createTask('task-1', {
        issueId: 'primary::event-1',
        issueProviderId: provider.id,
        issueType: 'plugin:google-calendar',
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(addTaskAction(task));
      tick(COALESCE_MS);

      expect(getByIdOnce$Spy).toHaveBeenCalledWith(task.id);
      expect(upsertEventSpy).not.toHaveBeenCalled();
      expect(deleteEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('coalesces a timed addTask followed quickly by an updateTask into a single upsert', fakeAsync(() => {
      const task = createTask('task-1');
      const updated = createTask('task-1', { title: 'Updated' });
      getByIdOnce$Spy.and.returnValue(of(updated));

      actions$.next(addTaskAction(task));
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { title: 'Updated' } },
        }),
      );
      tick(COALESCE_MS);

      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertEventSpy.calls.mostRecent().args[1].title).toBe('Updated');
      flush();
    }));

    it('caps HTTP fan-out on a bulk burst of timed addTask dispatches', fakeAsync(() => {
      const resolvers: Array<() => void> = [];
      upsertEventSpy.and.callFake(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      for (const id of ['t-1', 't-2', 't-3', 't-4', 't-5']) {
        actions$.next(addTaskAction(createTask(id)));
      }
      tick(COALESCE_MS);

      // At most MAX_PARALLEL_TIME_BLOCK_HTTP (=3) HTTP calls should be in flight.
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      resolvers[0]();
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(4);

      resolvers[1]();
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(5);

      resolvers.slice(2).forEach((r) => r());
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(5);
      flush();
    }));

    it('does not let a stale debounced upsert clobber a newer pending delete under cap saturation', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      const resolvers: Array<() => void> = [];
      let t4DueWithTime: number | null = new Date('2026-05-14T15:00:00Z').getTime();
      getByIdOnce$Spy.and.callFake((id: string) =>
        of(createTask(id, id === 't-4' ? { dueWithTime: t4DueWithTime } : {})),
      );
      upsertEventSpy.and.callFake(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      // Saturate all 3 HTTP slots.
      for (const id of ['t-1', 't-2', 't-3']) {
        actions$.next(addTaskAction(createTask(id)));
      }
      tick(COALESCE_MS);
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      // t-4 is added/scheduled, then unscheduled before its debounce expires.
      actions$.next(addTaskAction(createTask('t-4')));
      t4DueWithTime = null;
      actions$.next(TaskSharedActions.unscheduleTask({ id: 't-4' }));
      tick(COALESCE_MS);

      expect(deleteEventSpy).not.toHaveBeenCalled();

      // Release a slot; the newer delete must run rather than being overwritten.
      resolvers[0]();
      flushMicrotasks();

      expect(deleteEventSpy).toHaveBeenCalledOnceWith(
        't-4',
        jasmine.anything(),
        jasmine.anything(),
      );
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      resolvers.slice(1).forEach((r) => r());
      flushMicrotasks();
      deleteSub.unsubscribe();
      flush();
    }));

    it('lets a newer explicit reschedule overwrite a pending delete under cap saturation', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      const resolvers: Array<() => void> = [];
      upsertEventSpy.and.callFake(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      // Saturate all 3 HTTP slots.
      for (const id of ['t-1', 't-2', 't-3']) {
        actions$.next(addTaskAction(createTask(id)));
      }
      tick(COALESCE_MS);
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      // t-4 is unscheduled (queued pending delete), then rescheduled before a slot opens.
      const task4 = createTask('t-4');
      actions$.next(TaskSharedActions.unscheduleTask({ id: 't-4' }));
      actions$.next(
        TaskSharedActions.scheduleTaskWithTime({
          task: task4,
          dueWithTime: task4.dueWithTime!,
          isMoveToBacklog: false,
        }),
      );
      tick(COALESCE_MS);

      // Release a slot; the newer reschedule must win over the pending delete.
      resolvers[0]();
      flushMicrotasks();

      expect(deleteEventSpy).not.toHaveBeenCalled();
      expect(upsertEventSpy).toHaveBeenCalledTimes(4);
      expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('t-4');

      resolvers.slice(1).forEach((r) => r());
      flushMicrotasks();
      deleteSub.unsubscribe();
      flush();
    }));

    it('keeps a newer reschedule ahead of a pending delete even when followed by updateTask within the debounce window', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      const resolvers: Array<() => void> = [];
      upsertEventSpy.and.callFake(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      for (const id of ['t-1', 't-2', 't-3']) {
        actions$.next(addTaskAction(createTask(id)));
      }
      tick(COALESCE_MS);
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      const task4 = createTask('t-4');
      actions$.next(TaskSharedActions.unscheduleTask({ id: 't-4' }));
      actions$.next(
        TaskSharedActions.scheduleTaskWithTime({
          task: task4,
          dueWithTime: task4.dueWithTime!,
          isMoveToBacklog: false,
        }),
      );
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 't-4', changes: { title: 'Renamed' } },
        }),
      );
      tick(COALESCE_MS);

      resolvers[0]();
      flushMicrotasks();

      expect(deleteEventSpy).not.toHaveBeenCalled();
      expect(upsertEventSpy).toHaveBeenCalledTimes(4);
      expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('t-4');

      resolvers.slice(1).forEach((r) => r());
      flushMicrotasks();
      deleteSub.unsubscribe();
      flush();
    }));

    it('releases HTTP slots and drains queued tasks when an upsert rejects or delete throws synchronously', fakeAsync(() => {
      const deleteSub = effects.deleteOnUnschedule$.subscribe();
      let rejectFirst!: (err: Error) => void;
      const resolvers: Array<() => void> = [];
      let callIdx = 0;
      upsertEventSpy.and.callFake(() => {
        callIdx++;
        if (callIdx === 1) {
          return new Promise<void>((_, reject) => {
            rejectFirst = reject;
          });
        }
        return new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
      });
      deleteEventSpy.and.callFake(() => {
        throw new Error('Sync plugin error');
      });

      for (const id of ['t-1', 't-2', 't-3', 't-4']) {
        actions$.next(addTaskAction(createTask(id)));
      }
      tick(COALESCE_MS);
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      // Rejecting slot 1 must release the slot so t-4 drains.
      rejectFirst(new Error('HTTP 500'));
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(4);

      // Free remaining slots, then verify a synchronous deleteEvent throw is handled cleanly.
      resolvers.forEach((r) => r());
      flushMicrotasks();

      actions$.next(TaskSharedActions.unscheduleTask({ id: 't-5' }));
      flushMicrotasks();
      expect(deleteEventSpy).toHaveBeenCalledTimes(1);
      expect(TestBed.inject(SnackService).open).toHaveBeenCalled();

      // A subsequent timed add must still acquire a slot cleanly.
      actions$.next(addTaskAction(createTask('t-6')));
      tick(COALESCE_MS);
      expect(upsertEventSpy).toHaveBeenCalledTimes(5);
      resolvers.slice(3).forEach((r) => r());
      flushMicrotasks();
      deleteSub.unsubscribe();
      flush();
    }));

    it('does not let an older backfill entry overwrite a newer pending upsert under cap saturation', fakeAsync(() => {
      const backfillSub = effects.backfillOnAutoTimeBlockEnabled$.subscribe();
      const oneHourMs = 60 * 60 * 1000;
      const dueWithTime = Date.now() + oneHourMs;
      const backfillTasks = ['b-1', 'b-2', 'b-3', 'b-4'].map(
        (id) => createTask(id, { dueWithTime }) as TaskWithDueTime,
      );
      store.overrideSelector(selectAllTasksWithDueTimeSorted, backfillTasks);
      store.refreshState();

      provider.pluginConfig = {
        isAutoTimeBlock: true,
        timeBlockCalendarId: 'old-cal',
      };
      const resolvers: Array<() => void> = [];
      upsertEventSpy.and.callFake(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      // Backfill starts b-1..b-3; b-4 waits behind backfill's mergeMap(..., 3) with older seq and 'old-cal' ctx.
      actions$.next(
        IssueProviderActions.updateIssueProvider({
          issueProvider: {
            id: provider.id,
            changes: { pluginConfig: provider.pluginConfig },
          },
        }),
      );
      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      // Update calendar config and reschedule b-4 with a newer seq while b-1..b-3 are still in flight.
      provider.pluginConfig = {
        isAutoTimeBlock: true,
        timeBlockCalendarId: 'new-cal',
      };
      actions$.next(
        TaskSharedActions.scheduleTaskWithTime({
          task: backfillTasks[3],
          dueWithTime,
          isMoveToBacklog: false,
        }),
      );
      tick(COALESCE_MS);

      // Resolve b-1..b-3; b-4's newer upsert must not be overwritten by the older backfill ctx.
      resolvers[0]();
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(4);
      expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('b-4');
      expect(upsertEventSpy.calls.mostRecent().args[2].timeBlockCalendarId).toBe(
        'new-cal',
      );

      resolvers.slice(1).forEach((r) => r());
      flushMicrotasks();
      backfillSub.unsubscribe();
      flush();
    }));
  });

  describe('addSubTask with dueWithTime (#12510)', () => {
    const addSubTaskAction = (
      task: Task,
      parentId = 'parent-1',
    ): ReturnType<typeof addSubTask> =>
      addSubTask({
        task: { ...task, parentId },
        parentId,
      });

    it('upserts a time block when a subtask is added with dueWithTime', fakeAsync(() => {
      const task = createTask('sub-1', { parentId: 'parent-1' });
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(addSubTaskAction(task));
      tick(COALESCE_MS);

      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertEventSpy.calls.mostRecent().args[0]).toBe('sub-1');
      expect(upsertEventSpy.calls.mostRecent().args[1]).toEqual({
        title: task.title,
        dueWithTime: task.dueWithTime,
        durationMs: task.timeEstimate,
        isDone: false,
      });
      flush();
    }));

    it('does not queue or upsert when a subtask is added without dueWithTime', fakeAsync(() => {
      const task = createTask('sub-1', {
        parentId: 'parent-1',
        dueWithTime: undefined,
      });

      actions$.next(addSubTaskAction(task));
      tick(COALESCE_MS);

      expect(getByIdOnce$Spy).not.toHaveBeenCalled();
      expect(upsertEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('does not create a time-block mirror when a timed subtask is added from the same provider', fakeAsync(() => {
      const task = createTask('sub-1', {
        parentId: 'parent-1',
        issueId: 'primary::event-1',
        issueProviderId: provider.id,
        issueType: 'plugin:google-calendar',
      });
      getByIdOnce$Spy.and.returnValue(of(task));

      actions$.next(addSubTaskAction(task));
      tick(COALESCE_MS);

      expect(getByIdOnce$Spy).toHaveBeenCalledWith(task.id);
      expect(upsertEventSpy).not.toHaveBeenCalled();
      expect(deleteEventSpy).not.toHaveBeenCalled();
      flush();
    }));

    it('coalesces a timed addSubTask followed quickly by an updateTask into a single upsert', fakeAsync(() => {
      const task = createTask('sub-1', { parentId: 'parent-1' });
      const updated = createTask('sub-1', { parentId: 'parent-1', title: 'Updated Sub' });
      getByIdOnce$Spy.and.returnValue(of(updated));

      actions$.next(addSubTaskAction(task));
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub-1', changes: { title: 'Updated Sub' } },
        }),
      );
      tick(COALESCE_MS);

      expect(upsertEventSpy).toHaveBeenCalledTimes(1);
      expect(upsertEventSpy.calls.mostRecent().args[1].title).toBe('Updated Sub');
      flush();
    }));

    it('caps HTTP fan-out across mixed timed addTask and addSubTask bursts', fakeAsync(() => {
      const resolvers: Array<() => void> = [];
      upsertEventSpy.and.callFake(
        () =>
          new Promise<void>((resolve) => {
            resolvers.push(resolve);
          }),
      );

      actions$.next(
        TaskSharedActions.addTask({
          task: createTask('parent-1'),
          workContextId: 'project-1',
          workContextType: WorkContextType.PROJECT,
          isAddToBacklog: false,
          isAddToBottom: false,
        }),
      );
      for (const id of ['sub-1', 'sub-2', 'sub-3', 'sub-4']) {
        actions$.next(addSubTaskAction(createTask(id, { parentId: 'parent-1' })));
      }
      tick(COALESCE_MS);

      expect(upsertEventSpy).toHaveBeenCalledTimes(3);

      resolvers[0]();
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(4);

      resolvers[1]();
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(5);

      resolvers.slice(2).forEach((r) => r());
      flushMicrotasks();
      expect(upsertEventSpy).toHaveBeenCalledTimes(5);
      flush();
    }));
  });

  it('still deletes a legacy mirror when a same-provider task is deleted', fakeAsync(() => {
    const deleteSub = effects.deleteOnTaskDelete$.subscribe();
    const task = {
      ...createTask('task-1', {
        issueId: 'primary::event-1',
        issueProviderId: provider.id,
        issueType: 'plugin:google-calendar',
      }),
      subTasks: [],
    };

    actions$.next(TaskSharedActions.deleteTask({ task }));
    flushMicrotasks();

    expect(deleteEventSpy).toHaveBeenCalledTimes(1);
    expect(deleteEventSpy.calls.mostRecent().args[0]).toBe(task.id);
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
    const backfillSub = effects.backfillOnAutoTimeBlockEnabled$.subscribe();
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

  it('does not backfill a time-block mirror for a same-provider task', fakeAsync(() => {
    const backfillSub = effects.backfillOnAutoTimeBlockEnabled$.subscribe();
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
});
