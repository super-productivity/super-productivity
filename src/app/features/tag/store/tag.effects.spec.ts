import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { EMPTY, Observable, of } from 'rxjs';
import { TagEffects } from './tag.effects';
import { updateTag } from './tag.actions';
import { TODAY_TAG } from '../tag.const';
import {
  selectCarriedOverIdsWithoutOrder,
  selectTodayTagRepair,
  selectTodayTaskIds,
} from '../../work-context/store/work-context.selectors';
import { selectIsOverdueByDeadlineOnly } from '../../config/store/global-config.reducer';
import { selectAllTasksDueToday } from '../../planner/store/planner.selectors';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { SnackService } from '../../../core/snack/snack.service';
import { TagService } from '../tag.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { PlannerService } from '../../planner/planner.service';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { WorkContextType } from '../../work-context/work-context.model';
import { TaskWithDueDay } from '../../tasks/task.model';
import { TASK_FEATURE_NAME } from '../../tasks/store/task.reducer';
import { PROJECT_FEATURE_NAME } from '../../project/store/project.reducer';
import { plannerFeatureKey } from '../../planner/store/planner.reducer';
import { appStateFeatureKey } from '../../../root-store/app-state/app-state.reducer';
import { selectTodayTagTaskIds, TAG_FEATURE_NAME } from './tag.reducer';

/**
 * Tests for TagEffects, specifically the selector-based effects.
 *
 * The effect repairs TODAY_TAG.taskIds when it becomes inconsistent with
 * tasks' dueDay values, typically after sync conflict resolution.
 */
