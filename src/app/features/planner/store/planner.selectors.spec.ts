import {
  ScheduleCalendarMapEntry,
  ScheduleFromCalendarEvent,
} from '../../schedule/schedule.model';
import { ScheduleItemType } from '../planner.model';
import * as fromSelectors from './planner.selectors';
import { plannerFeatureKey, PlannerState } from './planner.reducer';
import { Task, TaskState, TaskWithDueTime } from '../../tasks/task.model';
import { TASK_FEATURE_NAME } from '../../tasks/store/task.reducer';
import { PROJECT_FEATURE_NAME } from '../../project/store/project.reducer';
import { appStateFeatureKey } from '../../../root-store/app-state/app-state.reducer';
import { getDbDateStr } from '../../../util/get-db-date-str';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../task-repeat-cfg/task-repeat-cfg.model';

const DAY_DURATION_MS = 24 * 60 * 60 * 1000;

// Helper to create a timestamp for a specific day at noon local time
const getLocalNoon = (year: number, month: number, day: number): number => {
  return new Date(year, month - 1, day, 12, 0, 0, 0).getTime();
};

// Helper to create a timestamp for a specific day at a given hour local time
const getLocalTime = (year: number, month: number, day: number, hour: number): number => {
  return new Date(year, month - 1, day, hour, 0, 0, 0).getTime();
};

// Helper to test getIcalEventsForDay logic
// Since it's a private function, we test it through selectPlannerDays behavior
// For now, we test the separation logic directly

