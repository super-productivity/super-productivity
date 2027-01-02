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
import { ActionType, Operation, OpType } from '../../../op-log/core/operation.types';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { plannerSharedMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/planner-shared.reducer';
import { shortSyntaxSharedMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/short-syntax-shared.reducer';
import { taskSharedCrudMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-crud.reducer';
import { taskSharedDeadlineMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-deadline.reducer';
import { taskSharedSchedulingMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-scheduling.reducer';
import {
  createBaseState,
  createMockTask,
} from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { CONFIG_FEATURE_NAME } from '../../config/store/global-config.reducer';
import { ISSUE_PROVIDER_DEFAULT_COMMON_CFG } from '../../issue/issue.const';
import { IssueProviderActions } from '../../issue/store/issue-provider.actions';
import { issueProviderReducer } from '../../issue/store/issue-provider.reducer';
import { PlannerActions } from '../../planner/store/planner.actions';
import { addSubTask } from '../../tasks/store/task.actions';
import { TaskInternalEffects } from '../../tasks/store/task-internal.effects';
import { TASK_FEATURE_NAME, taskReducer } from '../../tasks/store/task.reducer';
import { Task } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { WorkContextType } from '../../work-context/work-context.model';
import { WorkContextService } from '../../work-context/work-context.service';
import { markAutomaticAction } from './automatic-actions';
import { COALESCE_MS, TimeBlockSyncEffects } from './time-block-sync.effects';

const TODAY = '2026-05-14';
const PROVIDER_ID = 'ip-1';
const PROVIDER_KEY = 'plugin:google-calendar-provider';

// Real store and reducers: whether an action drops a task's time is the
// reducers' decision, so a mocked store could not show a left-behind block.
describe('TimeBlockSyncEffects: actions that clear the time', () => {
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
    defaultEstimate = 0,
  ): void => {
    deleteEvent = jasmine.createSpy('deleteEvent').and.resolveTo(undefined);
    upsertEvent = jasmine.createSpy('upsertEvent').and.resolveTo(undefined);
    upsertAllDayEvent = jasmine.createSpy('upsertAllDayEvent').and.resolveTo(undefined);
    const base = {
      ...createBaseState(),
      [CONFIG_FEATURE_NAME]: {
        ...DEFAULT_GLOBAL_CONFIG,
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          defaultEstimate,
          defaultEstimateSubTasks: defaultEstimate,
        },
      },
    };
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
              taskSharedDeadlineMetaReducer,
              taskSharedSchedulingMetaReducer,
              plannerSharedMetaReducer,
              shortSyntaxSharedMetaReducer,
            ],
          },
        ),
        EffectsModule.forRoot([TimeBlockSyncEffects, TaskInternalEffects]),
      ],
      providers: [
        { provide: MatDialog, useValue: {} },
        { provide: DateService, useValue: { todayStr: () => TODAY } },
        { provide: PluginBridgeService, useValue: {} },
        { provide: WorkContextService, useValue: { mainListTaskIds$: of([]) } },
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

  for (const isAutoTimeBlockAllDay of [false, true]) {
    it(`deletes the block of a task unscheduled with "@none", all-day blocks ${isAutoTimeBlockAllDay ? 'on' : 'off'}`, fakeAsync(() => {
      setup(undefined, { isAutoTimeBlockAllDay });
      for (const task of [timed, planned]) {
        run(
          TaskSharedActions.applyShortSyntax({
            task,
            taskChanges: { dueWithTime: null, dueDay: null },
          }),
        );
      }

      // a day has a block only with all-day blocks on
      expect(deletedIds()).toEqual(
        isAutoTimeBlockAllDay ? [timed.id, planned.id] : [timed.id],
      );
      expect(upsertEvent).not.toHaveBeenCalled();
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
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

  for (const move of ['transfer', 'plan']) {
    it(`deletes a timed mirror from another calendar on a Planner ${move}`, fakeAsync(() => {
      const imported: Task = {
        ...timed,
        issueId: 'event-1',
        issueProviderId: 'other-provider',
        issueType: PROVIDER_KEY,
      };
      setup([imported], { isAutoTimeBlockAllDay: true });
      run(
        move === 'transfer'
          ? PlannerActions.transferTask({
              task: imported,
              prevDay: '2026-05-15',
              newDay: '2026-05-16',
              targetIndex: 0,
              today: TODAY,
            })
          : PlannerActions.planTaskForDay({ task: imported, day: '2026-05-16' }),
      );

      expect(getTask(imported.id).dueDay).toBe('2026-05-16');
      expect(deletedIds()).toEqual([imported.id]);
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
    }));
  }

  it('backfills on every enable and skips unrelated provider edits', fakeAsync(() => {
    setup([{ ...planned, dueDay: getDbDateStr() }], { isAutoTimeBlockAllDay: true });
    const save = (enabled: boolean): void =>
      run(
        IssueProviderActions.updateIssueProvider({
          issueProvider: {
            id: PROVIDER_ID,
            changes: {
              pluginConfig: { isAutoTimeBlock: true, isAutoTimeBlockAllDay: enabled },
            },
          },
        }),
      );

    save(true);
    expect(upsertAllDayEvent).not.toHaveBeenCalled();
    save(false);
    save(true);
    expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
    save(false);
    save(true);
    expect(upsertAllDayEvent).toHaveBeenCalledTimes(2);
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
    run(markAutomaticAction(planForToday([timed.id])));

    expect(getTask(timed.id).dueWithTime).toBeUndefined();
    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  it('sends nothing while auto time blocking is off', fakeAsync(() => {
    setup(undefined, { isAutoTimeBlock: false });
    run(PlannerActions.planTaskForDay({ task: timed, day: '2026-05-16' }));

    expect(deleteEvent).not.toHaveBeenCalled();
  }));

  describe('setting a day by updateTask, as a task import does', () => {
    const setDay = (id: string, dueDay: string): void =>
      run(TaskSharedActions.updateTask({ task: { id, changes: { dueDay } } }));
    const unplanned = createMockTask({ id: 'unplanned' });

    beforeEach(() => {
      setup([unplanned, planned, timed], { isAutoTimeBlockAllDay: true });
    });

    it('sends nothing for a first day in the past', fakeAsync(() => {
      setDay(unplanned.id, '2026-05-13');

      expect(getTask(unplanned.id).dueDay).toBe('2026-05-13');
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    it('writes a block for a first day from today on', fakeAsync(() => {
      setDay(unplanned.id, TODAY);

      expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEvent.calls.mostRecent().args[1].dueDay).toBe(TODAY);
    }));

    // The actions of updateTaskAfterMakingItRepeatable$, in its order.
    it('writes nothing for an overdue task the import makes repeatable', fakeAsync(() => {
      const { id } = unplanned;
      const day = '2026-05-13';
      for (const changes of [{ dueDay: day }, { dueDay: day }, { title: 'Repeating' }]) {
        store.dispatch(TaskSharedActions.updateTask({ task: { id, changes } }));
      }
      run(PlannerActions.planTaskForDay({ task: getTask(id), day }));

      expect(getTask(id).dueDay).toBe(day);
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
    }));
  });

  // Plugins, the local REST API and task imports all end in a plain `updateTask`.
  describe('setting a time by updateTask, as plugins and the REST API do', () => {
    const HOUR = 60 * 60 * 1000;
    const TEN_MINUTES = 10 * 60 * 1000;
    const update = (id: string, changes: Partial<Task>): void =>
      run(TaskSharedActions.updateTask({ task: { id, changes } }));
    const unplanned = createMockTask({ id: 'unplanned' });
    const done = createMockTask({ id: 'done', isDone: true });
    const tasks = [unplanned, done, planned, timed];

    for (const isAutoTimeBlockAllDay of [false, true]) {
      describe(`with all-day blocks ${isAutoTimeBlockAllDay ? 'on' : 'off'}`, () => {
        beforeEach(() => setup(tasks, { isAutoTimeBlockAllDay }));

        it('moves the block once', fakeAsync(() => {
          const dueWithTime = new Date(2026, 4, 18, 9).getTime();
          update(timed.id, { dueWithTime });

          expect(upsertEvent).toHaveBeenCalledTimes(1);
          expect(upsertEvent.calls.mostRecent().args[0]).toBe(timed.id);
          expect(upsertEvent.calls.mostRecent().args[1].dueWithTime).toBe(dueWithTime);
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        it('deletes the block once when the time is cleared', fakeAsync(() => {
          update(timed.id, { dueWithTime: null });

          expect(deletedIds()).toEqual([timed.id]);
          expect(upsertEvent).not.toHaveBeenCalled();
          expect(upsertAllDayEvent).not.toHaveBeenCalled();
        }));

        it('deletes the block of a task scheduled, unscheduled and renamed during one write', fakeAsync(() => {
          const { id } = unplanned;
          let finishWrite!: () => void;
          upsertEvent.and.returnValue(
            new Promise<void>((resolve) => (finishWrite = resolve)),
          );
          store.dispatch(
            TaskSharedActions.scheduleTaskWithTime({
              task: unplanned,
              dueWithTime: Date.now() + HOUR,
              isMoveToBacklog: false,
            }),
          );
          tick(COALESCE_MS);
          expect(upsertEvent).toHaveBeenCalledTimes(1);

          store.dispatch(TaskSharedActions.unscheduleTask({ id }));
          store.dispatch(
            TaskSharedActions.updateTask({ task: { id, changes: { title: 'Renamed' } } }),
          );
          tick(COALESCE_MS);
          finishWrite();
          flush();

          expect(getTask(id).dueWithTime).toBeFalsy();
          expect(deletedIds()).toEqual([id]);
        }));

        it('writes a block for a first time that is upcoming', fakeAsync(() => {
          const dueWithTime = Date.now() + HOUR;
          update(unplanned.id, { dueWithTime });

          expect(upsertEvent).toHaveBeenCalledTimes(1);
          expect(upsertEvent.calls.mostRecent().args[1].dueWithTime).toBe(dueWithTime);
        }));

        it('writes a block for a first time whose slot is still running', fakeAsync(() => {
          update(unplanned.id, { dueWithTime: Date.now() - TEN_MINUTES });

          expect(upsertEvent).toHaveBeenCalledTimes(1);
        }));

        it('sends nothing for a first time in the past', fakeAsync(() => {
          const dueWithTime = Date.now() - HOUR;
          update(unplanned.id, { dueWithTime });

          expect(getTask(unplanned.id).dueWithTime).toBe(dueWithTime);
          expect(upsertEvent).not.toHaveBeenCalled();
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        it('sends nothing for the first time of a finished task', fakeAsync(() => {
          update(done.id, { dueWithTime: Date.now() + HOUR });

          expect(upsertEvent).not.toHaveBeenCalled();
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        for (const changes of [{}, { title: 'Renamed' }]) {
          const suffix = changes.title ? ' and a title' : '';
          it(`creates nothing when a poll gives a task its time${suffix}`, fakeAsync(() => {
            const dueWithTime = Date.now() + HOUR;
            update(unplanned.id, { ...changes, dueWithTime, issueWasUpdated: true });

            expect(getTask(unplanned.id).dueWithTime).toBe(dueWithTime);
            expect(upsertEvent).not.toHaveBeenCalled();
            expect(upsertAllDayEvent).not.toHaveBeenCalled();
            expect(deleteEvent).not.toHaveBeenCalled();
          }));
        }

        for (const dueDay of [undefined, '2026-05-16']) {
          it(`sends nothing when a poll clears the time (day: ${dueDay})`, fakeAsync(() => {
            const changes = { title: 'A', dueWithTime: null, dueDay };
            update(timed.id, { ...changes, issueWasUpdated: true });

            expect(getTask(timed.id).dueWithTime).toBeNull();
            expect(upsertEvent).not.toHaveBeenCalled();
            expect(upsertAllDayEvent).not.toHaveBeenCalled();
            expect(deleteEvent).not.toHaveBeenCalled();
          }));
        }

        for (const clear of [
          { dueWithTime: null },
          { dueWithTime: null, dueDay: null },
        ]) {
          const fields = Object.keys(clear).join(' and ');
          it(`deletes the block when a rename directly follows clearing ${fields}`, fakeAsync(() => {
            for (const changes of [clear, { title: 'Renamed' }]) {
              store.dispatch(
                TaskSharedActions.updateTask({ task: { id: timed.id, changes } }),
              );
            }
            tick(10000);

            expect(deletedIds()).toEqual([timed.id]);
            expect(upsertEvent).not.toHaveBeenCalled();
          }));
        }

        // Only while that option is on does the day have a block to replace.
        const count = isAutoTimeBlockAllDay ? 1 : 0;
        it(`writes ${count} blocks when a poll turns a day into a time`, fakeAsync(() => {
          const dueWithTime = Date.now() + HOUR;
          update(planned.id, { title: 'A', dueWithTime, issueWasUpdated: true });

          expect(getTask(planned.id).dueWithTime).toBe(dueWithTime);
          expect(upsertEvent).toHaveBeenCalledTimes(count);
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        it(`writes ${count} blocks when a day becomes a past time`, fakeAsync(() => {
          update(planned.id, { dueWithTime: Date.now() - HOUR });

          expect(upsertEvent).toHaveBeenCalledTimes(count);
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        it('creates nothing when a poll times a task from another calendar', fakeAsync(() => {
          const imported: Partial<Task> = {
            issueId: 'event-1',
            issueProviderId: 'other-provider',
            issueType: PROVIDER_KEY,
          };
          TestBed.resetTestingModule();
          setup([{ ...planned, ...imported } as Task], { isAutoTimeBlockAllDay });
          const dueWithTime = Date.now() + HOUR;
          update(planned.id, { title: 'A', dueWithTime, issueWasUpdated: true });

          expect(upsertEvent).not.toHaveBeenCalled();
        }));
      });
    }

    it('writes one all-day block instead when a day replaces the time', fakeAsync(() => {
      setup(tasks, { isAutoTimeBlockAllDay: true });
      update(timed.id, { dueWithTime: null, dueDay: '2026-05-16' });

      expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
      expect(upsertAllDayEvent.calls.mostRecent().args[1].dueDay).toBe('2026-05-16');
      expect(deleteEvent).not.toHaveBeenCalled();
      expect(upsertEvent).not.toHaveBeenCalled();
    }));

    // A script that sends all fields also sends the empty time.
    it('keeps the all-day block of an overdue task renamed with an empty time', fakeAsync(() => {
      const overdue = createMockTask({ id: 'overdue', dueDay: '2026-05-13' });
      setup([overdue], { isAutoTimeBlockAllDay: true });
      update(overdue.id, { title: 'Renamed', dueWithTime: null });

      expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    it('deletes the block when a day replaces the time while all-day blocks are off', fakeAsync(() => {
      setup(tasks);
      update(timed.id, { dueWithTime: null, dueDay: '2026-05-16' });

      expect(deletedIds()).toEqual([timed.id]);
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
    }));

    it('still writes a past time the user schedules', fakeAsync(() => {
      setup(tasks);
      run(
        TaskSharedActions.scheduleTaskWithTime({
          task: unplanned,
          dueWithTime: Date.now() - HOUR,
          isMoveToBacklog: false,
        }),
      );

      expect(upsertEvent).toHaveBeenCalledTimes(1);
    }));

    it('sends nothing for a synced time change', fakeAsync(() => {
      setup(tasks);
      const dueWithTime = new Date(2026, 4, 18, 9).getTime();
      const createOp = (id: string, changes: Partial<Task>): Operation => ({
        id,
        opType: OpType.Update,
        entityType: 'TASK',
        entityId: timed.id,
        actionType: ActionType.TASK_SHARED_UPDATE,
        payload: { task: { id: timed.id, changes } },
        vectorClock: { remote: 1 },
        clientId: 'remote',
        timestamp: 1,
        schemaVersion: 1,
      });
      for (const change of [dueWithTime, null]) {
        run(
          bulkApplyOperations({
            localClientId: 'local',
            operations: [createOp(`op-${change}`, { dueWithTime: change })],
          }),
        );
        expect(getTask(timed.id).dueWithTime).toBe(change);
      }

      expect(upsertEvent).not.toHaveBeenCalled();
      expect(deleteEvent).not.toHaveBeenCalled();
    }));
  });

  // The REST API, assistant captures and copies set the time in the `addTask` itself (#12510).
  describe('creating a task with a time', () => {
    const HOUR = 60 * 60 * 1000;
    const createAdd = (task: Task): ReturnType<typeof TaskSharedActions.addTask> =>
      TaskSharedActions.addTask({
        task,
        workContextId: 'project1',
        workContextType: WorkContextType.PROJECT,
        isAddToBacklog: false,
        isAddToBottom: false,
      });
    const createNew = (offsetMs: number, partial: Partial<Task> = {}): Task =>
      createMockTask({
        id: 'new',
        dueWithTime: Date.now() + offsetMs,
        ...partial,
      });

    for (const isAutoTimeBlockAllDay of [false, true]) {
      describe(`with all-day blocks ${isAutoTimeBlockAllDay ? 'on' : 'off'}`, () => {
        beforeEach(() => setup([], { isAutoTimeBlockAllDay }));

        it('writes one block for an upcoming time', fakeAsync(() => {
          const task = createNew(HOUR);
          run(createAdd(task));

          expect(upsertEvent).toHaveBeenCalledTimes(1);
          expect(upsertEvent.calls.mostRecent().args[0]).toBe(task.id);
          expect(upsertEvent.calls.mostRecent().args[1].dueWithTime).toBe(
            task.dueWithTime,
          );
          expect(upsertAllDayEvent).not.toHaveBeenCalled();
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        const withoutBlock: [string, () => Task][] = [
          ['a time whose slot is over', () => createNew(-HOUR)],
          [
            'a finished task (duplicated project)',
            () => createNew(HOUR, { isDone: true }),
          ],
          ['a repeat instance', () => createNew(HOUR, { repeatCfgId: 'cfg-1' })],
          [
            'a task created from an issue',
            () =>
              createNew(HOUR, {
                issueId: '12',
                issueProviderId: 'other-provider',
                issueType: 'GITHUB',
              }),
          ],
        ];
        for (const [name, createTask] of withoutBlock) {
          it(`sends nothing for ${name}`, fakeAsync(() => {
            const task = createTask();
            run(createAdd(task));

            expect(getTask(task.id).dueWithTime).toBe(task.dueWithTime);
            expect(upsertEvent).not.toHaveBeenCalled();
            expect(upsertAllDayEvent).not.toHaveBeenCalled();
            expect(deleteEvent).not.toHaveBeenCalled();
          }));
        }
      });
    }

    // The add task bar schedules the task right after adding it.
    for (const [name, offsetMs] of [
      ['an upcoming', HOUR],
      ['a past', -HOUR],
    ] as const) {
      it(`writes one block when ${name} time is also scheduled`, fakeAsync(() => {
        setup([]);
        const task = createNew(offsetMs);
        store.dispatch(createAdd(task));
        run(
          TaskSharedActions.scheduleTaskWithTime({
            task,
            dueWithTime: task.dueWithTime as number,
            isMoveToBacklog: false,
          }),
        );

        expect(upsertEvent).toHaveBeenCalledTimes(1);
      }));
    }

    // setDefaultEstimateIfNonGiven$ sets the estimate right after the task is added.
    describe('with a default estimate', () => {
      const runAdd = (task: Task): void => {
        setup([], { isAutoTimeBlockAllDay: true }, HOUR / 2);
        run(createAdd(task));
        expect(getTask(task.id).timeEstimate).toBe(HOUR / 2);
      };

      it('writes one block with the estimate for an upcoming time', fakeAsync(() => {
        runAdd(createNew(HOUR, { timeEstimate: 0 }));

        expect(upsertEvent).toHaveBeenCalledTimes(1);
        expect(upsertEvent.calls.mostRecent().args[1].durationMs).toBe(HOUR / 2);
      }));

      it('sends nothing for a time whose slot is over', fakeAsync(() => {
        runAdd(createNew(-HOUR, { timeEstimate: 0 }));

        expect(upsertEvent).not.toHaveBeenCalled();
      }));

      it('sends nothing for a repeat instance on a day', fakeAsync(() => {
        runAdd(
          createMockTask({
            id: 'new',
            dueDay: getDbDateStr(),
            repeatCfgId: 'cfg-1',
            timeEstimate: 0,
          }),
        );

        expect(upsertAllDayEvent).not.toHaveBeenCalled();
      }));
    });

    // The reducer plans a task that is due today for today; the action has no day.
    for (const defaultEstimate of [0, HOUR]) {
      it(`writes an all-day block for a deadline today (default estimate ${defaultEstimate})`, fakeAsync(() => {
        setup([], { isAutoTimeBlockAllDay: true }, defaultEstimate);
        const today = getDbDateStr();
        const task = createMockTask({ id: 'new', deadlineDay: today, timeEstimate: 0 });
        run({
          ...createAdd(task),
          autoPlanToday: today,
          autoPlanStartOfNextDayDiffMs: 0,
        } as Action);

        expect(getTask(task.id).dueDay).toBe(today);
        expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
        expect(deleteEvent).not.toHaveBeenCalled();
      }));
    }

    it('sends nothing for a task without a day or time', fakeAsync(() => {
      setup([], { isAutoTimeBlockAllDay: true });
      run(createAdd(createMockTask({ id: 'new' })));

      expect(upsertEvent).not.toHaveBeenCalled();
      expect(upsertAllDayEvent).not.toHaveBeenCalled();
      expect(deleteEvent).not.toHaveBeenCalled();
    }));

    it('sends nothing for a synced new task', fakeAsync(() => {
      setup([]);
      const task = createNew(HOUR);
      run(
        bulkApplyOperations({
          localClientId: 'local',
          operations: [
            {
              id: 'op-1',
              opType: OpType.Create,
              entityType: 'TASK',
              entityId: task.id,
              actionType: ActionType.TASK_SHARED_ADD,
              payload: {
                task,
                workContextId: 'project1',
                workContextType: WorkContextType.PROJECT,
                isAddToBacklog: false,
                isAddToBottom: false,
              },
              vectorClock: { remote: 1 },
              clientId: 'remote',
              timestamp: 1,
              schemaVersion: 1,
            },
          ],
        }),
      );

      expect(getTask(task.id).dueWithTime).toBe(task.dueWithTime);
      expect(upsertEvent).not.toHaveBeenCalled();
    }));
  });

  // The REST API, plugins and copies create subtasks with `addSubTask`.
  describe('creating a subtask', () => {
    const HOUR = 60 * 60 * 1000;
    const createSub = (partial: Partial<Task>): Task =>
      createMockTask({ id: 'newSub', parentId: 'emptyParent', ...partial });
    const imported: Partial<Task> = {
      issueId: '12',
      issueProviderId: 'other-provider',
      issueType: 'CALDAV',
    };

    // With a default estimate, an `updateTask` follows right after the subtask is added.
    for (const defaultEstimate of [0, HOUR / 2]) {
      const runAdd = (task: Task, isAutoTimeBlockAllDay = true): void => {
        const emptyParent = createMockTask({ id: 'emptyParent' });
        setup([emptyParent], { isAutoTimeBlockAllDay }, defaultEstimate);
        run(addSubTask({ task, parentId: emptyParent.id }));
        expect(getTask(task.id).timeEstimate).toBe(defaultEstimate);
      };

      describe(`with a default estimate of ${defaultEstimate}`, () => {
        it('writes one block for an upcoming time', fakeAsync(() => {
          const dueWithTime = Date.now() + HOUR;
          runAdd(createSub({ dueWithTime }));

          expect(upsertEvent).toHaveBeenCalledTimes(1);
          expect(upsertEvent.calls.mostRecent().args[0]).toBe('newSub');
          expect(upsertEvent.calls.mostRecent().args[1].dueWithTime).toBe(dueWithTime);
          expect(upsertAllDayEvent).not.toHaveBeenCalled();
          expect(deleteEvent).not.toHaveBeenCalled();
        }));

        it('writes one all-day block for a day while that option is on', fakeAsync(() => {
          runAdd(createSub({ dueDay: '2026-05-20' }));

          expect(upsertAllDayEvent).toHaveBeenCalledTimes(1);
          expect(upsertAllDayEvent.calls.mostRecent().args[1].dueDay).toBe('2026-05-20');
          expect(upsertEvent).not.toHaveBeenCalled();
        }));

        it('sends nothing for a day while all-day blocks are off', fakeAsync(() => {
          runAdd(createSub({ dueDay: '2026-05-20' }), false);

          expect(upsertAllDayEvent).not.toHaveBeenCalled();
          expect(upsertEvent).not.toHaveBeenCalled();
        }));

        const withoutBlock: [string, () => Partial<Task>][] = [
          ['a time whose slot is over', () => ({ dueWithTime: Date.now() - HOUR })],
          ['a past day', () => ({ dueDay: '2026-05-13' })],
          [
            'a finished subtask (duplicated task)',
            () => ({ dueWithTime: Date.now() + HOUR, isDone: true }),
          ],
          [
            'a repeat instance',
            () => ({ dueWithTime: Date.now() + HOUR, repeatCfgId: 'cfg-1' }),
          ],
          [
            'a timed subtask created from an issue',
            () => ({ dueWithTime: Date.now() + HOUR, ...imported }),
          ],
          [
            'a planned subtask created from an issue',
            () => ({ dueDay: '2026-05-20', ...imported }),
          ],
        ];
        for (const [name, createPartial] of withoutBlock) {
          it(`sends nothing for ${name}`, fakeAsync(() => {
            runAdd(createSub(createPartial()));

            expect(upsertEvent).not.toHaveBeenCalled();
            expect(upsertAllDayEvent).not.toHaveBeenCalled();
            expect(deleteEvent).not.toHaveBeenCalled();
          }));
        }
      });
    }
  });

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
});
