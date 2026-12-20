import { TestBed } from '@angular/core/testing';
import { AddTasksForTomorrowService } from './add-tasks-for-tomorrow.service';
import { Store } from '@ngrx/store';
import { TaskRepeatCfgService } from '../task-repeat-cfg/task-repeat-cfg.service';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { BehaviorSubject, of } from 'rxjs';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { TaskRepeatCfg } from '../task-repeat-cfg/task-repeat-cfg.model';
import { TaskWithDueTime, TaskWithDueDay, TaskCopy } from '../tasks/task.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import {
  selectAllTasksWithDueTime,
  selectTasksDueForDay,
  selectTaskSchedulingSnapshotRecord,
  selectTasksWithDueTimeForDay,
} from '../tasks/store/task.selectors';
import { selectTodayTaskIds } from '../work-context/store/work-context.selectors';
import { selectTodayStr } from '../../root-store/app-state/app-state.selectors';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DateService } from '../../core/date/date.service';

// Helper to access private methods for testing
type PrivateService = {
  _sortAll(tasks: TaskCopy[]): TaskCopy[];
  _movePlannedTasksToToday(
    tasks: TaskCopy[],
    today: string,
    startOfNextDayDiffMs: number,
  ): void;
};

describe('AddTasksForTomorrowService', () => {
  let service: AddTasksForTomorrowService;
  let store: MockStore;
  let taskRepeatCfgServiceMock: jasmine.SpyObj<TaskRepeatCfgService>;
  let globalTrackingIntervalServiceMock: { todayDateStr$: BehaviorSubject<string> };
  let dateServiceSpy: jasmine.SpyObj<DateService>;

  // Sample test data
  const today = new Date();
  const todayStr = getDbDateStr(today);

  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = getDbDateStr(tomorrow);

  const mockTaskWithDueTimeTomorrow: TaskWithDueTime = {
    id: 'task1',
    title: 'Task with due time',
    tagIds: [],
    projectId: 'project1',
    subTaskIds: [],
    timeSpentOnDay: {},
    timeEstimate: 0,
    timeSpent: 0,
    created: Date.now(),
    isDone: false,
    attachments: [],
    // eslint-disable-next-line no-mixed-operators
    dueWithTime: tomorrow.getTime() + 1000 * 60 * 60 * 14, // 2 PM tomorrow
  } as TaskWithDueTime;

  const mockTaskWithDueDayTomorrow: TaskWithDueDay = {
    id: 'task2',
    title: 'Task with due day',
    tagIds: [],
    projectId: 'project1',
    subTaskIds: [],
    timeSpentOnDay: {},
    timeEstimate: 0,
    timeSpent: 0,
    created: Date.now(),
    isDone: false,
    attachments: [],
    dueDay: tomorrowStr,
  } as TaskWithDueDay;

  const mockTaskWithDueTimeToday: TaskWithDueTime = {
    id: 'task3',
    title: 'Task with due time today',
    tagIds: [],
    projectId: 'project1',
    subTaskIds: [],
    timeSpentOnDay: {},
    timeEstimate: 0,
    timeSpent: 0,
    created: Date.now(),
    isDone: false,
    attachments: [],
    dueWithTime: new Date(today).setHours(16, 0, 0, 0), // 4 PM today
  } as TaskWithDueTime;

  const mockTaskWithDueDayToday: TaskWithDueDay = {
    id: 'task4',
    title: 'Task with due day today',
    tagIds: [],
    projectId: 'project1',
    subTaskIds: [],
    timeSpentOnDay: {},
    timeEstimate: 0,
    timeSpent: 0,
    created: Date.now(),
    isDone: false,
    attachments: [],
    dueDay: getDbDateStr(today),
  } as TaskWithDueDay;

  const mockRepeatCfg: TaskRepeatCfg = {
    id: 'repeat1',
    title: 'Repeatable task',
    projectId: 'project1',
    lastTaskCreationDay: '1970-01-01',
    tagIds: [],
    order: 0,
    isPaused: false,
    quickSetting: 'DAILY',
    repeatCycle: 'DAILY',
    repeatEvery: 1,
    startDate: todayStr, // Valid start date
    notes: undefined,
    repeatFromCompletionDate: false,
  } as TaskRepeatCfg;

  const mockRepeatCfg2: TaskRepeatCfg = {
    id: 'repeat2',
    title: 'Another Repeatable task',
    projectId: 'project1',
    lastTaskCreationDay: '1970-01-01',
    tagIds: [],
    order: 1,
    isPaused: false,
    quickSetting: 'DAILY',
    repeatCycle: 'DAILY',
    repeatEvery: 1,
    startDate: todayStr, // Valid start date
    notes: undefined,
    repeatFromCompletionDate: false,
  } as TaskRepeatCfg;

  // Setup before each test
  beforeEach(() => {
    taskRepeatCfgServiceMock = jasmine.createSpyObj('TaskRepeatCfgService', [
      'getRepeatableTasksForExactDay$',
      'getAllUnprocessedRepeatableTasks$',
      'createRepeatableTask',
    ]);

    // Create behavior subjects to simulate observables
    const todayDateStr$ = new BehaviorSubject<string>(todayStr);

    globalTrackingIntervalServiceMock = {
      todayDateStr$: todayDateStr$,
    };

    // Configure mock return values
    taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
    taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(of([]));
    taskRepeatCfgServiceMock.createRepeatableTask.and.returnValue(Promise.resolve());

    dateServiceSpy = jasmine.createSpyObj<DateService>('DateService', [
      'getLogicalTomorrowMs',
      'getLogicalTodayDate',
      'todayStr',
      'getStartOfNextDayDiffMs',
    ]);
    dateServiceSpy.getLogicalTomorrowMs.and.returnValue(
      new Date('2026-04-18T00:00:00Z').getTime(),
    );
    dateServiceSpy.getLogicalTodayDate.and.returnValue(new Date('2026-04-17T00:00:00Z'));
    dateServiceSpy.todayStr.and.returnValue(todayStr);
    dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(0);

    TestBed.configureTestingModule({
      providers: [
        AddTasksForTomorrowService,
        { provide: TaskRepeatCfgService, useValue: taskRepeatCfgServiceMock },
        {
          provide: GlobalTrackingIntervalService,
          useValue: globalTrackingIntervalServiceMock,
        },
        { provide: DateService, useValue: dateServiceSpy },
        provideMockStore({
          initialState: {
            planner: {
              days: {},
            },
            tasks: { ids: [], entities: {} },
            projects: { ids: [], entities: {} },
            tag: { ids: [], entities: {} },
          },
        }),
      ],
    });

    service = TestBed.inject(AddTasksForTomorrowService);
    store = TestBed.inject(Store) as MockStore;
  });

  describe('nrOfPlannerItemsForTomorrow$', () => {
    it('should count repeatable tasks due tomorrow', (done) => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(
        of([mockRepeatCfg, mockRepeatCfg2]),
      );
      store.overrideSelector(selectTasksWithDueTimeForDay, []);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTodayTaskIds, []);

      service.nrOfPlannerItemsForTomorrow$.subscribe((count) => {
        expect(count).toBe(2);
        done();
      });
    });

    it('should count tasks with due time tomorrow', (done) => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
      store.overrideSelector(selectTasksWithDueTimeForDay, [mockTaskWithDueTimeTomorrow]);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTodayTaskIds, []);

      service.nrOfPlannerItemsForTomorrow$.subscribe((count) => {
        expect(count).toBe(1);
        done();
      });
    });

    it('should count tasks with due day tomorrow', (done) => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
      store.overrideSelector(selectTasksWithDueTimeForDay, []);
      store.overrideSelector(selectTasksDueForDay, [mockTaskWithDueDayTomorrow]);
      store.overrideSelector(selectTodayTaskIds, []);

      service.nrOfPlannerItemsForTomorrow$.subscribe((count) => {
        expect(count).toBe(1);
        done();
      });
    });

    it('should exclude tasks that are already in today list', (done) => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
      store.overrideSelector(selectTasksWithDueTimeForDay, [mockTaskWithDueTimeTomorrow]);
      store.overrideSelector(selectTasksDueForDay, [mockTaskWithDueDayTomorrow]);
      store.overrideSelector(selectTodayTaskIds, ['task1']); // task1 is already in today

      service.nrOfPlannerItemsForTomorrow$.subscribe((count) => {
        expect(count).toBe(1); // Only task2 should be counted
        done();
      });
    });

    it('should count all types of tasks combined', (done) => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(
        of([mockRepeatCfg]),
      );
      store.overrideSelector(selectTasksWithDueTimeForDay, [mockTaskWithDueTimeTomorrow]);
      store.overrideSelector(selectTasksDueForDay, [mockTaskWithDueDayTomorrow]);
      store.overrideSelector(selectTodayTaskIds, []);

      service.nrOfPlannerItemsForTomorrow$.subscribe((count) => {
        expect(count).toBe(3); // 1 repeat + 1 due time + 1 due day
        done();
      });
    });
  });

  // #12072: a sync conflict can leave a timed task in the planner list of the day
  // it was planned for before. Runs on the real selectors.
  describe('task still listed on an old planner day', () => {
    const inAWeek = new Date(today);
    inAWeek.setDate(inAWeek.getDate() + 7);

    const listOnDay = (day: string, task: Partial<TaskCopy>): void => {
      store.setState({
        planner: { days: { [day]: [task.id] } },
        tasks: { ids: [task.id], entities: { [task.id as string]: task } },
        projects: { ids: [], entities: {} },
        tag: { ids: [], entities: {} },
      });
    };

    beforeEach(() => {
      dateServiceSpy.getLogicalTodayDate.and.returnValue(today);
      dateServiceSpy.getLogicalTomorrowMs.and.returnValue(tomorrow.getTime());
    });

    it('should not plan a task for today that is timed for a later day', async () => {
      listOnDay(todayStr, {
        ...mockTaskWithDueTimeToday,
        dueWithTime: inAWeek.getTime(),
        remindAt: inAWeek.getTime(),
      });
      const dispatchSpy = spyOn(store, 'dispatch');

      await service.addAllDueToday();

      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('should not pull a task into today with tomorrow that is timed for a later day', async () => {
      listOnDay(tomorrowStr, {
        ...mockTaskWithDueTimeTomorrow,
        dueWithTime: inAWeek.getTime(),
        remindAt: inAWeek.getTime(),
      });
      const dispatchSpy = spyOn(store, 'dispatch');

      await service.addAllDueTomorrow();

      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('should still pull a task planned for tomorrow into today', async () => {
      listOnDay(tomorrowStr, mockTaskWithDueDayTomorrow);
      const dispatchSpy = spyOn(store, 'dispatch');

      await service.addAllDueTomorrow();

      expect(dispatchSpy).toHaveBeenCalledOnceWith(
        TaskSharedActions.planTasksForToday({
          taskIds: [mockTaskWithDueDayTomorrow.id],
          today: todayStr,
          startOfNextDayDiffMs: 0,
        }),
      );
    });
  });

  describe('addAllDueTomorrow()', () => {
    it('should create repeatable tasks for tomorrow but not dispatch if no tasks to move', async () => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(
        of([mockRepeatCfg, mockRepeatCfg2]),
      );

      store.overrideSelector(selectTasksWithDueTimeForDay, []);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTodayTaskIds, []);
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueTomorrow();

      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledTimes(2);
      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledWith(
        mockRepeatCfg,
        jasmine.any(Number),
      );
      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledWith(
        mockRepeatCfg2,
        jasmine.any(Number),
      );
      // No dispatch since no tasks to move
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });

    it('should add due tasks to today', async () => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
      store.overrideSelector(selectTasksWithDueTimeForDay, [mockTaskWithDueTimeTomorrow]);
      store.overrideSelector(selectTasksDueForDay, [mockTaskWithDueDayTomorrow]);
      store.overrideSelector(selectTodayTaskIds, []);
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueTomorrow();

      // The service may order tasks differently based on the sorting algorithm
      expect(dispatchSpy).toHaveBeenCalled();
      const actualCall = dispatchSpy.calls.first().args[0] as unknown as {
        type: string;
        taskIds: string[];
      };
      expect(actualCall.type).toBe('[Task Shared] planTasksForToday');
      expect(actualCall.taskIds.length).toBe(2);
      expect(actualCall.taskIds).toContain('task1');
      expect(actualCall.taskIds).toContain('task2');
      expect(result).toBe('ADDED');
    });

    it('should not dispatch action when no tasks due', async () => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
      store.overrideSelector(selectTasksWithDueTimeForDay, []);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTodayTaskIds, []);
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueTomorrow();

      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });

    it('should filter out tasks already in today list', async () => {
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of([]));
      store.overrideSelector(selectTasksWithDueTimeForDay, [mockTaskWithDueTimeTomorrow]);
      store.overrideSelector(selectTasksDueForDay, [mockTaskWithDueDayTomorrow]);
      store.overrideSelector(selectTodayTaskIds, ['task1']); // task1 already in today
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueTomorrow();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.planTasksForToday({
          taskIds: ['task2'], // Only task2
          today: todayStr,
          startOfNextDayDiffMs: 0,
        }),
      );
      expect(result).toBe('ADDED');
    });

    it('uses the logical tomorrow (offset-aware) when creating repeat tasks', async () => {
      // Simulate a non-zero startOfNextDay offset: logical tomorrow differs
      // from `Date.now() + 24h`. The service must read it from DateService,
      // not recompute it inline.
      const logicalTomorrow = new Date('2026-04-17T23:00:00Z').getTime();
      dateServiceSpy.getLogicalTomorrowMs.and.returnValue(logicalTomorrow);

      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(
        of([mockRepeatCfg]),
      );
      store.overrideSelector(selectTasksWithDueTimeForDay, []);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTodayTaskIds, []);

      await service.addAllDueTomorrow();

      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledWith(
        mockRepeatCfg,
        logicalTomorrow,
      );
    });

    it('should not mutate the repeat cfg array it gets from the store', async () => {
      // memoized selector output - nrOfPlannerItemsForTomorrow$ holds the same array
      const cfgs = [
        { ...mockRepeatCfg, id: 'second', order: 2 },
        { ...mockRepeatCfg, id: 'first', order: 1 },
      ];
      taskRepeatCfgServiceMock.getRepeatableTasksForExactDay$.and.returnValue(of(cfgs));
      store.overrideSelector(selectTasksWithDueTimeForDay, []);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTodayTaskIds, []);

      await service.addAllDueTomorrow();

      expect(cfgs.map((c) => c.id)).toEqual(['second', 'first']);
    });
  });

  describe('addAllDueToday()', () => {
    it('should create repeatable tasks for today but not dispatch if no tasks to move', async () => {
      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(
        of([mockRepeatCfg, mockRepeatCfg2]),
      );
      store.overrideSelector(selectAllTasksWithDueTime, []);
      store.overrideSelector(selectTasksDueForDay, []);
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueToday();

      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledTimes(2);
      // No dispatch since no tasks to move
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });

    it('should add due tasks to today', async () => {
      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(of([]));
      store.overrideSelector(selectAllTasksWithDueTime, [mockTaskWithDueTimeToday]);
      store.overrideSelector(selectTasksDueForDay, [mockTaskWithDueDayToday]);
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueToday();

      // The service may order tasks differently based on the sorting algorithm
      expect(dispatchSpy).toHaveBeenCalled();
      const actualCall = dispatchSpy.calls.first().args[0] as unknown as {
        type: string;
        taskIds: string[];
      };
      expect(actualCall.type).toBe('[Task Shared] planTasksForToday');
      expect(actualCall.taskIds.length).toBe(2);
      expect(actualCall.taskIds).toContain('task3');
      expect(actualCall.taskIds).toContain('task4');
      expect(result).toBe('ADDED');
    });

    it('should include overdue recurring tasks from previous days', async () => {
      const overdueWeeklyTask: TaskRepeatCfg = {
        ...mockRepeatCfg,
        id: 'overdue-weekly',
        title: 'Weekly task from last Thursday',
        repeatCycle: 'WEEKLY',
        repeatEvery: 1,
        startDate: '2024-01-01', // Started months ago
        lastTaskCreationDay: '2024-01-01', // Last created months ago
      };

      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(
        of([overdueWeeklyTask]),
      );
      store.overrideSelector(selectAllTasksWithDueTime, []);
      store.overrideSelector(selectTasksDueForDay, []);
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueToday();

      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledWith(
        overdueWeeklyTask,
        jasmine.any(Number),
      );
      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledTimes(1);
      // No dispatch since only repeatable tasks were created, no existing tasks to move
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });

    it('should handle multiple overdue recurring tasks', async () => {
      const overdueDaily: TaskRepeatCfg = {
        ...mockRepeatCfg,
        id: 'overdue-daily',
        title: 'Daily task from 3 days ago',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        // eslint-disable-next-line no-mixed-operators
        lastTaskCreationDay: getDbDateStr(new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)), // 4 days ago
      };

      const overdueMonthly: TaskRepeatCfg = {
        ...mockRepeatCfg,
        id: 'overdue-monthly',
        title: 'Monthly task from last month',
        repeatCycle: 'MONTHLY',
        repeatEvery: 1,
        lastTaskCreationDay: getDbDateStr(
          // eslint-disable-next-line no-mixed-operators
          new Date(Date.now() - 35 * 24 * 60 * 60 * 1000),
        ), // 35 days ago
      };

      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(
        of([overdueDaily, overdueMonthly]),
      );
      store.overrideSelector(selectAllTasksWithDueTime, []);
      store.overrideSelector(selectTasksDueForDay, []);

      await service.addAllDueToday();

      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledTimes(2);
      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledWith(
        overdueDaily,
        jasmine.any(Number),
      );
      expect(taskRepeatCfgServiceMock.createRepeatableTask).toHaveBeenCalledWith(
        overdueMonthly,
        jasmine.any(Number),
      );
    });

    it('uses the logical today date (offset-aware) when querying unprocessed repeatables', async () => {
      // Simulate a non-zero startOfNextDay offset: logical today differs from
      // Date.now()-derived today. The service must read it from DateService.
      const logicalToday = new Date('2026-04-16T23:00:00Z');
      dateServiceSpy.getLogicalTodayDate.and.returnValue(logicalToday);

      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(of([]));
      store.overrideSelector(selectAllTasksWithDueTime, []);
      store.overrideSelector(selectTasksDueForDay, []);

      await service.addAllDueToday();

      expect(
        taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$,
      ).toHaveBeenCalledWith(logicalToday.getTime());
    });

    it('should not mutate the repeat cfg array it gets from the store', async () => {
      const cfgs = [
        { ...mockRepeatCfg, id: 'second', order: 2 },
        { ...mockRepeatCfg, id: 'first', order: 1 },
      ];
      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(
        of(cfgs),
      );
      store.overrideSelector(selectAllTasksWithDueTime, []);
      store.overrideSelector(selectTasksDueForDay, []);

      await service.addAllDueToday();

      expect(cfgs.map((c) => c.id)).toEqual(['second', 'first']);
    });

    it('should not re-plan a timed task due today while the store day lags behind', async () => {
      // The store is still on yesterday (sync window), but the task is due on
      // the day captured from the clock, so it is in Today.
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      store.overrideSelector(selectTodayStr, getDbDateStr(yesterday));
      taskRepeatCfgServiceMock.getAllUnprocessedRepeatableTasks$.and.returnValue(of([]));
      store.overrideSelector(selectAllTasksWithDueTime, [mockTaskWithDueTimeToday]);
      store.overrideSelector(selectTasksDueForDay, []);
      store.overrideSelector(selectTaskSchedulingSnapshotRecord, {
        [mockTaskWithDueTimeToday.id]: {
          id: mockTaskWithDueTimeToday.id,
          isDone: false,
          dueDay: null,
          dueWithTime: mockTaskWithDueTimeToday.dueWithTime,
          deadlineDay: null,
          deadlineWithTime: null,
          parentId: null,
          subTaskIds: [],
          tagIds: [],
        },
      });
      const dispatchSpy = spyOn(store, 'dispatch');

      const result = await service.addAllDueToday();

      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });
  });

  describe('_sortAll()', () => {
    it('should sort tasks by due time', () => {
      const task1: TaskCopy = {
        ...mockTaskWithDueTimeTomorrow,
        // eslint-disable-next-line no-mixed-operators
        dueWithTime: Date.now() + 1000 * 60 * 60 * 14, // 2 PM
      };
      const task2: TaskCopy = {
        ...mockTaskWithDueTimeTomorrow,
        id: 'task2',
        // eslint-disable-next-line no-mixed-operators
        dueWithTime: Date.now() + 1000 * 60 * 60 * 10, // 10 AM
      };
      const task3: TaskCopy = {
        ...mockTaskWithDueTimeTomorrow,
        id: 'task3',
        // eslint-disable-next-line no-mixed-operators
        dueWithTime: Date.now() + 1000 * 60 * 60 * 18, // 6 PM
      };

      // Access private method for testing
      const sorted = (service as unknown as PrivateService)._sortAll([
        task1,
        task2,
        task3,
      ]);

      expect(sorted[0].id).toBe('task2');
      expect(sorted[1].id).toBe('task1');
      expect(sorted[2].id).toBe('task3');
    });

    it('should sort tasks with due day before tasks without', () => {
      const taskWithDay: TaskCopy = {
        ...mockTaskWithDueDayTomorrow,
        dueDay: '2024-01-01',
      };
      const taskWithTime: TaskCopy = {
        ...mockTaskWithDueTimeTomorrow,
        // eslint-disable-next-line no-mixed-operators
        dueWithTime: new Date(2024, 0, 1).getTime() + 1000 * 60 * 60 * 14,
      };
      const taskWithoutDue: TaskCopy = {
        ...mockTaskWithDueDayTomorrow,
        id: 'task3',
        dueDay: undefined,
      };

      const sorted = (service as unknown as PrivateService)._sortAll([
        taskWithoutDue,
        taskWithTime,
        taskWithDay,
      ]);

      expect(sorted[0].id).toBe(taskWithDay.id);
      expect(sorted[1].id).toBe(taskWithTime.id);
      expect(sorted[2].id).toBe(taskWithoutDue.id);
    });

    it('should place tasks with dueDay without time before tasks with dueWithTime on same day', () => {
      const sameDay = new Date(2024, 0, 1);
      const taskWithDay: TaskCopy = {
        ...mockTaskWithDueDayTomorrow,
        dueDay: '2024-01-01',
        dueWithTime: undefined,
      };
      const taskWithTime: TaskCopy = {
        ...mockTaskWithDueTimeTomorrow,
        // eslint-disable-next-line no-mixed-operators
        dueWithTime: sameDay.getTime() + 1000 * 60 * 60 * 14,
        dueDay: undefined,
      };

      const sorted = (service as unknown as PrivateService)._sortAll([
        taskWithTime,
        taskWithDay,
      ]);

      expect(sorted[0].id).toBe(taskWithDay.id);
      expect(sorted[1].id).toBe(taskWithTime.id);
    });

    it('should handle edge cases with undefined values', () => {
      const task1: TaskCopy = {
        ...mockTaskWithDueDayTomorrow,
        dueDay: undefined,
        dueWithTime: undefined,
      };
      const task2: TaskCopy = {
        ...mockTaskWithDueDayTomorrow,
        id: 'task2',
        dueDay: '2024-01-01',
      };

      const sorted = (service as unknown as PrivateService)._sortAll([task1, task2]);

      expect(sorted[0].id).toBe('task2');
      expect(sorted[1].id).toBe(task1.id);
    });
  });

  describe('_movePlannedTasksToToday()', () => {
    it('should dispatch action when tasks are provided', () => {
      const dispatchSpy = spyOn(store, 'dispatch');
      const tasks = [mockTaskWithDueTimeTomorrow, mockTaskWithDueDayTomorrow];

      (service as unknown as PrivateService)._movePlannedTasksToToday(tasks, todayStr, 0);

      // The service may order tasks differently based on the sorting algorithm
      expect(dispatchSpy).toHaveBeenCalled();
      const actualCall = dispatchSpy.calls.first().args[0] as unknown as {
        type: string;
        taskIds: string[];
      };
      expect(actualCall.type).toBe('[Task Shared] planTasksForToday');
      expect(actualCall.taskIds.length).toBe(2);
      expect(actualCall.taskIds).toContain('task1');
      expect(actualCall.taskIds).toContain('task2');
    });

    it('should not dispatch when empty array', () => {
      const dispatchSpy = spyOn(store, 'dispatch');

      (service as unknown as PrivateService)._movePlannedTasksToToday([], todayStr, 0);

      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });
});