describe('Planner Selectors - All Day Events', () => {
  // Replicate the getIcalEventsForDay logic for testing
  const getIcalEventsForDay = (
    calendarEvents: ScheduleCalendarMapEntry[],
    currentDayDate: Date,
  ): { timedEvents: any[]; allDayEvents: ScheduleFromCalendarEvent[] } => {
    const timedEvents: any[] = [];
    const allDayEvents: ScheduleFromCalendarEvent[] = [];

    const isSameDay = (timestamp: number, date: Date): boolean => {
      const eventDate = new Date(timestamp);
      return (
        eventDate.getFullYear() === date.getFullYear() &&
        eventDate.getMonth() === date.getMonth() &&
        eventDate.getDate() === date.getDate()
      );
    };

    calendarEvents.forEach((icalMapEntry) => {
      icalMapEntry.items.forEach((calEv) => {
        const start = calEv.start;
        if (isSameDay(start, currentDayDate)) {
          if (calEv.isAllDay || calEv.duration >= DAY_DURATION_MS) {
            // All-day events go to a separate list with full event data
            allDayEvents.push({ ...calEv, isAllDay: true });
          } else {
            const end = calEv.start + calEv.duration;
            timedEvents.push({
              id: calEv.id,
              type: ScheduleItemType.CalEvent,
              start,
              end,
              calendarEvent: {
                ...calEv,
              },
            });
          }
        }
      });
    });
    return { timedEvents, allDayEvents };
  };

  describe('getIcalEventsForDay', () => {
    // Use local time to avoid timezone issues
    const testDate = new Date(2025, 0, 15, 12, 0, 0, 0); // Jan 15, 2025 at noon local

    it('should separate all-day events from timed events', () => {
      const calendarEvents: ScheduleCalendarMapEntry[] = [
        {
          items: [
            {
              id: 'all-day-1',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'All Day Event',
              description: 'Full day meeting',
              start: getLocalNoon(2025, 1, 15),
              duration: 0,
              isAllDay: true,
            },
            {
              id: 'timed-1',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Timed Event',
              start: getLocalTime(2025, 1, 15, 14),
              duration: 3600000,
            },
          ],
        },
      ];

      const result = getIcalEventsForDay(calendarEvents, testDate);

      expect(result.allDayEvents.length).toBe(1);
      expect(result.allDayEvents[0].id).toBe('all-day-1');
      expect(result.allDayEvents[0].title).toBe('All Day Event');
      expect(result.allDayEvents[0].description).toBe('Full day meeting');
      expect(result.allDayEvents[0].isAllDay).toBe(true);
      expect(result.allDayEvents[0].calProviderId).toBe('provider-1');

      expect(result.timedEvents.length).toBe(1);
      expect(result.timedEvents[0].id).toBe('timed-1');
      expect(result.timedEvents[0].type).toBe(ScheduleItemType.CalEvent);
    });

    it('should handle multiple all-day events', () => {
      const calendarEvents: ScheduleCalendarMapEntry[] = [
        {
          items: [
            {
              id: 'all-day-1',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Holiday',
              start: getLocalNoon(2025, 1, 15),
              duration: 86400000,
              isAllDay: true,
            },
            {
              id: 'all-day-2',
              calProviderId: 'provider-2',
              issueProviderKey: 'ICAL',
              title: 'Conference',
              start: getLocalTime(2025, 1, 15, 9),
              duration: 0,
              isAllDay: true,
            },
          ],
        },
      ];

      const result = getIcalEventsForDay(calendarEvents, testDate);

      expect(result.allDayEvents.length).toBe(2);
      expect(result.timedEvents.length).toBe(0);
    });

    it('should handle only timed events', () => {
      const calendarEvents: ScheduleCalendarMapEntry[] = [
        {
          items: [
            {
              id: 'timed-1',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Meeting 1',
              start: getLocalTime(2025, 1, 15, 9),
              duration: 3600000,
            },
            {
              id: 'timed-2',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Meeting 2',
              start: getLocalTime(2025, 1, 15, 14),
              duration: 1800000,
            },
          ],
        },
      ];

      const result = getIcalEventsForDay(calendarEvents, testDate);

      expect(result.allDayEvents.length).toBe(0);
      expect(result.timedEvents.length).toBe(2);
    });

    it('should filter events by day', () => {
      const calendarEvents: ScheduleCalendarMapEntry[] = [
        {
          items: [
            {
              id: 'today',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Today Event',
              start: getLocalTime(2025, 1, 15, 10),
              duration: 3600000,
            },
            {
              id: 'tomorrow',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Tomorrow Event',
              start: getLocalTime(2025, 1, 16, 10),
              duration: 3600000,
            },
            {
              id: 'all-day-today',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'All Day Today',
              start: getLocalNoon(2025, 1, 15),
              duration: 0,
              isAllDay: true,
            },
            {
              id: 'all-day-tomorrow',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'All Day Tomorrow',
              start: getLocalNoon(2025, 1, 16),
              duration: 0,
              isAllDay: true,
            },
          ],
        },
      ];

      const result = getIcalEventsForDay(calendarEvents, testDate);

      expect(result.allDayEvents.length).toBe(1);
      expect(result.allDayEvents[0].id).toBe('all-day-today');

      expect(result.timedEvents.length).toBe(1);
      expect(result.timedEvents[0].id).toBe('today');
    });

    it('should handle empty calendarEvents', () => {
      const result = getIcalEventsForDay([], testDate);

      expect(result.allDayEvents.length).toBe(0);
      expect(result.timedEvents.length).toBe(0);
    });

    it('should handle events from multiple providers', () => {
      const calendarEvents: ScheduleCalendarMapEntry[] = [
        {
          items: [
            {
              id: 'provider1-allday',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Provider 1 All Day',
              start: getLocalNoon(2025, 1, 15),
              duration: 0,
              isAllDay: true,
            },
          ],
        },
        {
          items: [
            {
              id: 'provider2-timed',
              calProviderId: 'provider-2',
              issueProviderKey: 'ICAL',
              title: 'Provider 2 Timed',
              start: getLocalTime(2025, 1, 15, 11),
              duration: 3600000,
            },
            {
              id: 'provider2-allday',
              calProviderId: 'provider-2',
              issueProviderKey: 'ICAL',
              title: 'Provider 2 All Day',
              start: getLocalTime(2025, 1, 15, 8),
              duration: 0,
              isAllDay: true,
            },
          ],
        },
      ];

      const result = getIcalEventsForDay(calendarEvents, testDate);

      expect(result.allDayEvents.length).toBe(2);
      expect(result.timedEvents.length).toBe(1);
    });

    it('should preserve all event properties for all-day events', () => {
      const eventStart = getLocalNoon(2025, 1, 15);
      const calendarEvents: ScheduleCalendarMapEntry[] = [
        {
          items: [
            {
              id: 'all-day-full',
              calProviderId: 'provider-1',
              issueProviderKey: 'ICAL',
              title: 'Full Properties Event',
              description: 'Has description',
              start: eventStart,
              duration: 86400000,
              isAllDay: true,
              icon: 'custom-icon',
            },
          ],
        },
      ];

      const result = getIcalEventsForDay(calendarEvents, testDate);

      expect(result.allDayEvents.length).toBe(1);
      const allDayEvent = result.allDayEvents[0];
      expect(allDayEvent.id).toBe('all-day-full');
      expect(allDayEvent.calProviderId).toBe('provider-1');
      expect(allDayEvent.title).toBe('Full Properties Event');
      expect(allDayEvent.description).toBe('Has description');
      expect(allDayEvent.start).toBe(eventStart);
      expect(allDayEvent.duration).toBe(86400000);
      expect(allDayEvent.isAllDay).toBe(true);
      expect(allDayEvent.icon).toBe('custom-icon');
    });
  });
});