describe('TagEffects', () => {
  let effects: TagEffects;
  let actions$: Observable<any>;
  let store: MockStore;
  let hydrationStateServiceSpy: jasmine.SpyObj<HydrationStateService>;
  let syncTriggerServiceSpy: jasmine.SpyObj<SyncTriggerService>;

  beforeEach(() => {
    actions$ = EMPTY;

    hydrationStateServiceSpy = jasmine.createSpyObj('HydrationStateService', [
      'isApplyingRemoteOps',
      'isInSyncWindow',
    ]);
    // Default: not applying remote ops (so effect should fire)
    hydrationStateServiceSpy.isApplyingRemoteOps.and.returnValue(false);
    hydrationStateServiceSpy.isInSyncWindow.and.returnValue(false);

    syncTriggerServiceSpy = jasmine.createSpyObj(
      'SyncTriggerService',
      ['isInitialSyncDoneSync'],
      { afterInitialSyncDoneStrict$: of(true) },
    );
    // Default: initial sync is done (so effect should fire)
    syncTriggerServiceSpy.isInitialSyncDoneSync.and.returnValue(true);

    const snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
    const tagServiceSpy = jasmine.createSpyObj('TagService', ['updateTag']);
    const workContextServiceSpy = jasmine.createSpyObj('WorkContextService', [], {
      activeWorkContextId: 'test-id',
      activeWorkContextTypeAndId$: of({
        activeType: WorkContextType.TAG,
        activeId: 'test-id',
      }),
      mainListTasks$: of([]),
    });
    const routerSpy = jasmine.createSpyObj('Router', ['navigate']);
    const translateServiceSpy = jasmine.createSpyObj('TranslateService', ['instant']);
    translateServiceSpy.instant.and.returnValue('Today');
    const plannerServiceSpy = jasmine.createSpyObj('PlannerService', [
      'getSnackExtraStr',
    ]);
    plannerServiceSpy.getSnackExtraStr.and.returnValue(Promise.resolve(''));

    TestBed.configureTestingModule({
      providers: [
        TagEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [
            {
              selector: selectTodayTagRepair,
              value: null, // Default: no repair needed
            },
            {
              selector: selectTodayTaskIds,
              value: [], // Default: empty today list
            },
            {
              selector: selectAllTasksDueToday,
              value: [], // Default: no tasks due today
            },
          ],
        }),
        { provide: HydrationStateService, useValue: hydrationStateServiceSpy },
        { provide: SyncTriggerService, useValue: syncTriggerServiceSpy },
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: TagService, useValue: tagServiceSpy },
        { provide: WorkContextService, useValue: workContextServiceSpy },
        { provide: Router, useValue: routerSpy },
        { provide: TranslateService, useValue: translateServiceSpy },
        { provide: PlannerService, useValue: plannerServiceSpy },
        { provide: LOCAL_ACTIONS, useValue: EMPTY },
      ],
    });

    effects = TestBed.inject(TagEffects);
    store = TestBed.inject(MockStore);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('orderCarriedOverTasks$', () => {
    const setState = (stored: string[], withoutOrder: string[], isOn = true): void => {
      store.overrideSelector(selectIsOverdueByDeadlineOnly, isOn);
      store.overrideSelector(selectTodayTagTaskIds, stored);
      store.overrideSelector(selectCarriedOverIdsWithoutOrder, withoutOrder);
      store.refreshState();
      tick();
    };
    const collect = (): string[][] => {
      const orders: string[][] = [];
      effects.orderCarriedOverTasks$.subscribe(({ tag }) =>
        orders.push(tag.changes.taskIds as string[]),
      );
      return orders;
    };

    it('should put them behind the tasks that already have a place', fakeAsync(() => {
      const orders = collect();
      setState(['today'], ['past1', 'past2']);

      expect(orders).toEqual([['today', 'past1', 'past2']]);
    }));

    it('should not add one again that another device took out', fakeAsync(() => {
      const orders = collect();
      setState(['today'], ['past1']);
      setState(['today', 'past1'], []);
      setState(['today'], ['past1']);
      expect(orders.length).toBe(1);

      setState(['today'], ['past1', 'past2']);
      expect(orders[1]).toEqual(['today', 'past2']);
    }));

    it('should do nothing while the setting is off', fakeAsync(() => {
      const orders = collect();
      setState(['today'], ['past1'], false);

      expect(orders).toEqual([]);
    }));
  });

  describe('repairTodayTagConsistency$', () => {
    it('should dispatch updateTag when repair is needed', (done) => {
      const repairedTaskIds = ['task1', 'task2'];
      store.overrideSelector(selectTodayTagRepair, {
        needsRepair: true,
        repairedTaskIds,
      });
      store.refreshState();

      effects.repairTodayTagConsistency$.subscribe((action) => {
        expect(action).toEqual(
          updateTag({
            tag: {
              id: TODAY_TAG.id,
              changes: { taskIds: repairedTaskIds },
            },
            isSkipSnack: true,
          }),
        );
        done();
      });
    });

    it('should not dispatch when no repair is needed (null)', (done) => {
      store.overrideSelector(selectTodayTagRepair, null);
      store.refreshState();

      let emitted = false;
      effects.repairTodayTagConsistency$.subscribe(() => {
        emitted = true;
      });

      // Give it time to potentially emit
      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should not dispatch when needsRepair is false', (done) => {
      store.overrideSelector(selectTodayTagRepair, {
        needsRepair: false,
        repairedTaskIds: [],
      } as any);
      store.refreshState();

      let emitted = false;
      effects.repairTodayTagConsistency$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should not dispatch during sync window (skipDuringSyncWindow)', (done) => {
      // Simulate being in sync window (either applying ops or in post-sync cooldown)
      hydrationStateServiceSpy.isInSyncWindow.and.returnValue(true);

      store.overrideSelector(selectTodayTagRepair, {
        needsRepair: true,
        repairedTaskIds: ['task1'],
      });
      store.refreshState();

      let emitted = false;
      effects.repairTodayTagConsistency$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should not dispatch when initial sync is not done', (done) => {
      // Simulate app startup before first sync
      syncTriggerServiceSpy.isInitialSyncDoneSync.and.returnValue(false);

      store.overrideSelector(selectTodayTagRepair, {
        needsRepair: true,
        repairedTaskIds: ['task1'],
      });
      store.refreshState();

      let emitted = false;
      effects.repairTodayTagConsistency$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should handle empty repairedTaskIds', (done) => {
      store.overrideSelector(selectTodayTagRepair, {
        needsRepair: true,
        repairedTaskIds: [],
      });
      store.refreshState();

      effects.repairTodayTagConsistency$.subscribe((action) => {
        expect(action).toEqual(
          updateTag({
            tag: {
              id: TODAY_TAG.id,
              changes: { taskIds: [] },
            },
            isSkipSnack: true,
          }),
        );
        done();
      });
    });
  });

  describe('preventParentAndSubTaskInTodayList$', () => {
    const createTask = (id: string, parentId?: string): TaskWithDueDay =>
      ({
        id,
        parentId: parentId || null,
        subTaskIds: [],
        tagIds: [],
        projectId: null,
        dueDay: '2024-01-15', // Required for TaskWithDueDay
      }) as unknown as TaskWithDueDay;

    it('should remove subtask when parent is also in today list', (done) => {
      const parent = createTask('parent-1');
      const child = createTask('child-1', 'parent-1');

      // Today list has both parent and child
      store.overrideSelector(selectTodayTaskIds, ['parent-1', 'child-1']);
      store.overrideSelector(selectAllTasksDueToday, [parent, child]);
      store.refreshState();

      effects.preventParentAndSubTaskInTodayList$.subscribe((action) => {
        expect(action).toEqual(
          updateTag({
            tag: {
              id: TODAY_TAG.id,
              changes: { taskIds: ['parent-1'] }, // Child removed
            },
            isSkipSnack: true,
          }),
        );
        done();
      });
    });

    it('should add task with dueDay=today that is not in list', (done) => {
      const existingTask = createTask('task-1');
      const newDueTask = createTask('task-2');

      // Today list only has task-1, but task-2 is also due today
      store.overrideSelector(selectTodayTaskIds, ['task-1']);
      store.overrideSelector(selectAllTasksDueToday, [existingTask, newDueTask]);
      store.refreshState();

      effects.preventParentAndSubTaskInTodayList$.subscribe((action) => {
        expect(action).toEqual(
          updateTag({
            tag: {
              id: TODAY_TAG.id,
              changes: { taskIds: ['task-1', 'task-2'] }, // task-2 added
            },
            isSkipSnack: true,
          }),
        );
        done();
      });
    });

    it("should not add a task timed for another day that is still in today's planner list (#12072)", () => {
      const today = '2024-01-15';
      const timed = {
        ...createTask('timed'),
        dueDay: undefined,
        dueWithTime: new Date(2024, 0, 20, 10).getTime(),
      };
      store.resetSelectors();
      store.setState({
        [appStateFeatureKey]: { todayStr: today, startOfNextDayDiffMs: 0 },
        [TASK_FEATURE_NAME]: {
          ids: ['task-1', 'timed'],
          entities: { ['task-1']: createTask('task-1'), timed },
        },
        [PROJECT_FEATURE_NAME]: { ids: [], entities: {} },
        [TAG_FEATURE_NAME]: {
          ids: [TODAY_TAG.id],
          entities: { [TODAY_TAG.id]: { ...TODAY_TAG, taskIds: ['task-1'] } },
        },
        [plannerFeatureKey]: { days: { [today]: ['timed'] } },
      });

      const actions: unknown[] = [];
      effects.preventParentAndSubTaskInTodayList$.subscribe((a) => actions.push(a));
      expect(actions).toEqual([]);
    });

    it('should not dispatch when no changes needed', (done) => {
      const task = createTask('task-1');

      // Today list has task-1, allTasksDueToday also has task-1 - no change needed
      store.overrideSelector(selectTodayTaskIds, ['task-1']);
      store.overrideSelector(selectAllTasksDueToday, [task]);
      store.refreshState();

      let emitted = false;
      effects.preventParentAndSubTaskInTodayList$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should not dispatch during sync window', (done) => {
      hydrationStateServiceSpy.isInSyncWindow.and.returnValue(true);

      const parent = createTask('parent-1');
      const child = createTask('child-1', 'parent-1');

      store.overrideSelector(selectTodayTaskIds, ['parent-1', 'child-1']);
      store.overrideSelector(selectAllTasksDueToday, [parent, child]);
      store.refreshState();

      let emitted = false;
      effects.preventParentAndSubTaskInTodayList$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should not dispatch when initial sync is not done', (done) => {
      syncTriggerServiceSpy.isInitialSyncDoneSync.and.returnValue(false);

      const parent = createTask('parent-1');
      const child = createTask('child-1', 'parent-1');

      store.overrideSelector(selectTodayTaskIds, ['parent-1', 'child-1']);
      store.overrideSelector(selectAllTasksDueToday, [parent, child]);
      store.refreshState();

      let emitted = false;
      effects.preventParentAndSubTaskInTodayList$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should not dispatch when todayTaskIds is empty', (done) => {
      // Empty today list should not trigger the effect
      store.overrideSelector(selectTodayTaskIds, []);
      store.overrideSelector(selectAllTasksDueToday, []);
      store.refreshState();

      let emitted = false;
      effects.preventParentAndSubTaskInTodayList$.subscribe(() => {
        emitted = true;
      });

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should handle both adding new tasks and removing subtasks', (done) => {
      const parent = createTask('parent-1');
      const child = createTask('child-1', 'parent-1');
      const newTask = createTask('new-task');

      // Today list has parent and child, but newTask is also due
      store.overrideSelector(selectTodayTaskIds, ['parent-1', 'child-1']);
      store.overrideSelector(selectAllTasksDueToday, [parent, child, newTask]);
      store.refreshState();

      effects.preventParentAndSubTaskInTodayList$.subscribe((action) => {
        expect(action).toEqual(
          updateTag({
            tag: {
              id: TODAY_TAG.id,
              changes: { taskIds: ['parent-1', 'new-task'] }, // child removed, new-task added
            },
            isSkipSnack: true,
          }),
        );
        done();
      });
    });
  });

  /**
   * Integration test for the resume-time conflict regression.
   *
   * Uses the REAL `HydrationStateService` instead of the spy, so the gate
   * is exercised through the actual signal-based state machine. Proves the
   * end-to-end chain: `openSyncWindow()` → `isInSyncWindow()` returns true
   * → `skipDuringSyncWindow()` filters → `repairTodayTagConsistency$` is
   * suppressed.
   */
  describe('resume-time conflict regression (real HydrationStateService)', () => {
    let realHydration: HydrationStateService;
    let realEffects: TagEffects;
    let realStore: MockStore;

    beforeEach(() => {
      // Tear down the spy-based TestBed and rebuild with the real service.
      TestBed.resetTestingModule();

      const syncTriggerSpy = jasmine.createSpyObj(
        'SyncTriggerService',
        ['isInitialSyncDoneSync'],
        { afterInitialSyncDoneStrict$: of(true) },
      );
      syncTriggerSpy.isInitialSyncDoneSync.and.returnValue(true);

      const snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
      const tagServiceSpy = jasmine.createSpyObj('TagService', ['updateTag']);
      const workContextSpy = jasmine.createSpyObj('WorkContextService', [], {
        activeWorkContextId: 'test-id',
        activeWorkContextTypeAndId$: of({
          activeType: WorkContextType.TAG,
          activeId: 'test-id',
        }),
        mainListTasks$: of([]),
      });
      const routerSpy = jasmine.createSpyObj('Router', ['navigate']);
      const translateSpy = jasmine.createSpyObj('TranslateService', ['instant']);
      translateSpy.instant.and.returnValue('Today');
      const plannerSpy = jasmine.createSpyObj('PlannerService', ['getSnackExtraStr']);
      plannerSpy.getSnackExtraStr.and.returnValue(Promise.resolve(''));

      TestBed.configureTestingModule({
        providers: [
          TagEffects,
          provideMockActions(() => EMPTY),
          provideMockStore({
            selectors: [
              { selector: selectTodayTagRepair, value: null },
              { selector: selectTodayTaskIds, value: [] },
              { selector: selectAllTasksDueToday, value: [] },
            ],
          }),
          // Real HydrationStateService (providedIn: 'root', no spy)
          HydrationStateService,
          { provide: SyncTriggerService, useValue: syncTriggerSpy },
          { provide: SnackService, useValue: snackServiceSpy },
          { provide: TagService, useValue: tagServiceSpy },
          { provide: WorkContextService, useValue: workContextSpy },
          { provide: Router, useValue: routerSpy },
          { provide: TranslateService, useValue: translateSpy },
          { provide: PlannerService, useValue: plannerSpy },
          { provide: LOCAL_ACTIONS, useValue: EMPTY },
        ],
      });

      realEffects = TestBed.inject(TagEffects);
      realStore = TestBed.inject(MockStore);
      realHydration = TestBed.inject(HydrationStateService);

      // Clean any stale state from a previous test
      realHydration.endApplyingRemoteOps();
      realHydration.clearPostSyncCooldown();
      realHydration.closeSyncWindow();
    });

    afterEach(() => {
      realHydration.closeSyncWindow();
      realStore.resetSelectors();
    });

    it('suppresses repair while window is open, dispatches once closed', (done) => {
      // Simulate the resume race: openSyncWindow() runs first (synchronously,
      // from the SyncTriggerService constructor subscription), then the
      // selectTodayTagRepair selector emits a needsRepair=true value.
      realHydration.openSyncWindow();
      expect(realHydration.isInSyncWindow()).toBeTrue();

      realStore.overrideSelector(selectTodayTagRepair, {
        needsRepair: true,
        repairedTaskIds: ['stale-task-1', 'stale-task-2'],
      });
      realStore.refreshState();

      let emittedDuringWindow = false;
      const sub = realEffects.repairTodayTagConsistency$.subscribe(() => {
        emittedDuringWindow = true;
      });

      // After 50ms with the window open, the effect must NOT have dispatched.
      setTimeout(() => {
        expect(emittedDuringWindow).toBeFalse();

        // Now close the window (simulating the post-sync flow) and emit a
        // fresh repair value — the effect should dispatch this time.
        realHydration.closeSyncWindow();
        expect(realHydration.isInSyncWindow()).toBeFalse();

        let emittedAfterClose: ReturnType<typeof updateTag> | null = null;
        sub.unsubscribe();
        const sub2 = realEffects.repairTodayTagConsistency$.subscribe((action) => {
          emittedAfterClose = action as ReturnType<typeof updateTag>;
        });

        realStore.overrideSelector(selectTodayTagRepair, {
          needsRepair: true,
          repairedTaskIds: ['fresh-task-1'],
        });
        realStore.refreshState();

        setTimeout(() => {
          expect(emittedAfterClose).toEqual(
            updateTag({
              tag: {
                id: TODAY_TAG.id,
                changes: { taskIds: ['fresh-task-1' as never] },
              },
              isSkipSnack: true,
            }),
          );
          sub2.unsubscribe();
          done();
        }, 50);
      }, 50);
    });
  });
});
