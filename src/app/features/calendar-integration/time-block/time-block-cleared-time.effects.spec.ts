import { TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { EffectsModule } from '@ngrx/effects';
import { Action, ActionReducer, Store, StoreModule } from '@ngrx/store';
import { of } from 'rxjs';
import { first, map } from 'rxjs/operators';
import { DateService } from '../../../core/date/date.service';
import { SnackService } from '../../../core/snack/snack.service';
import { bulkApplyOperations } from '../../../op-log/apply/bulk-hydration.action';
import { bulkOperationsMetaReducer } from '../../../op-log/apply/bulk-hydration.meta-reducer';
import { ActionType, OpType } from '../../../op-log/core/operation.types';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { plannerSharedMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/planner-shared.reducer';
import { shortSyntaxSharedMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/short-syntax-shared.reducer';
import { taskSharedCrudMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-crud.reducer';
import { taskSharedSchedulingMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-scheduling.reducer';
import {
  createBaseState,
  createMockTask,
} from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { ISSUE_PROVIDER_DEFAULT_COMMON_CFG } from '../../issue/issue.const';
import { issueProviderReducer } from '../../issue/store/issue-provider.reducer';
import { PlannerActions } from '../../planner/store/planner.actions';
import { TASK_FEATURE_NAME, taskReducer } from '../../tasks/store/task.reducer';
import { Task } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { markAutomaticDayPlanAction } from './automatic-day-plan-actions';
import { COALESCE_MS, TimeBlockSyncEffects } from './time-block-sync.effects';

const TODAY = '2026-05-14';
const PROVIDER_ID = 'ip-1';
const PROVIDER_KEY = 'plugin:google-calendar-provider';

// Real store and reducers: whether an action drops a task's time or moves its day
// is the reducers' decision, so a mocked store could not show a left-behind block.
describe('TimeBlockSyncEffects: blocks an action leaves behind', () => {
  let store: Store;
  let deleteEvent: jasmine.Spy;
  let upsertEvent: jasmine.Spy;
  let upsertAllDayEvent: jasmine.Spy;

  const timed = createMockTask({
    id: 'timed',
    dueWithTime: new Date(2026, 4, 15, 15).getTime(),
  });
  const timedToday = createMockTask({
    id: 'timedToday',
    dueWithTime: new Date(2026, 4, 14, 15).getTime(),
  });
  const planned = createMockTask({ id: 'planned', dueDay: '2026-05-20' });
  const parent = createMockTask({ id: 'parent', subTaskIds: ['timedSub'] });
  const timedSub = createMockTask({
    id: 'timedSub',
    parentId: parent.id,
    dueWithTime: timed.dueWithTime,
  });

  const setup = (
    tasks: Task[] = [timed, timedToday, planned],
    config: Record<string, unknown> = {},
  ): void => {
    deleteEvent = jasmine.createSpy('deleteEvent').and.resolveTo(undefined);
    upsertEvent = jasmine.createSpy('upsertEvent').and.resolveTo(undefined);
    upsertAllDayEvent = jasmine.createSpy('upsertAllDayEvent').and.resolveTo(undefined);
    const base = createBaseState();
    const passThrough =
      (value: unknown): ActionReducer<unknown> =>
      (state = value) =>
        state;
    const provider = {
      ...ISSUE_PROVIDER_DEFAULT_COMMON_CFG,
      id: PROVIDER_ID,
      issueProviderKey: PROVIDER_KEY,
      isEnabled: true,
      pluginConfig: { isAutoTimeBlock: true, ...config },
    };
    const initialState = {
      ...base,
      [TASK_FEATURE_NAME]: {
        ...base[TASK_FEATURE_NAME],
        ids: tasks.map((t) => t.id),
        entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
      },
      issueProvider: { ids: [PROVIDER_ID], entities: { [PROVIDER_ID]: provider } },
    };
    TestBed.configureTestingModule({
      imports: [
        StoreModule.forRoot(
          {
            ...Object.fromEntries(
              Object.entries(base).map(([key, value]) => [key, passThrough(value)]),
            ),
            [TASK_FEATURE_NAME]: taskReducer,
            issueProvider: issueProviderReducer,
          } as Record<string, ActionReducer<unknown>>,
          {
            initialState,
            metaReducers: [
              bulkOperationsMetaReducer,
              taskSharedCrudMetaReducer,
              taskSharedSchedulingMetaReducer,
              plannerSharedMetaReducer,
              shortSyntaxSharedMetaReducer,
            ],
          },
        ),
        EffectsModule.forRoot([TimeBlockSyncEffects]),
      ],
      providers: [
        { provide: MatDialog, useValue: {} },
        { provide: PluginBridgeService, useValue: {} },
        { provide: DateService, useValue: { todayStr: () => TODAY } },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        { provide: PluginHttpService, useValue: { createHttpHelper: () => ({}) } },
        {
          provide: TaskService,
          useValue: { getByIdOnce$: (id: string) => of(getTask(id)) },
        },
        {
          provide: PluginIssueProviderRegistryService,
          useValue: {
            getConfigFields: () => [],
            getProvider: () => ({
              pluginId: 'google-calendar-provider',
              definition: {
                getHeaders: () => ({}),
                timeBlock: { upsertEvent, upsertAllDayEvent, deleteEvent },
              },
            }),
          },
        },
      ],
    });
    store = TestBed.inject(Store);
  };

  const getTask = (id: string): Task => {
    let task!: Task;
    store
      .pipe(
        first(),
        map(
          (s) =>
            (s as Record<string, { entities: Record<string, Task> }>)[TASK_FEATURE_NAME]
              .entities[id],
        ),
      )
      .subscribe((t) => (task = t));
    return task;
  };
  const run = (action: Action): void => {
    store.dispatch(action);
    tick(COALESCE_MS);
    flush();
  };
  const planForToday = (
    taskIds: string[],
  ): ReturnType<typeof TaskSharedActions.planTasksForToday> =>
    TaskSharedActions.planTasksForToday({
      taskIds,
      today: TODAY,
      startOfNextDayDiffMs: 0,
    });
  const deletedIds = (): string[] => deleteEvent.calls.allArgs().map(([id]) => id);

  const clearingActions: [string, () => Action][] = [
    [
      'planning it for a day (Schedule all-day area)',
      () => PlannerActions.planTaskForDay({ task: timed, day: '2026-05-16' }),
    ],
    [
      'moving it before a task without a time',
      () => PlannerActions.moveBeforeTask({ fromTask: timed, toTaskId: planned.id }),
    ],
    [
      'short syntax with only a day',
      () =>
        TaskSharedActions.applyShortSyntax({
          task: timed,
          taskChanges: {},
          schedulingInfo: { day: '2026-05-16' },
        }),
    ],
    ['adding it to Today from another day', () => planForToday([timed.id])],
  ];

  for (const [name, createAction] of clearingActions) {
    it(`deletes the block once after ${name}`, fakeAsync(() => {
      setup();
      run(createAction());

      expect(getTask(timed.id).dueWithTime).toBeUndefined();
      expect(deletedIds()).toEqual([timed.id]);
      expect(upsertEvent).not.toHaveBeenCalled();
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
    }));

    it(`writes one all-day block instead while that option is on: ${name}`, fakeAsync(() => {
      setup(undefined, { isAutoTimeBlockAllDay: true });
      run(createAction());

      expect(deleteEvent).not.toHaveBeenCalled();
      expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
    }));
  }

  it('deletes the block when the reminder dialog drops a time of today', fakeAsync(() => {
    setup();
    run(
      TaskSharedActions.planTasksForToday({
        taskIds: [timedToday.id],
        today: TODAY,
        startOfNextDayDiffMs: 0,
        isClearScheduledTime: true,
      }),
    );

    expect(getTask(timedToday.id).dueWithTime).toBeUndefined();
    expect(deletedIds()).toEqual([timedToday.id]);
  }));

  it('deletes the block of an overdue task added to Today', fakeAsync(() => {
    const overdue = { ...timed, dueWithTime: new Date(2026, 4, 12, 15).getTime() };
    setup([overdue]);
    run(planForToday([overdue.id]));

    expect(getTask(overdue.id).dueWithTime).toBeUndefined();
    expect(deletedIds()).toEqual([overdue.id]);
  }));

  describe('dragging a timed subtask to the Done list', () => {
    const convert = (isDone?: boolean): Action =>
      TaskSharedActions.convertToMainTask({
        task: timedSub,
        parentTagIds: [],
        isDone,
        today: TODAY,
      });

    it('deletes the block', fakeAsync(() => {
      setup([parent, timedSub]);
      run(convert(true));

      expect(getTask(timedSub.id).dueWithTime).toBeUndefined();
      expect(deletedIds()).toEqual([timedSub.id]);
    }));

    it('writes one all-day block instead while that option is on', fakeAsync(() => {
      setup([parent, timedSub], { isAutoTimeBlockAllDay: true });
      run(convert(true));

      expect(deleteEvent).not.toHaveBeenCalled();
      expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
    }));

    it('keeps the block of a subtask that only becomes a main task', fakeAsync(() => {
      setup([parent, timedSub]);
      run(convert());

      expect(getTask(timedSub.id).parentId).toBeUndefined();
      expect(deleteEvent).not.toHaveBeenCalled();
    }));
  });

  it('deletes only the blocks of the tasks that lost their time', fakeAsync(() => {
    setup();
    run(planForToday([timed.id, timedToday.id, planned.id]));

    expect(getTask(timedToday.id).dueWithTime).toBe(timedToday.dueWithTime);
    expect(deletedIds()).toEqual([timed.id]);
  }));

  it('still deletes the block when an edit follows right away', fakeAsync(() => {
    setup();
    store.dispatch(PlannerActions.planTaskForDay({ task: timed, day: '2026-05-16' }));
    run(
      TaskSharedActions.updateTask({
        task: { id: timed.id, changes: { title: 'Renamed' } },
      }),
    );

    expect(deletedIds()).toEqual([timed.id]);
    expect(upsertEvent).not.toHaveBeenCalled();
  }));

  it('sends nothing for a task that had no time', fakeAsync(() => {
    setup();
    run(PlannerActions.planTaskForDay({ task: planned, day: '2026-05-16' }));

    expect(getTask(planned.id).dueDay).toBe('2026-05-16');
    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  it('keeps the block when the move does not happen', fakeAsync(() => {
    setup();
    run(PlannerActions.moveBeforeTask({ fromTask: timed, toTaskId: 'missing' }));

    expect(getTask(timed.id).dueWithTime).toBe(timed.dueWithTime);
    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  it('sends nothing for a task imported from the block calendar', fakeAsync(() => {
    const imported = {
      ...timed,
      issueId: 'event-1',
      issueProviderId: PROVIDER_ID,
      issueType: PROVIDER_KEY,
    } as Task;
    setup([imported]);
    run(PlannerActions.planTaskForDay({ task: imported, day: '2026-05-16' }));

    expect(getTask(timed.id).dueWithTime).toBeUndefined();
    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  it('sends nothing for the automatic day change', fakeAsync(() => {
    setup();
    run(markAutomaticDayPlanAction(planForToday([timed.id])));

    expect(getTask(timed.id).dueWithTime).toBeUndefined();
    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  it('sends nothing while auto time blocking is off', fakeAsync(() => {
    setup(undefined, { isAutoTimeBlock: false });
    run(PlannerActions.planTaskForDay({ task: timed, day: '2026-05-16' }));

    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  it('sends nothing for a synced operation', fakeAsync(() => {
    setup();
    run(
      bulkApplyOperations({
        localClientId: 'local',
        operations: [
          {
            id: 'op-1',
            opType: OpType.Update,
            entityType: 'TASK',
            entityId: timed.id,
            actionType: ActionType.PLANNER_PLAN_TASK_FOR_DAY,
            payload: { task: timed, day: '2026-05-16' },
            vectorClock: { remote: 1 },
            clientId: 'remote',
            timestamp: 1,
            schemaVersion: 1,
          },
        ],
      }),
    );

    expect(getTask(timed.id).dueWithTime).toBeUndefined();
    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  // An import, another plugin and the REST API all set a day with updateTask.
  describe('an update to a past day (all-day blocks on)', () => {
    const overdue = createMockTask({ id: 'overdue', dueDay: '2026-05-08' });
    const undated = createMockTask({ id: 'undated' });

    const update = (id: string, changes: Partial<Task>): Action =>
      TaskSharedActions.updateTask({ task: { id, changes } });
    // What updateTaskAfterMakingItRepeatable$ dispatches for the first occurrence.
    const startToRepeat = (id: string, firstDay: string): void => {
      const task = { ...getTask(id), repeatCfgId: 'cfg-1' };
      store.dispatch(update(id, { created: 1, dueDay: firstDay }));
      run(PlannerActions.planTaskForDay({ task, day: firstDay }));
    };
    const writtenDays = (): [string, string][] =>
      upsertAllDayEvent.calls.allArgs().map(([id, { dueDay }]) => [id, dueDay]);

    beforeEach(() => {
      setup([timed, planned, overdue, undated], { isAutoTimeBlockAllDay: true });
    });

    it('moves the block of a task that already had a day or a time', fakeAsync(() => {
      run(update(planned.id, { dueDay: '2026-05-10' }));
      run(update(overdue.id, { dueDay: '2026-05-11' }));
      run(update(timed.id, { dueDay: '2026-05-12', dueWithTime: undefined }));

      expect(writtenDays()).toEqual([
        [planned.id, '2026-05-10'],
        [overdue.id, '2026-05-11'],
        [timed.id, '2026-05-12'],
      ]);
      expect(upsertEvent).not.toHaveBeenCalled();
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    it('moves the block of an overdue task that starts to repeat on another past day', fakeAsync(() => {
      startToRepeat(overdue.id, '2026-05-11');

      expect(writtenDays()).toEqual([[overdue.id, '2026-05-11']]);
    }));

    it('writes nothing for an overdue task that starts to repeat on its own day', fakeAsync(() => {
      startToRepeat(overdue.id, overdue.dueDay as string);

      expect(getTask(overdue.id).created).toBe(1);
      expect(writtenDays()).toEqual([]);
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    it('writes one all-day block when planning a task for its own past day clears a time', fakeAsync(() => {
      // A plugin that sets only a day leaves the time in place.
      run(update(timed.id, { dueDay: '2026-05-08' }));
      expect(getTask(timed.id).dueWithTime).toBe(timed.dueWithTime);
      expect(writtenDays()).toEqual([]);

      run(PlannerActions.planTaskForDay({ task: getTask(timed.id), day: '2026-05-08' }));

      expect(getTask(timed.id).dueWithTime).toBeUndefined();
      expect(writtenDays()).toEqual([[timed.id, '2026-05-08']]);
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    it('writes nothing for an imported overdue task, also when its repeat moves it', fakeAsync(() => {
      store.dispatch(update(undated.id, { dueDay: '2026-05-08' }));
      startToRepeat(undated.id, '2026-05-11');

      expect(getTask(undated.id).dueDay).toBe('2026-05-11');
      expect(writtenDays()).toEqual([]);
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    const laterBlocks: [string, () => Action, () => jasmine.Spy][] = [
      [
        'all-day',
        () =>
          PlannerActions.planTaskForDay({ task: getTask(undated.id), day: '2026-05-20' }),
        () => upsertAllDayEvent,
      ],
      [
        'timed',
        () =>
          TaskSharedActions.scheduleTaskWithTime({
            task: getTask(undated.id),
            dueWithTime: timed.dueWithTime as number,
            isMoveToBacklog: false,
          }),
        () => upsertEvent,
      ],
    ];
    for (const [name, createAction, getWriteSpy] of laterBlocks) {
      it(`moves the ${name} block an imported overdue task got later`, fakeAsync(() => {
        run(update(undated.id, { dueDay: '2026-05-08' }));
        run(createAction());
        expect(getWriteSpy()).toHaveBeenCalledTimes(1);
        upsertAllDayEvent.calls.reset();

        run(update(undated.id, { dueDay: '2026-05-11', dueWithTime: undefined }));

        expect(writtenDays()).toEqual([[undated.id, '2026-05-11']]);
      }));
    }
  });
});