describe('Planner Selectors - selectPlannerDays', () => {
  const today = getDbDateStr();

  // Helper to create a local timestamp for today at a specific hour
  const todayAtHour = (hour: number): number => {
    const [y, m, d] = today.split('-').map(Number);
    return new Date(y, m - 1, d, hour, 0, 0, 0).getTime();
  };

  const createMockTask = (overrides: Partial<Task> & { id: string }): Task => {
    const { id, ...rest } = overrides;
    return {
      id,
      title: `Task ${id}`,
      created: Date.now(),
      isDone: false,
      subTaskIds: [],
      tagIds: [],
      projectId: 'project1',
      timeSpentOnDay: {},
      timeEstimate: 0,
      timeSpent: 0,
      attachments: [],
      ...rest,
    };
  };

  const createTasksMapFromTasksArray = (tasks: Task[]): Map<string, Task> =>
    new Map(tasks.map((t) => [t.id, t]));

  const emptyPlannerState: PlannerState = {
    days: {},
    addPlannedTasksDialogLastShown: undefined,
  };

  const defaultScheduleConfig = {
    isWorkStartEndEnabled: false,
    workStart: '09:00',
    workEnd: '17:00',
    isLunchBreakEnabled: false,
    lunchBreakStart: '12:00',
    lunchBreakEnd: '13:00',
  };

  // The factory returns a selector; test its projector directly
  const createPlannerDaysSelector = (
    dayDates: string[] = [today],
    todayStr: string = today,
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  ) => fromSelectors.selectPlannerDays(dayDates, [], [], [], [], todayStr);

  it('should return a PlannerDay for each day date', () => {
    const tasks = createTasksMapFromTasksArray([]);
    const selector = createPlannerDaysSelector([today]);
    const result = selector.projector(tasks, emptyPlannerState, defaultScheduleConfig, 0);

    expect(result.length).toBe(1);
    expect(result[0].dayDate).toBe(today);
    expect(result[0].isToday).toBe(true);
  });

  it('should include tasks from planner state for a non-today day', () => {
    const tomorrow = getDbDateStr(new Date(Date.now() + 86400000));
    const task = createMockTask({ id: 't1', title: 'Plan task' });
    const plannerState: PlannerState = {
      ...emptyPlannerState,
      days: { [tomorrow]: ['t1'] },
    };

    const selector = fromSelectors.selectPlannerDays([tomorrow], [], [], [], [], today);
    const tasks = createTasksMapFromTasksArray([task]);
    const result = selector.projector(tasks, plannerState, defaultScheduleConfig, 0);

    expect(result[0].tasks.length).toBe(1);
    expect(result[0].tasks[0].id).toBe('t1');
  });

  it('should include unplanned today tasks passed to factory', () => {
    const task = createMockTask({ id: 't1', title: 'Today task' });

    // Pass t1 as a todayListTaskId (unplanned since allPlannedTasks is empty)
    const selector = fromSelectors.selectPlannerDays([today], [], ['t1'], [], [], today);
    const tasks = createTasksMapFromTasksArray([task]);
    const result = selector.projector(tasks, emptyPlannerState, defaultScheduleConfig, 0);

    expect(result[0].tasks.length).toBe(1);
    expect(result[0].tasks[0].id).toBe('t1');
  });

  it('should list a timed task carried over from an earlier day with the tasks of today', () => {
    const timed = (id: string, dueWithTime: number): TaskWithDueTime =>
      createMockTask({ id, title: id, dueWithTime }) as TaskWithDueTime;
    const planned = [
      timed('yesterday', todayAtHour(10) - DAY_DURATION_MS),
      timed('today', todayAtHour(10)),
    ];

    const result = fromSelectors
      .selectPlannerDays([today], [], ['yesterday', 'today'], [], planned, today)
      .projector(
        createTasksMapFromTasksArray(planned),
        emptyPlannerState,
        defaultScheduleConfig,
        0,
      );

    expect(result[0].tasks.map((t) => t.id)).toEqual(['yesterday']);
    expect(result[0].scheduledIItems.map((item) => item.id)).toEqual(['today']);
  });

  it('should compute availableHours when schedule config is enabled', () => {
    const scheduleConfig = {
      isWorkStartEndEnabled: true,
      workStart: '09:00',
      workEnd: '17:00',
      isLunchBreakEnabled: false,
      lunchBreakStart: '12:00',
      lunchBreakEnd: '13:00',
    };
    const selector = createPlannerDaysSelector([today]);
    const tasks = createTasksMapFromTasksArray([]);
    const result = selector.projector(tasks, emptyPlannerState, scheduleConfig, 0);

    // 8 hours = 28800000 ms
    expect(result[0].availableHours).toBe(28800000);
    expect(result[0].progressPercentage).toBe(0);
  });

  it('should not set availableHours when schedule is disabled', () => {
    const selector = createPlannerDaysSelector([today]);
    const tasks = createTasksMapFromTasksArray([]);
    const result = selector.projector(tasks, emptyPlannerState, defaultScheduleConfig, 0);

    expect(result[0].availableHours).toBeUndefined();
    expect(result[0].progressPercentage).toBeUndefined();
  });

  it('should not expand the loaded range for a far-future planner day', () => {
    const farFutureDay = '2099-12-31';
    const task = createMockTask({ id: 'far-future-task' });
    const plannerState: PlannerState = {
      ...emptyPlannerState,
      days: { [farFutureDay]: ['far-future-task'] },
    };

    const selector = createPlannerDaysSelector(
      ['2026-07-25', '2026-07-26'],
      '2026-07-25',
    );
    const tasks = createTasksMapFromTasksArray([task]);
    const result = selector.projector(tasks, plannerState, defaultScheduleConfig, 0);

    expect(result.map((day) => day.dayDate)).toEqual(['2026-07-25', '2026-07-26']);
  });

  it('should filter out deleted tasks from planner days', () => {
    const plannerState: PlannerState = {
      ...emptyPlannerState,
      days: { [today]: ['deleted-task'] },
    };

    const selector = createPlannerDaysSelector([today]);
    const tasks = createTasksMapFromTasksArray([]);
    const result = selector.projector(tasks, plannerState, defaultScheduleConfig, 0);

    expect(result[0].tasks.length).toBe(0);
  });

  it('should include calendar event durations in timeEstimate for timed events', () => {
    const scheduleConfig = {
      isWorkStartEndEnabled: true,
      workStart: '09:00',
      workEnd: '17:00',
      isLunchBreakEnabled: false,
      lunchBreakStart: '12:00',
      lunchBreakEnd: '13:00',
    };

    // Create a timed calendar event (2 hours = 7200000 ms)
    const calendarEvents: ScheduleCalendarMapEntry[] = [
      {
        items: [
          {
            id: 'timed-cal-event',
            calProviderId: 'provider-1',
            issueProviderKey: 'ICAL',
            title: 'Timed Meeting',
            start: todayAtHour(10),
            duration: 7200000, // 2 hours
          },
        ],
      },
    ];

    const selector = fromSelectors.selectPlannerDays(
      [today],
      [],
      [],
      calendarEvents,
      [],
      today,
    );
    const tasks = createTasksMapFromTasksArray([]);
    const result = selector.projector(tasks, emptyPlannerState, scheduleConfig, 0);

    // timeEstimate should include the timed event duration (7200000 ms = 2 hours)
    expect(result[0].timeEstimate).toBe(7200000);
    // availableHours = 8 hours = 28800000 ms
    expect(result[0].availableHours).toBe(28800000);
    // progressPercentage = (7200000 / 28800000) * 100 = 25%
    expect(result[0].progressPercentage).toBe(25);
  });

  it('should NOT include all-day event durations in timeEstimate', () => {
    const scheduleConfig = {
      isWorkStartEndEnabled: true,
      workStart: '09:00',
      workEnd: '17:00',
      isLunchBreakEnabled: false,
      lunchBreakStart: '12:00',
      lunchBreakEnd: '13:00',
    };

    // Create an all-day event (24 hours = 86400000 ms)
    const calendarEvents: ScheduleCalendarMapEntry[] = [
      {
        items: [
          {
            id: 'all-day-event',
            calProviderId: 'provider-1',
            issueProviderKey: 'ICAL',
            title: 'All Day Conference',
            start: todayAtHour(12),
            duration: 86400000, // 24 hours
            isAllDay: true,
          },
        ],
      },
    ];

    const selector = fromSelectors.selectPlannerDays(
      [today],
      [],
      [],
      calendarEvents,
      [],
      today,
    );
    const tasks = createTasksMapFromTasksArray([]);
    const result = selector.projector(tasks, emptyPlannerState, scheduleConfig, 0);

    // timeEstimate should NOT include all-day events (they use raw 24h duration)
    // so it should be 0 when there are no timed events
    expect(result[0].timeEstimate).toBe(0);
  });

  it('should NOT include 24h calendar events without isAllDay in timeEstimate', () => {
    const scheduleConfig = {
      isWorkStartEndEnabled: true,
      workStart: '09:00',
      workEnd: '17:00',
      isLunchBreakEnabled: false,
      lunchBreakStart: '12:00',
      lunchBreakEnd: '13:00',
    };

    const calendarEvents: ScheduleCalendarMapEntry[] = [
      {
        items: [
          {
            id: 'duration-all-day-event',
            calProviderId: 'provider-1',
            issueProviderKey: 'ICAL',
            title: 'Provider All Day Event',
            start: todayAtHour(0),
            duration: DAY_DURATION_MS,
          },
        ],
      },
    ];

    const selector = fromSelectors.selectPlannerDays(
      [today],
      [],
      [],
      calendarEvents,
      [],
      today,
    );
    const tasks = createTasksMapFromTasksArray([]);
    const result = selector.projector(tasks, emptyPlannerState, scheduleConfig, 0);

    expect(result[0].timeEstimate).toBe(0);
    expect(result[0].progressPercentage).toBe(0);
    expect(result[0].scheduledIItems.length).toBe(0);
    expect(result[0].allDayEvents.map((ev) => ev.id)).toEqual(['duration-all-day-event']);
    expect(result[0].allDayEvents[0].isAllDay).toBe(true);
  });

  it('should combine task time estimates with calendar event durations', () => {
    const scheduleConfig = {
      isWorkStartEndEnabled: true,
      workStart: '09:00',
      workEnd: '17:00',
      isLunchBreakEnabled: false,
      lunchBreakStart: '12:00',
      lunchBreakEnd: '13:00',
    };

    const task = createMockTask({
      id: 't1',
      title: 'Task with estimate',
      timeEstimate: 3600000,
    }); // 1 hour
    const plannerState: PlannerState = {
      ...emptyPlannerState,
      days: { [today]: ['t1'] },
    };

    // Create a timed calendar event (2 hours = 7200000 ms)
    const calendarEvents: ScheduleCalendarMapEntry[] = [
      {
        items: [
          {
            id: 'timed-cal-event',
            calProviderId: 'provider-1',
            issueProviderKey: 'ICAL',
            title: 'Timed Meeting',
            start: todayAtHour(10),
            duration: 7200000, // 2 hours
          },
        ],
      },
    ];

    const selector = fromSelectors.selectPlannerDays(
      [today],
      [],
      ['t1'],
      calendarEvents,
      [],
      today,
    );
    const tasks = createTasksMapFromTasksArray([task]);
    const result = selector.projector(tasks, plannerState, scheduleConfig, 0);

    // timeEstimate = task (3600000) + timed event (7200000) = 10800000 ms = 3 hours
    expect(result[0].timeEstimate).toBe(10800000);
  });

  it('should not count tracked time without an estimate as planned workload', () => {
    const thirtyMinutes = 30 * 60 * 1000;
    const task = createMockTask({
      id: 'tracked-without-estimate',
      timeSpent: thirtyMinutes,
      timeSpentOnDay: { [today]: thirtyMinutes },
      timeEstimate: 0,
    });
    const selector = fromSelectors.selectPlannerDays(
      [today],
      [],
      [task.id],
      [],
      [],
      today,
    );

    const result = selector.projector(
      createTasksMapFromTasksArray([task]),
      emptyPlannerState,
      defaultScheduleConfig,
      0,
    );

    expect(result[0].timeEstimate).toBe(0);
  });

  describe('calendar events spanning or near day boundaries', () => {
    const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
    const dayDates = ['2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02'];

    const getDaysWithEvent = (
      calEv: ScheduleFromCalendarEvent,
      startOfNextDayDiffMs: number,
    ): string[] => {
      const selector = fromSelectors.selectPlannerDays(
        dayDates,
        [],
        [],
        [{ items: [calEv] }],
        [],
        today,
      );
      const result = selector.projector(
        createTasksMapFromTasksArray([]),
        emptyPlannerState,
        defaultScheduleConfig,
        startOfNextDayDiffMs,
      );
      return result
        .filter(
          (day) =>
            day.allDayEvents.some((ev) => ev.id === calEv.id) ||
            day.scheduledIItems.some((item) => item.id === calEv.id),
        )
        .map((day) => day.dayDate);
    };

    it('should keep an all-day event on its date when a start-of-next-day offset is set', () => {
      const days = getDaysWithEvent(
        {
          id: 'birthday',
          calProviderId: 'provider-1',
          issueProviderKey: 'ICAL',
          title: 'Birthday',
          start: getLocalTime(2026, 9, 30, 0),
          duration: DAY_DURATION_MS,
          isAllDay: true,
        },
        FOUR_HOURS_MS,
      );

      expect(days).toEqual(['2026-09-30']);
    });

    it('should list a multi-day all-day event on every day it covers', () => {
      const days = getDaysWithEvent(
        {
          id: 'two-day-workshop',
          calProviderId: 'provider-1',
          issueProviderKey: 'ICAL',
          title: 'Workshop',
          start: getLocalTime(2026, 9, 30, 0),
          duration: getLocalTime(2026, 10, 2, 0) - getLocalTime(2026, 9, 30, 0),
          isAllDay: true,
        },
        0,
      );

      expect(days).toEqual(['2026-09-30', '2026-10-01']);
    });

    it('should list a timed event longer than a day on every day it covers', () => {
      const days = getDaysWithEvent(
        {
          id: 'timed-two-day-workshop',
          calProviderId: 'provider-1',
          issueProviderKey: 'ICAL',
          title: 'Workshop',
          start: getLocalTime(2026, 9, 30, 10),
          duration: getLocalTime(2026, 10, 1, 17) - getLocalTime(2026, 9, 30, 10),
        },
        0,
      );

      expect(days).toEqual(['2026-09-30', '2026-10-01']);
    });

    it('should still apply the start-of-next-day offset to a timed event', () => {
      const days = getDaysWithEvent(
        {
          id: 'late-night-call',
          calProviderId: 'provider-1',
          issueProviderKey: 'ICAL',
          title: 'Late night call',
          start: getLocalTime(2026, 10, 1, 2),
          duration: 30 * 60 * 1000,
        },
        FOUR_HOURS_MS,
      );

      expect(days).toEqual(['2026-09-30']);
    });
  });

  it('should place a repeat time before the day boundary on the late night of its day (#3378)', () => {
    const repeatCfg: TaskRepeatCfg = {
      ...DEFAULT_TASK_REPEAT_CFG,
      id: 'late-night-repeat',
      repeatCycle: 'DAILY',
      repeatEvery: 1,
      startDate: '2026-01-01',
      startTime: '02:00',
    };
    const selector = fromSelectors.selectPlannerDays(
      ['2099-06-10'],
      [repeatCfg],
      [],
      [],
      [],
      today,
    );
    const fiveHoursMs = 5 * 60 * 60 * 1000;
    const result = selector.projector(
      createTasksMapFromTasksArray([]),
      emptyPlannerState,
      defaultScheduleConfig,
      fiveHoursMs,
    );

    expect(result[0].scheduledIItems.map((item) => item.start)).toEqual([
      new Date(2099, 5, 11, 2).getTime(),
    ]);
  });
});

