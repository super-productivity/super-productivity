import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { EMPTY, Observable, of, ReplaySubject } from 'rxjs';
import { PluginHooksEffects } from './plugin-hooks.effects';
import { WorkContextService } from '../features/work-context/work-context.service';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { PluginService } from './plugin.service';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { PlannerActions } from '../features/planner/store/planner.actions';
import { TaskWithSubTasks } from '../features/tasks/task.model';
import { PluginHooks } from './plugin-api.model';
import { PluginI18nService } from './plugin-i18n.service';
import {
  selectCurrentTask,
  selectTaskById,
  selectTaskFeatureState,
} from '../features/tasks/store/task.selectors';
import { selectProjectFeatureState } from '../features/project/store/project.selectors';
import { selectSectionFeatureState } from '../features/section/store/section.selectors';
import { selectTagFeatureState } from '../features/tag/store/tag.reducer';
import { GlobalTrackingIntervalService } from '../core/global-tracking-interval/global-tracking-interval.service';
import { TaskState } from '../features/tasks/task.model';
import { ProjectState } from '../features/project/project.model';
import { TagState } from '../features/tag/tag.model';
import { selectPluginUserDataFeatureState } from './store/plugin-user-data.reducer';
import { SyncTriggerService } from '../imex/sync/sync-trigger.service';
import { DataInitStateService } from '../core/data-init/data-init-state.service';
import { HydrationStateService } from '../op-log/apply/hydration-state.service';
import { PluginUserData } from './plugin-persistence.model';
import { LanguageCode } from '../core/locale.constants';
import { LanguageService } from '../core/language/language.service';
import { initialTaskState, taskReducer } from '../features/tasks/store/task.reducer';
import { setSelectedTask } from '../features/tasks/store/task.actions';
import { BeforeFinishDayService } from '../features/before-finish-day/before-finish-day.service';
import { TranslateService } from '@ngx-translate/core';
import { DateTimeFormatService } from '../core/date-time-format/date-time-format.service';

