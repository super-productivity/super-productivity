import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';
import { TaskSchedulingService } from './task-scheduling.service';
import { TaskService } from './task.service';
import { DEFAULT_TASK, Task, TaskReminderOptionId } from './task.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { PlannerActions } from '../planner/store/planner.actions';
import { DateService } from '../../core/date/date.service';
import { GlobalConfigService } from '../config/global-config.service';

describe('TaskSchedulingService', () => {
  let service: TaskSchedulingService;
  let store: MockStore;

  const DUE = new Date(2026, 10, 25, 14, 0).getTime();
  const M15_MS = 15 * 60 * 1000;
  const task = { ...DEFAULT_TASK, id: 'task-1', title: 'Task 1' } as Task;

  beforeEach(() => {
    // a time that already passed gets no reminder, so pin "now" before DUE
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(2026, 10, 24, 10, 0));
    TestBed.configureTestingModule({
      providers: [
        TaskSchedulingService,
        provideMockStore(),
        {
          provide: TaskService,
          useValue: { add: () => task.id, getByIdOnce$: () => of(task) },
        },
        { provide: GlobalConfigService, useValue: { cfg: () => undefined } },
      ],
    });
    service = TestBed.inject(TaskSchedulingService);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  afterEach(() => jasmine.clock().uninstall());

  describe('scheduleTask', () => {
    it('should dispatch scheduleTaskWithTime with the full payload', () => {
      service.scheduleTask(task, DUE, TaskReminderOptionId.m15);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.scheduleTaskWithTime({
          task,
          dueWithTime: DUE,
          remindAt: DUE - M15_MS,
          isMoveToBacklog: false,
        }),
      );
      expect((store.dispatch as jasmine.Spy).calls.mostRecent().args[0]).not.toEqual(
        jasmine.objectContaining({ isIndirectDateChange: jasmine.anything() }),
      );
    });

    it('marks a date the user did not pick', () => {
      service.scheduleTask(task, DUE, TaskReminderOptionId.m15, false, true);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ dueWithTime: DUE, isIndirectDateChange: true }),
      );
    });
  });

  describe('planForDay', () => {
    const DAY = new Date(2026, 10, 25, 9);
    const dispatchedAction = (): unknown =>
      (store.dispatch as jasmine.Spy).calls.mostRecent().args[0];

    it('plans a task without a time for the day', () => {
      expect(service.planForDay(task, DAY)).toBeTrue();
      expect(dispatchedAction()).toEqual(
        PlannerActions.planTaskForDay({ task, day: '2026-11-25', isShowSnack: true }),
      );
    });

    it('adds a task to Today', () => {
      expect(service.planForDay(task, new Date())).toBeTrue();
      expect(dispatchedAction()).toEqual(
        jasmine.objectContaining({
          type: TaskSharedActions.planTasksForToday.type,
          taskIds: [task.id],
          today: '2026-11-24',
        }),
      );
    });

    it('keeps the time of a timed task', () => {
      const timed = { ...task, dueWithTime: new Date(2026, 10, 20, 14, 0).getTime() };
      expect(service.planForDay(timed, DAY)).toBeTrue();
      expect(dispatchedAction()).toEqual(jasmine.objectContaining({ dueWithTime: DUE }));
    });

    it('changes nothing for the day it is planned for', () => {
      expect(service.planForDay({ ...task, dueDay: '2026-11-25' }, DAY)).toBeFalse();
      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('scheduleForDayAndTime', () => {
    const remindAtFor = (additional: Partial<Task>): number | undefined => {
      const day = new Date(2026, 10, 25);
      service.scheduleForDayAndTime({ ...task, ...additional }, day, '14:00');
      const action = (store.dispatch as jasmine.Spy).calls.mostRecent().args[0];
      expect(action.dueWithTime).toBe(DUE);
      return action.remindAt;
    };

    it('keeps the lead of a reminder, and having none', () => {
      const old = new Date(2026, 10, 24, 12, 0).getTime();
      expect(remindAtFor({ dueWithTime: old, remindAt: old - M15_MS })).toBe(
        DUE - M15_MS,
      );
      expect(remindAtFor({ dueWithTime: old })).toBeUndefined();
    });

    it('puts a time before the day start in the night after the day', () => {
      const diff = 4 * 60 * 60 * 1000;
      spyOn(TestBed.inject(DateService), 'getStartOfNextDayDiffMs').and.returnValue(diff);
      expect(service.getDueForDayAndTime(new Date(2026, 10, 25), '01:30')).toBe(
        new Date(2026, 10, 26, 1, 30).getTime(),
      );
    });

    it('uses the default reminder for a task that had no time', () => {
      expect(remindAtFor({})).toBe(DUE);
    });
  });

  describe('addAndSchedule', () => {
    const addAndSchedule = async (additional: Partial<Task>): Promise<unknown> => {
      await service.addAndSchedule('Task 1', additional, DUE, TaskReminderOptionId.m15);
      return (store.dispatch as jasmine.Spy).calls.mostRecent().args[0];
    };

    it('should mark the time of an imported issue as not picked by the user', async () => {
      expect(await addAndSchedule({ issueId: 'item-1' })).toEqual(
        jasmine.objectContaining({ dueWithTime: DUE, isIndirectDateChange: true }),
      );
    });

    it('should not mark the time of a new task', async () => {
      expect(await addAndSchedule({})).not.toEqual(
        jasmine.objectContaining({ isIndirectDateChange: jasmine.anything() }),
      );
    });

    // e.g. the Today shortcut on an overdue task that was due at 09:00
    it('should not set a reminder for a time earlier today (#12434)', () => {
      const earlierToday = new Date(2026, 10, 24, 9, 0).getTime();
      service.scheduleTask(task, earlierToday, TaskReminderOptionId.AtStart);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.scheduleTaskWithTime({
          task,
          dueWithTime: earlierToday,
          remindAt: undefined,
          isMoveToBacklog: false,
        }),
      );
    });

    it('should not set a reminder when the time has already passed (#12434)', () => {
      const pastDue = new Date(2026, 10, 20, 14, 0).getTime();
      service.scheduleTask(task, pastDue, TaskReminderOptionId.AtStart);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.scheduleTaskWithTime({
          task,
          dueWithTime: pastDue,
          remindAt: undefined,
          isMoveToBacklog: false,
        }),
      );
    });
  });

  describe('reScheduleTask', () => {
    it('should dispatch reScheduleTaskWithTime with the full payload', () => {
      service.reScheduleTask({
        task,
        due: DUE,
        remindCfg: TaskReminderOptionId.AtStart,
        isMoveToBacklog: true,
      });

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.reScheduleTaskWithTime({
          task,
          dueWithTime: DUE,
          remindAt: DUE,
          isMoveToBacklog: true,
        }),
      );
    });
  });
});