describe('Planner Selectors - selectAllTasksDueToday', () => {
  const today = getDbDateStr();
  const yesterday = getDbDateStr(new Date(Date.now() - 86400000));
  const tomorrow = getDbDateStr(new Date(Date.now() + 86400000));

  // Helper to create a timestamp for today at a specific hour
  const getTodayAtHour = (hour: number): number => {
    const d = new Date();
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };

  // Helper to create a timestamp for tomorrow
  const getTomorrowAtHour = (hour: number): number => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };

  const createMockTask = (overrides: Partial<Task> & { id: string }): Task => {
    const { id, title, ...rest } = overrides;
    return {
      id,
      title: title || `Task ${id}`,
      created: Date.now(),
      isDone: false,
      subTaskIds: [],
      tagIds: [],
      projectId: 'project1',
      timeSpentOnDay: {},
      timeEstimate: 0,
      timeSpent: 0,
      attachments: [],
      ...rest,
    };
  };

  const mockTasks: { [id: string]: Task } = {
    taskDueToday: createMockTask({
      id: 'taskDueToday',
      title: 'Due Today',
      dueDay: today,
    }),
    taskDueTomorrow: createMockTask({
      id: 'taskDueTomorrow',
      title: 'Due Tomorrow',
      dueDay: tomorrow,
    }),
    taskOverdue: createMockTask({
      id: 'taskOverdue',
      title: 'Overdue',
      dueDay: yesterday,
    }),
    taskWithTimeToday: createMockTask({
      id: 'taskWithTimeToday',
      title: 'With Time Today',
      dueWithTime: getTodayAtHour(14),
    }),
    taskWithTimeTomorrow: createMockTask({
      id: 'taskWithTimeTomorrow',
      title: 'With Time Tomorrow',
      dueWithTime: getTomorrowAtHour(10),
    }),
    taskNoDue: createMockTask({ id: 'taskNoDue', title: 'No Due' }),
    taskOnPlannerOnly: createMockTask({
      id: 'taskOnPlannerOnly',
      title: 'On Planner Only',
    }),
  };

  const mockTaskState: TaskState = {
    ids: Object.keys(mockTasks),
    entities: mockTasks,
    currentTaskId: null,
    selectedTaskId: null,
    lastCurrentTaskId: null,
    isDataLoaded: true,
    taskDetailTargetPanel: null,
  };

  const mockPlannerState: PlannerState = {
    days: {
      [today]: ['taskOnPlannerOnly'], // Only this task is in planner for today
    },
    addPlannedTasksDialogLastShown: undefined,
  };

  const createMockState = (
    taskState: Partial<TaskState> = {},
    plannerState: Partial<PlannerState> = {},
    todayStr: string = today,
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  ) => ({
    [appStateFeatureKey]: { todayStr, startOfNextDayDiffMs: 0 },
    [TASK_FEATURE_NAME]: { ...mockTaskState, ...taskState },
    [plannerFeatureKey]: { ...mockPlannerState, ...plannerState },
    [PROJECT_FEATURE_NAME]: { ids: [], entities: {} },
  });

  describe('selectAllTasksDueToday', () => {
    it('should return tasks with dueDay equal to today', () => {
      const mockState = createMockState();
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).toContain('taskDueToday');
    });

    it('should return tasks with dueWithTime for today', () => {
      const mockState = createMockState();
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).toContain('taskWithTimeToday');
    });

    it("should ignore entries in today's planner list that the task's own date does not back", () => {
      // A sync conflict can leave a task listed under a day it has left (#12072).
      const mockState = createMockState(
        {},
        { days: { [today]: ['taskOnPlannerOnly', 'taskWithTimeTomorrow'] } },
      );
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).toEqual(['taskDueToday', 'taskWithTimeToday']);
    });

    it('should NOT include tasks due tomorrow', () => {
      const mockState = createMockState();
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).not.toContain('taskDueTomorrow');
      expect(ids).not.toContain('taskWithTimeTomorrow');
    });

    it('should NOT include overdue tasks (dueDay in past)', () => {
      const mockState = createMockState();
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).not.toContain('taskOverdue');
    });

    it('should NOT include tasks without due date', () => {
      const mockState = createMockState();
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).not.toContain('taskNoDue');
    });

    it('should deduplicate tasks that appear in both planner and have dueDay', () => {
      // Task is both in planner AND has dueDay = today
      const taskInBoth = createMockTask({
        id: 'taskInBoth',
        title: 'In Both',
        dueDay: today,
      });

      const mockState = createMockState(
        {
          ids: [...mockTaskState.ids, 'taskInBoth'],
          entities: { ...mockTasks, taskInBoth },
        },
        {
          days: { [today]: ['taskInBoth'] },
        },
      );

      const result = fromSelectors.selectAllTasksDueToday(mockState);
      const matchingTasks = result.filter((t) => t.id === 'taskInBoth');

      expect(matchingTasks.length).toBe(1); // Should only appear once
    });

    it('should handle empty planner state', () => {
      const mockState = createMockState({}, { days: {} });
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      // Should still find tasks with dueDay = today
      expect(ids).toContain('taskDueToday');
      expect(ids).toContain('taskWithTimeToday');
    });

    it('should handle empty task state', () => {
      const mockState = createMockState({ ids: [], entities: {} });
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      expect(result.length).toBe(0);
    });

    it('should handle missing entity references in planner days with empty task state gracefully', () => {
      const mockState = createMockState(
        { ids: [], entities: {} },
        { days: { [today]: ['nonexistent'] } },
      );

      expect(() => fromSelectors.selectAllTasksDueToday(mockState)).not.toThrow();
      expect(fromSelectors.selectAllTasksDueToday(mockState)).toEqual([]);
    });

    it('should handle missing entity references in planner gracefully', () => {
      // Planner references a task that doesn't exist in taskState
      const mockState = createMockState(
        {
          ids: ['taskDueToday'],
          entities: { taskDueToday: mockTasks.taskDueToday },
        },
        {
          days: { [today]: ['nonExistentTask', 'taskDueToday'] },
        },
      );

      const result = fromSelectors.selectAllTasksDueToday(mockState);

      expect(result.length).toBe(1);
      expect(result[0].id).toBe('taskDueToday');
    });

    it('should include task with both dueDay and dueWithTime set to today', () => {
      const taskWithBoth = createMockTask({
        id: 'taskWithBoth',
        title: 'Both Due Day and Time',
        dueDay: today,
        dueWithTime: getTodayAtHour(15),
      });

      const mockState = createMockState(
        {
          ids: ['taskWithBoth'],
          entities: { taskWithBoth },
        },
        { days: {} },
      );

      const result = fromSelectors.selectAllTasksDueToday(mockState);

      expect(result.length).toBe(1);
      expect(result[0].id).toBe('taskWithBoth');
    });

    it('should work with different todayStr values', () => {
      // Use tomorrow as "today"
      const mockState = createMockState({}, {}, tomorrow);
      const result = fromSelectors.selectAllTasksDueToday(mockState);

      const ids = result.map((t) => t.id);
      expect(ids).toContain('taskDueTomorrow');
      expect(ids).not.toContain('taskDueToday');
    });

    describe('with startOfNextDayDiff offset', () => {
      const FOUR_HOURS_MS = 4 * 3600000;
      const offsetTodayStr = '2026-02-15';

      // Helper to create a local timestamp for a specific date and time
      const getLocalTimestamp = (
        year: number,
        month: number,
        day: number,
        hour: number,
        minute: number = 0,
      ): number => {
        return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
      };

      const createOffsetState = (
        tasks: { [id: string]: Task },
        startOfNextDayDiffMs: number = FOUR_HOURS_MS,
        todayStr: string = offsetTodayStr,
        plannerDays: { [day: string]: string[] } = {},
        // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
      ) => ({
        [appStateFeatureKey]: { todayStr, startOfNextDayDiffMs },
        [TASK_FEATURE_NAME]: {
          ...mockTaskState,
          ids: Object.keys(tasks),
          entities: tasks,
        },
        [plannerFeatureKey]: {
          ...mockPlannerState,
          days: plannerDays,
        },
        [PROJECT_FEATURE_NAME]: { ids: [], entities: {} },
      });

      it('should include dueWithTime task at 2 AM next day when offset extends today', () => {
        // 2 AM Feb 16 minus 4h offset => Feb 15 22:00 => dateStr "2026-02-15" === todayStr
        const task = createMockTask({
          id: 'task2am',
          title: 'Due at 2 AM Feb 16',
          dueWithTime: getLocalTimestamp(2026, 2, 16, 2),
        });

        const mockState = createOffsetState({ task2am: task });
        const result = fromSelectors.selectAllTasksDueToday(mockState);

        const ids = result.map((t) => t.id);
        expect(ids).toContain('task2am');
      });

      it('should NOT include dueWithTime task at 5 AM next day when offset is 4 hours', () => {
        // 5 AM Feb 16 minus 4h offset => Feb 16 01:00 => dateStr "2026-02-16" !== todayStr
        const task = createMockTask({
          id: 'task5am',
          title: 'Due at 5 AM Feb 16',
          dueWithTime: getLocalTimestamp(2026, 2, 16, 5),
        });

        const mockState = createOffsetState({ task5am: task });
        const result = fromSelectors.selectAllTasksDueToday(mockState);

        const ids = result.map((t) => t.id);
        expect(ids).not.toContain('task5am');
      });

      it('should include task with dueDay matching todayStr regardless of offset', () => {
        // dueDay comparison is a simple string match, unaffected by offset
        const task = createMockTask({
          id: 'taskDueDay',
          title: 'Due Day Feb 15',
          dueDay: '2026-02-15',
        });

        const mockState = createOffsetState({ taskDueDay: task });
        const result = fromSelectors.selectAllTasksDueToday(mockState);

        const ids = result.map((t) => t.id);
        expect(ids).toContain('taskDueDay');
      });

      it('should include dueWithTime task at 3:59 AM next day (boundary, just before offset)', () => {
        // 3:59 AM Feb 16 minus 4h => Feb 15 23:59 => dateStr "2026-02-15" === todayStr
        const task = createMockTask({
          id: 'task359am',
          title: 'Due at 3:59 AM Feb 16',
          dueWithTime: getLocalTimestamp(2026, 2, 16, 3, 59),
        });

        const mockState = createOffsetState({ task359am: task });
        const result = fromSelectors.selectAllTasksDueToday(mockState);

        const ids = result.map((t) => t.id);
        expect(ids).toContain('task359am');
      });

      it('should NOT include dueWithTime task at 4:00 AM next day (boundary, exactly at offset)', () => {
        // 4:00 AM Feb 16 minus 4h => Feb 16 00:00 => dateStr "2026-02-16" !== todayStr
        const task = createMockTask({
          id: 'task400am',
          title: 'Due at 4:00 AM Feb 16',
          dueWithTime: getLocalTimestamp(2026, 2, 16, 4, 0),
        });

        const mockState = createOffsetState({ task400am: task });
        const result = fromSelectors.selectAllTasksDueToday(mockState);

        const ids = result.map((t) => t.id);
        expect(ids).not.toContain('task400am');
      });
    });
  });
});