describe('PluginHooksEffects', () => {
  let effects: PluginHooksEffects;
  let languageService: LanguageService;
  let actions$: Observable<any>;
  let pluginServiceMock: jasmine.SpyObj<PluginService>;
  let pluginI18nServiceMock: jasmine.SpyObj<PluginI18nService>;
  let store: MockStore;
  let gateSubject: ReplaySubject<boolean>;
  let todayStr$: ReplaySubject<string>;
  let dataLoaded$: ReplaySubject<boolean>;

  const createMockTask = (overrides: Partial<TaskWithSubTasks> = {}): TaskWithSubTasks =>
    ({
      id: 'task-123',
      title: 'Test Task',
      projectId: null,
      tagIds: [],
      subTaskIds: [],
      subTasks: [],
      parentId: null,
      timeSpentOnDay: {},
      timeSpent: 0,
      timeEstimate: 0,
      isDone: false,
      notes: '',
      doneOn: undefined,
      dueWithTime: undefined,
      dueDay: undefined,
      reminderId: null,
      repeatCfgId: null,
      issueId: null,
      issueType: null,
      issueProviderId: null,
      issueWasUpdated: false,
      issueLastUpdated: null,
      issueTimeTracked: null,
      attachments: [],
      created: Date.now(),
      _showSubTasksMode: 2,
      ...overrides,
    }) as TaskWithSubTasks;

  let mockTask: TaskWithSubTasks;

  beforeEach(() => {
    mockTask = createMockTask();
    pluginServiceMock = jasmine.createSpyObj('PluginService', [
      'dispatchHook',
      'dispatchHookToPlugin',
    ]);
    pluginI18nServiceMock = jasmine.createSpyObj('PluginI18nService', [
      'setCurrentLanguage',
    ]);

    // MUST be a ReplaySubject(1) / Subject — NOT BehaviorSubject(true) or
    // of(true). The boot-suppression spec depends on the gate being un-emitted
    // at boot `loadAllData` time; a BehaviorSubject(true) would emit on
    // subscribe and make that spec pass for the wrong reason.
    gateSubject = new ReplaySubject<boolean>(1);
    // ReplaySubject(1) like the real todayDateStr$ (shareReplay(1))
    todayStr$ = new ReplaySubject<string>(1);
    dataLoaded$ = new ReplaySubject<boolean>(1);

    TestBed.configureTestingModule({
      providers: [
        PluginHooksEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          initialState: {
            globalConfig: {
              localization: {
                lng: 'en',
                dateTimeLocale: undefined,
                firstDayOfWeek: undefined,
              },
            },
          },
        }),
        { provide: PluginService, useValue: pluginServiceMock },
        { provide: PluginI18nService, useValue: pluginI18nServiceMock },
        LanguageService,
        {
          provide: TranslateService,
          useValue: {
            use: jasmine.createSpy('use'),
            getBrowserCultureLang: () => 'ja',
            getBrowserLang: () => 'ja',
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: { setUiLanguage: jasmine.createSpy('setUiLanguage') },
        },
        // workContextChange$ reads activeWorkContext$ at construction; an
        // empty stream keeps that effect inert for the other effects' tests.
        { provide: WorkContextService, useValue: { activeWorkContext$: EMPTY } },
        {
          provide: GlobalTrackingIntervalService,
          useValue: { todayDateStr$: todayStr$.asObservable() },
        },
        {
          provide: SyncTriggerService,
          useValue: {
            afterInitialSyncDoneAndDataLoadedInitially$: gateSubject.asObservable(),
          },
        },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: dataLoaded$.asObservable() },
        },
        // Provided with isInSyncWindow=true so a future regression that adds
        // `skipDuringSyncWindow`/`waitForSyncWindow` to the effect would
        // silently drop/defer emissions and fail the firePersistedDataChanged$
        // specs. See plan §"Boot gate" — the hook must fire during the sync
        // window because remote-sync deliveries are exactly the motivating
        // case.
        {
          provide: HydrationStateService,
          useValue: {
            isInSyncWindow: () => true,
            isInSyncWindow$: of(true),
            isApplyingRemoteOps: () => true,
          },
        },
      ],
    });

    effects = TestBed.inject(PluginHooksEffects);
    languageService = TestBed.inject(LanguageService);
    store = TestBed.inject(MockStore);

    // Override selector to return our mock task
    store.overrideSelector(selectTaskById, mockTask);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('taskComplete$', () => {
    const completeTask = (task: TaskWithSubTasks): void => {
      store.overrideSelector(selectTaskById, task);
      store.refreshState();
      actions$ = of(
        TaskSharedActions.updateTask({
          task: {
            id: task.id,
            changes: { isDone: true, doneOn: task.doneOn, wontDoOn: task.wontDoOn },
          },
        }),
      );
      effects.taskComplete$.subscribe();
    };

    it('should dispatch TASK_COMPLETE when a task is completed', () => {
      const task = createMockTask({ isDone: true });

      completeTask(task);

      expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
        PluginHooks.TASK_COMPLETE,
        { taskId: task.id, task },
      );
    });

    it("should not dispatch TASK_COMPLETE for a task finished as won't do", () => {
      completeTask(createMockTask({ isDone: true, doneOn: 5, wontDoOn: 5 }));

      expect(pluginServiceMock.dispatchHook).not.toHaveBeenCalledWith(
        PluginHooks.TASK_COMPLETE,
        jasmine.anything(),
      );
    });
  });

  describe('taskUpdate$', () => {
    it('should dispatch TASK_UPDATE hook on updateTask action', (done) => {
      const changes = { title: 'Updated Title' };
      actions$ = of(
        TaskSharedActions.updateTask({
          task: { id: mockTask.id, changes },
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes,
          }),
        );
        done();
      });
    });

    it('should dispatch TASK_UPDATE hook on scheduleTaskWithTime action', (done) => {
      const dueWithTime = Date.now() + 3600000;
      actions$ = of(
        TaskSharedActions.scheduleTaskWithTime({
          task: mockTask,
          dueWithTime,
          isMoveToBacklog: false,
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes: { dueWithTime, dueDay: undefined },
          }),
        );
        done();
      });
    });

    it('should dispatch TASK_UPDATE hook on reScheduleTaskWithTime action', (done) => {
      const dueWithTime = Date.now() + 7200000;
      actions$ = of(
        TaskSharedActions.reScheduleTaskWithTime({
          task: mockTask,
          dueWithTime,
          isMoveToBacklog: false,
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes: { dueWithTime, dueDay: undefined },
          }),
        );
        done();
      });
    });

    it('should dispatch TASK_UPDATE hook on unscheduleTask action', (done) => {
      actions$ = of(
        TaskSharedActions.unscheduleTask({
          id: mockTask.id,
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes: { dueWithTime: undefined, reminderId: undefined },
          }),
        );
        done();
      });
    });

    it('should dispatch TASK_UPDATE hook on moveToOtherProject action', (done) => {
      const targetProjectId = 'project-456';
      actions$ = of(
        TaskSharedActions.moveToOtherProject({
          task: mockTask,
          targetProjectId,
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes: { projectId: targetProjectId },
          }),
        );
        done();
      });
    });

    it('should dispatch TASK_UPDATE hook on planTaskForDay action', (done) => {
      const day = '2024-01-15';
      actions$ = of(
        PlannerActions.planTaskForDay({
          task: mockTask,
          day,
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes: { dueDay: day, dueWithTime: undefined },
          }),
        );
        done();
      });
    });

    it('should dispatch TASK_UPDATE hook on transferTask action', (done) => {
      const newDay = '2024-01-16';
      actions$ = of(
        PlannerActions.transferTask({
          task: mockTask,
          prevDay: '2024-01-15',
          newDay,
          targetIndex: 0,
          today: '2024-01-14',
        }),
      );

      effects.taskUpdate$.subscribe(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.TASK_UPDATE,
          jasmine.objectContaining({
            taskId: mockTask.id,
            changes: { dueDay: newDay },
          }),
        );
        done();
      });
    });
  });

  describe('onCurrentTaskChange$', () => {
    it('should dispatch CURRENT_TASK_CHANGE with { current, previous: null } when a task becomes active from idle', (done) => {
      store.overrideSelector(selectCurrentTask, null);
      actions$ = of();

      const sub = effects.onCurrentTaskChange$.subscribe();
      store.overrideSelector(selectCurrentTask, mockTask);
      store.refreshState();

      // give microtasks a tick to flush
      setTimeout(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.CURRENT_TASK_CHANGE,
          { current: mockTask, previous: null },
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('should dispatch CURRENT_TASK_CHANGE with { current: null, previous } when the active task is stopped', (done) => {
      store.overrideSelector(selectCurrentTask, mockTask);
      actions$ = of();

      const sub = effects.onCurrentTaskChange$.subscribe();
      store.overrideSelector(selectCurrentTask, null);
      store.refreshState();

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.CURRENT_TASK_CHANGE,
          { current: null, previous: mockTask },
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('should emit both previous and current when switching between tasks', (done) => {
      const otherTask = createMockTask({ id: 'task-other', title: 'Other Task' });
      store.overrideSelector(selectCurrentTask, mockTask);
      actions$ = of();

      const sub = effects.onCurrentTaskChange$.subscribe();
      store.overrideSelector(selectCurrentTask, otherTask);
      store.refreshState();

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.CURRENT_TASK_CHANGE,
          { current: otherTask, previous: mockTask },
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('should not re-emit when the same task is updated in place', (done) => {
      store.overrideSelector(selectCurrentTask, null);
      actions$ = of();

      const sub = effects.onCurrentTaskChange$.subscribe();
      store.overrideSelector(selectCurrentTask, mockTask);
      store.refreshState();
      // Same id, different object reference (e.g. title change while running).
      store.overrideSelector(selectCurrentTask, { ...mockTask, title: 'Renamed' });
      store.refreshState();

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledTimes(1);
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.CURRENT_TASK_CHANGE,
          { current: mockTask, previous: null },
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('should carry the latest snapshot of the running task into the stop event', (done) => {
      // Simulates: start task → plugin mutates task (addTag) → stop. The stop
      // payload's `previous` must reflect the post-mutation task state so a
      // taskStopped handler can read the freshly-added field.
      store.overrideSelector(selectCurrentTask, mockTask);
      actions$ = of();

      const sub = effects.onCurrentTaskChange$.subscribe();

      const mutatedTask = createMockTask({ ...mockTask, tagIds: ['in-progress'] });
      store.overrideSelector(selectCurrentTask, mutatedTask);
      store.refreshState();
      store.overrideSelector(selectCurrentTask, null);
      store.refreshState();

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
          PluginHooks.CURRENT_TASK_CHANGE,
          { current: null, previous: mutatedTask },
        );
        sub.unsubscribe();
        done();
      }, 0);
    });
  });

  describe('languageChange$', () => {
    it('notifies plugins of the Japanese UI on a fresh Japanese install', () => {
      languageService.setLng(undefined);
      const subscription = effects.languageChange$.subscribe();
      TestBed.tick();

      expect(pluginI18nServiceMock.setCurrentLanguage).toHaveBeenCalledOnceWith(
        LanguageCode.ja,
      );
      expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
        PluginHooks.LANGUAGE_CHANGE,
        { code: LanguageCode.ja, newLanguage: LanguageCode.ja },
      );
      subscription.unsubscribe();
    });

    it('notifies plugins when switching back to System default', () => {
      languageService.setLng(LanguageCode.zh);
      const subscription = effects.languageChange$.subscribe();
      TestBed.tick();
      languageService.setLng(null);
      TestBed.tick();

      expect(pluginI18nServiceMock.setCurrentLanguage.calls.allArgs()).toEqual([
        [LanguageCode.zh],
        [LanguageCode.ja],
      ]);
      expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
        PluginHooks.LANGUAGE_CHANGE,
        { code: LanguageCode.ja, newLanguage: LanguageCode.ja },
      );
      subscription.unsubscribe();
    });

    it('does not repeat the hook when the applied language stays the same', () => {
      languageService.setLng(LanguageCode.de);
      const subscription = effects.languageChange$.subscribe();
      TestBed.tick();
      languageService.setLng(LanguageCode.de);
      TestBed.tick();

      expect(pluginI18nServiceMock.setCurrentLanguage).toHaveBeenCalledOnceWith(
        LanguageCode.de,
      );
      expect(pluginServiceMock.dispatchHook).toHaveBeenCalledOnceWith(
        PluginHooks.LANGUAGE_CHANGE,
        { code: LanguageCode.de, newLanguage: LanguageCode.de },
      );
      subscription.unsubscribe();
    });
  });

  describe('firePersistedDataChanged$', () => {
    const entry = (id: string, data: string): PluginUserData => ({ id, data });

    const setPluginData = (data: PluginUserData[]): void => {
      store.overrideSelector(selectPluginUserDataFeatureState, data);
      store.refreshState();
    };

    it('does not fire while the gate has not emitted (boot suppression)', (done) => {
      actions$ = of();
      store.overrideSelector(selectPluginUserDataFeatureState, [entry('a', 'gz:1')]);

      const sub = effects.firePersistedDataChanged$.subscribe();
      // Drive a "loadAllData" boot dispatch by swapping the selector before the
      // gate fires. Effect must NOT emit because the gate is still un-emitted.
      setPluginData([entry('a', 'gz:2')]);

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHookToPlugin).not.toHaveBeenCalled();

        // Now open the gate. The current state becomes the pairwise baseline;
        // still no fire because pairwise needs a second emission.
        dataLoaded$.next(true);

        setTimeout(() => {
          expect(pluginServiceMock.dispatchHookToPlugin).not.toHaveBeenCalled();
          sub.unsubscribe();
          done();
        }, 0);
      }, 0);
    });

    // Plugins load without waiting for the startup sync, so they already hold
    // the data it replaces (#8729).
    it('fires for a change from the startup sync, before the sync gate opens', () => {
      store.overrideSelector(selectPluginUserDataFeatureState, [entry('a', 'gz:1')]);
      const sub = effects.firePersistedDataChanged$.subscribe();
      dataLoaded$.next(true);

      setPluginData([entry('a', 'gz:2')]);

      expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledOnceWith(
        'a',
        PluginHooks.PERSISTED_DATA_CHANGED,
      );
      sub.unsubscribe();
    });

    it('fires once per changed pluginId on local writes after the gate opens', (done) => {
      actions$ = of();
      store.overrideSelector(selectPluginUserDataFeatureState, [entry('a', 'gz:1')]);

      const sub = effects.firePersistedDataChanged$.subscribe();
      dataLoaded$.next(true);

      // Baseline established; a second emission with changed data fires.
      setPluginData([entry('a', 'gz:2')]);

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledTimes(1);
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledWith(
          'a',
          PluginHooks.PERSISTED_DATA_CHANGED,
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('fires the diff after a post-boot wholesale load (SYNC_IMPORT / BACKUP_IMPORT / recovery)', (done) => {
      // Same code path as #post-boot loadAllData — selector emits a new array,
      // differ reports only the entries whose data actually changed.
      actions$ = of();
      store.overrideSelector(selectPluginUserDataFeatureState, [
        entry('keep', 'gz:s'),
        entry('change', 'gz:old'),
        entry('removed', 'gz:gone'),
      ]);

      const sub = effects.firePersistedDataChanged$.subscribe();
      dataLoaded$.next(true);

      setPluginData([
        entry('keep', 'gz:s'), // unchanged → no fire
        entry('change', 'gz:new'), // updated → fire
        entry('added', 'gz:fresh'), // added → fire
        // 'removed' missing → fire
      ]);

      setTimeout(() => {
        const dispatched = pluginServiceMock.dispatchHookToPlugin.calls
          .allArgs()
          .map(([pluginId]) => pluginId)
          .sort();
        expect(dispatched).toEqual(['added', 'change', 'removed']);
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('isolates handlers per plugin — a change in A does not fire B', (done) => {
      actions$ = of();
      store.overrideSelector(selectPluginUserDataFeatureState, [
        entry('a', 'gz:1'),
        entry('b', 'gz:1'),
      ]);

      const sub = effects.firePersistedDataChanged$.subscribe();
      dataLoaded$.next(true);

      setPluginData([entry('a', 'gz:2'), entry('b', 'gz:1')]);

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledTimes(1);
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledWith(
          'a',
          PluginHooks.PERSISTED_DATA_CHANGED,
        );
        expect(pluginServiceMock.dispatchHookToPlugin).not.toHaveBeenCalledWith(
          'b',
          jasmine.anything(),
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('fires on delete', (done) => {
      actions$ = of();
      store.overrideSelector(selectPluginUserDataFeatureState, [
        entry('a', 'gz:1'),
        entry('b', 'gz:1'),
      ]);

      const sub = effects.firePersistedDataChanged$.subscribe();
      dataLoaded$.next(true);

      setPluginData([entry('a', 'gz:1')]);

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledTimes(1);
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledWith(
          'b',
          PluginHooks.PERSISTED_DATA_CHANGED,
        );
        sub.unsubscribe();
        done();
      }, 0);
    });

    it('collapses keyed entityIds to the owner pluginId and fires once', (done) => {
      // Stage A keyed storage: a plugin with multiple `pluginId:key` entries
      // changing in one emission must fire its handler (registered under the
      // bare pluginId) exactly once.
      actions$ = of();
      store.overrideSelector(selectPluginUserDataFeatureState, [
        entry('foo:doc-1', 'gz:1'),
        entry('foo:doc-2', 'gz:1'),
      ]);

      const sub = effects.firePersistedDataChanged$.subscribe();
      dataLoaded$.next(true);

      setPluginData([
        entry('foo:doc-1', 'gz:2'), // updated
        entry('foo:doc-2', 'gz:2'), // updated
        entry('foo:doc-3', 'gz:new'), // added
      ]);

      setTimeout(() => {
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledTimes(1);
        expect(pluginServiceMock.dispatchHookToPlugin).toHaveBeenCalledWith(
          'foo',
          PluginHooks.PERSISTED_DATA_CHANGED,
        );
        sub.unsubscribe();
        done();
      }, 0);
    });
  });

  describe('finishDay hook (#9214)', () => {
    // NOT todayStr(): daily-summary.component.html has a second Finish Day
    // button for `!isForToday`, so the day being finished is often not today.
    it('fires FINISH_DAY with the day actually being finished', async () => {
      pluginServiceMock.dispatchHook.and.returnValue(Promise.resolve());

      const result =
        await TestBed.inject(BeforeFinishDayService).executeActions('2026-09-03');

      expect(pluginServiceMock.dispatchHook).toHaveBeenCalledWith(
        PluginHooks.FINISH_DAY,
        { date: '2026-09-03' },
      );
      expect(result).toBe('SUCCESS');
    });

    // dispatchHook cannot actually reject (PluginHooksService swallows handler
    // errors behind a timeout), so this pins the contract the effect relies on:
    // even a rejecting dispatch must not propagate out of finishing the day.
    it('does not block finishing the day when a plugin throws', async () => {
      pluginServiceMock.dispatchHook.and.returnValue(Promise.reject(new Error('boom')));

      const result =
        await TestBed.inject(BeforeFinishDayService).executeActions('2026-09-03');

      expect(result).toBe('ERROR');
    });
  });
  describe('dataChanged$', () => {
    const hookCalls = (): number =>
      pluginServiceMock.dispatchHook.calls
        .allArgs()
        .filter(([hook]) => hook === PluginHooks.DATA_CHANGED).length;

    const setTaskIds = (ids: string[]): void => {
      store.overrideSelector(selectTaskFeatureState, {
        ids,
        entities: {},
      } as unknown as TaskState);
      store.refreshState();
    };

    beforeEach(() => {
      store.overrideSelector(selectSectionFeatureState, { ids: [], entities: {} });
      store.overrideSelector(selectProjectFeatureState, {
        ids: [],
        entities: {},
      } as unknown as ProjectState);
      store.overrideSelector(selectTagFeatureState, {
        ids: [],
        entities: {},
      } as unknown as TagState);
      setTaskIds(['a']);
    });

    it('stays silent before the gate opens and for the baseline state', fakeAsync(() => {
      const sub = effects.dataChanged$.subscribe();
      setTaskIds(['a', 'b']);
      tick(2000);
      expect(hookCalls()).toBe(0);

      gateSubject.next(true);
      tick(2000);
      expect(hookCalls()).toBe(0);
      sub.unsubscribe();
    }));

    it('fires for any task state change, local or remote, coalescing bursts', fakeAsync(() => {
      const sub = effects.dataChanged$.subscribe();
      gateSubject.next(true);

      // A sync batch or bulk action: several state emissions in a row.
      setTaskIds(['a', 'b']);
      setTaskIds(['a', 'b', 'c']);
      setTaskIds(['a', 'c']);
      tick(1000);
      expect(hookCalls()).toBe(1);

      setTaskIds(['c']);
      tick(1000);
      expect(hookCalls()).toBe(2);
      sub.unsubscribe();
    }));

    it('notifies after a section-only change, including changes applied by sync', fakeAsync(() => {
      const sub = effects.dataChanged$.subscribe();
      gateSubject.next(true);
      store.overrideSelector(selectSectionFeatureState, {
        ids: ['section'],
        entities: {},
      });
      store.refreshState();
      tick(1000);
      expect(hookCalls()).toBe(1);
      sub.unsubscribe();
    }));

    // The docs promise this so plugins can re-read getSelectedTask() on it;
    // there is no separate selection hook.
    it('fires when only the selected task changes', fakeAsync(() => {
      const before: TaskState = { ...initialTaskState, ids: ['a'] };
      store.overrideSelector(selectTaskFeatureState, before);
      store.refreshState();
      const sub = effects.dataChanged$.subscribe();
      gateSubject.next(true);
      store.overrideSelector(
        selectTaskFeatureState,
        taskReducer(before, setSelectedTask({ id: 'a' })),
      );
      store.refreshState();
      tick(1000);
      expect(hookCalls()).toBe(1);
      sub.unsubscribe();
    }));
  });

  describe('dayChange$', () => {
    const dayChangeCalls = (): unknown[][] =>
      pluginServiceMock.dispatchHook.calls
        .allArgs()
        .filter(([hook]) => hook === PluginHooks.DAY_CHANGE);

    it('fires with the new logical day only when the day changes', () => {
      const sub = effects.dayChange$.subscribe();
      dataLoaded$.next(true);
      todayStr$.next('2026-10-30');
      todayStr$.next('2026-10-30');
      todayStr$.next('2026-10-31');

      const calls = pluginServiceMock.dispatchHook.calls
        .allArgs()
        .filter(([hook]) => hook === PluginHooks.DAY_CHANGE);
      expect(calls).toEqual([[PluginHooks.DAY_CHANGE, { todayStr: '2026-10-31' }]]);
      sub.unsubscribe();
    });

    // Boot: todayDateStr$ starts before the config sets the start-of-next-day
    // offset, then corrects itself; that correction is not a day change.
    it('ignores the day correction while data loads', () => {
      const sub = effects.dayChange$.subscribe();
      todayStr$.next('2026-10-31');
      todayStr$.next('2026-10-30');
      dataLoaded$.next(true);
      expect(dayChangeCalls()).toEqual([]);

      todayStr$.next('2026-10-31');
      expect(dayChangeCalls()).toEqual([
        [PluginHooks.DAY_CHANGE, { todayStr: '2026-10-31' }],
      ]);
      sub.unsubscribe();
    });

    // The sync gate opens after an 8 s timer even when data is still loading,
    // so it must not be what dayChange$ waits on.
    it('waits for the data load, not the initial sync timeout', () => {
      const sub = effects.dayChange$.subscribe();
      gateSubject.next(true);
      todayStr$.next('2026-10-31');
      todayStr$.next('2026-10-30');
      expect(dayChangeCalls()).toEqual([]);

      dataLoaded$.next(true);
      todayStr$.next('2026-10-31');
      expect(dayChangeCalls()).toEqual([
        [PluginHooks.DAY_CHANGE, { todayStr: '2026-10-31' }],
      ]);
      sub.unsubscribe();
    });
  });
});