describe('Planner Selectors - selectPlannerDays across several days with offset', () => {
  const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
  const FIFTY_NINE_MIN_MS = 59 * 60 * 1000;
  const days = ['2026-03-10', '2026-03-11', '2026-03-12'];

  const plannedTask = (id: string, dueWithTime: number): Task =>
    ({
      id,
      title: id,
      created: 0,
      isDone: false,
      subTaskIds: [],
      tagIds: [],
      projectId: 'p1',
      timeSpentOnDay: {},
      timeEstimate: 0,
      timeSpent: 0,
      attachments: [],
      dueWithTime,
    }) as Task;

  const calEvent = (
    id: string,
    start: number,
    isAllDay?: boolean,
  ): ScheduleFromCalendarEvent =>
    ({
      id,
      calProviderId: 'provider-1',
      issueProviderKey: 'ICAL',
      title: id,
      start,
      duration: isAllDay ? DAY_DURATION_MS : 30 * 60 * 1000,
      ...(isAllDay ? { isAllDay: true } : {}),
    }) as ScheduleFromCalendarEvent;

  it('puts planned tasks and calendar events into their logical day', () => {
    const tasks = [
      // 03:59 is still the previous logical day with a 4h offset
      plannedTask('A', getLocalTime(2026, 3, 11, 3) + FIFTY_NINE_MIN_MS),
      plannedTask('B', getLocalTime(2026, 3, 11, 10)),
      plannedTask('C', getLocalTime(2026, 3, 12, 4)),
      plannedTask('D', getLocalTime(2026, 3, 11, 9)),
    ];
    const calendarEvents: ScheduleCalendarMapEntry[] = [
      { items: [calEvent('E1', getLocalTime(2026, 3, 11, 2))] },
      {
        items: [
          calEvent('E2', getLocalTime(2026, 3, 12, 11)),
          calEvent('E3', getLocalTime(2026, 3, 11, 12), true),
        ],
      },
    ];

    const result = fromSelectors
      .selectPlannerDays(
        days,
        [],
        [],
        calendarEvents,
        tasks as Parameters<typeof fromSelectors.selectPlannerDays>[4],
        '2026-03-09',
      )
      .projector(
        new Map(tasks.map((t) => [t.id, t])),
        { days: {}, addPlannedTasksDialogLastShown: undefined },
        {
          isWorkStartEndEnabled: false,
          workStart: '09:00',
          workEnd: '17:00',
          isLunchBreakEnabled: false,
          lunchBreakStart: '12:00',
          lunchBreakEnd: '13:00',
        },
        FOUR_HOURS_MS,
      );

    expect(result.map((d) => d.scheduledIItems.map((si) => si.id))).toEqual([
      ['E1', 'A'],
      ['D', 'B'],
      ['C', 'E2'],
    ]);
    expect(result.map((d) => d.allDayEvents.map((ev) => ev.id))).toEqual([
      [],
      ['E3'],
      [],
    ]);
  });
});

describe('Planner Selectors - selectUndoneDeadlineTasksByDay', () => {
  const createTask = (overrides: Partial<Task> & { id: string }): Task => ({
    title: `Task ${overrides.id}`,
    created: 0,
    isDone: false,
    subTaskIds: [],
    tagIds: [],
    projectId: 'project1',
    timeSpentOnDay: {},
    timeEstimate: 0,
    timeSpent: 0,
    attachments: [],
    ...overrides,
  });

  const createState = (
    tasks: Task[],
    startOfNextDayDiffMs = 0,
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  ) => ({
    [appStateFeatureKey]: { todayStr: '2026-01-19', startOfNextDayDiffMs },
    [TASK_FEATURE_NAME]: {
      ids: tasks.map((t) => t.id),
      entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
      currentTaskId: null,
      selectedTaskId: null,
      lastCurrentTaskId: null,
      isDataLoaded: true,
      taskDetailTargetPanel: null,
    } as TaskState,
    [PROJECT_FEATURE_NAME]: { ids: [], entities: {} },
  });

  it('groups undone tasks by their deadline day', () => {
    const result = fromSelectors.selectUndoneDeadlineTasksByDay(
      createState([
        createTask({ id: 'a', deadlineDay: '2026-01-20' }),
        createTask({ id: 'b', deadlineWithTime: getLocalTime(2026, 1, 21, 15) }),
        createTask({ id: 'done', deadlineDay: '2026-01-20', isDone: true }),
        createTask({ id: 'none' }),
      ]),
    );

    expect(Object.keys(result).sort()).toEqual(['2026-01-20', '2026-01-21']);
    expect(result['2026-01-20'].map((t) => t.id)).toEqual(['a']);
    expect(result['2026-01-21'].map((t) => t.id)).toEqual(['b']);
  });

  it('keys a timed deadline before the day boundary to the previous day', () => {
    const result = fromSelectors.selectUndoneDeadlineTasksByDay(
      createState(
        [createTask({ id: 'late', deadlineWithTime: getLocalTime(2026, 1, 21, 2) })],
        4 * 60 * 60 * 1000,
      ),
    );

    expect(result['2026-01-20'].map((t) => t.id)).toEqual(['late']);
  });

  // A tracked task's timeSpent changes every second; the schedule must not
  // regroup and re-render every deadline badge for it
  it('keeps its result when only a tracked time changes', () => {
    const deadlineTask = createTask({ id: 'a', deadlineDay: '2026-01-20' });
    const tracked = createTask({ id: 'tracked', timeSpent: 1000 });
    const first = fromSelectors.selectUndoneDeadlineTasksByDay(
      createState([deadlineTask, tracked]),
    );
    const second = fromSelectors.selectUndoneDeadlineTasksByDay(
      createState([deadlineTask, { ...tracked, timeSpent: 2000 }]),
    );

    expect(second).toBe(first);
  });
});
