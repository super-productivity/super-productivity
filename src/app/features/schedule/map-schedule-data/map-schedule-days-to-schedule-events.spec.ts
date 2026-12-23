import { mapScheduleDaysToScheduleEvents } from './map-schedule-days-to-schedule-events';
import { FH, SVEType } from '../schedule.const';
import { ScheduleDay, SVETask } from '../schedule.model';
import { TaskCopy } from '../../tasks/task.model';

const H = 60 * 60 * 1000;

const FAKE_DAY: ScheduleDay = {
  dayDate: '2020-12-12',
  entries: [],
  isToday: false,
  beyondBudgetTasks: [],
};
const FAKE_TASK_ENTRY: SVETask = {
  id: 'XXX',
  data: {
    title: 'TITLE',
    timeEstimate: 66,
    timeSpent: 0,
    id: 'XXX',
    tagIds: [],
    subTaskIds: [],
  } as Partial<TaskCopy> as TaskCopy,
  duration: H,
  start: new Date(2020, 0, 1, 0, 0).getUTCMilliseconds(),
  type: SVEType.Task,
};

const fakeDay = (additional?: Partial<ScheduleDay>): ScheduleDay => {
  return {
    ...FAKE_DAY,
    ...additional,
  };
};

const fakeTaskEntry = (
  id = 'XXX',
  additional?: Partial<SVETask>,
  additionalTaskData?: Partial<TaskCopy>,
): SVETask => {
  return {
    ...FAKE_TASK_ENTRY,
    ...additional,
    data: {
      ...FAKE_TASK_ENTRY.data,
      ...additionalTaskData,
      title: `${id}_TITLE`,
      id,
    },
    id,
  };
};

describe('mapScheduleDaysToScheduleEvents()', () => {
  it('should return eventsFlat and beyondBudgetDays', () => {
    const res = mapScheduleDaysToScheduleEvents([], FH);
    expect(res).toEqual({ eventsFlat: [], beyondBudgetDays: [] });
  });

  it('should return eventsFlat and beyondBudgetDays', () => {
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          entries: [
            fakeTaskEntry('AAA', {
              start: new Date(2020, 0, 1, 5, 0).getTime(),
              duration: H,
            }),
            fakeTaskEntry('BBB', {
              start: new Date(2020, 0, 1, 6, 0).getTime(),
              duration: 0.5 * H,
            }),
          ],
        }),
      ],
      FH,
    );
    expect(res).toEqual({
      beyondBudgetDays: [[]],
      eventsFlat: [
        {
          data: {
            id: 'AAA',
            subTaskIds: [],
            tagIds: [],
            timeEstimate: 66,
            timeSpent: 0,
            title: 'AAA_TITLE',
          },
          plannedForDay: undefined,
          id: 'AAA',
          startHours: 5,
          style: 'grid-column: 2;  grid-row: 61 / span 12',
          timeLeftInHours: 1,
          type: 'Task',
          isBeyondBudget: undefined,
        },
        {
          data: {
            id: 'BBB',
            subTaskIds: [],
            tagIds: [],
            timeEstimate: 66,
            timeSpent: 0,
            title: 'BBB_TITLE',
          },
          plannedForDay: undefined,
          id: 'BBB',
          startHours: 6,
          style: 'grid-column: 2;  grid-row: 73 / span 6',
          timeLeftInHours: 0.5,
          type: 'Task',
          isBeyondBudget: undefined,
        },
      ],
    } as any);
  });

  describe('rows of events that follow each other off the 5 minute steps', () => {
    const minutes = (n: number): number => n * 60000;
    const rowsOf = (start: Date, ...durations: number[]): string[] => {
      let next = start.getTime();
      const entries = durations.map((duration, i) => {
        const entry = fakeTaskEntry(`T${i}`, { start: next, duration });
        next += duration;
        return entry;
      });
      return mapScheduleDaysToScheduleEvents([fakeDay({ entries })], FH).eventsFlat.map(
        ({ style }) => style.split('grid-row: ')[1],
      );
    };

    it('should end an event in the row where the next one starts', () => {
      // 9:03 to 9:11 to 9:21
      expect(rowsOf(new Date(2020, 0, 1, 9, 3), minutes(8), minutes(10))).toEqual([
        '110 / span 1',
        '111 / span 2',
      ]);
    });

    it('should count the seconds before the first event', () => {
      // 9:01:40 to 9:08:00 to 9:18:00, so the first one ends in the 9:10 row
      expect(
        rowsOf(new Date(2020, 0, 1, 9, 1, 40), minutes(6) + 20000, minutes(10)),
      ).toEqual(['109 / span 2', '111 / span 2']);
    });

    it('should end an event that runs past midnight on the next day', () => {
      expect(rowsOf(new Date(2020, 0, 1, 23, 50), minutes(20))).toEqual(['287 / span 4']);
    });
  });

  it('should preserve incomplete-fit indication on rendered events', () => {
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          entries: [
            fakeTaskEntry('OVER', {
              start: new Date(2020, 0, 1, 9, 0).getTime(),
              duration: H,
              isBeyondBudget: true,
            }),
          ],
        }),
      ],
      FH,
    );

    expect(res.eventsFlat[0].isBeyondBudget).toBe(true);
  });

  it('preserves the source occurrence date of a continued repeat projection', () => {
    const entry = {
      ...fakeTaskEntry('CONTINUED', {
        plannedForDay: '2026-07-31',
        start: new Date(2026, 6, 31, 0, 0).getTime(),
      }),
      sourceOccurrenceDate: '2026-07-30',
    };

    const res = mapScheduleDaysToScheduleEvents([fakeDay({ entries: [entry] })], FH);

    expect(res.eventsFlat[0].sourceOccurrenceDate).toBe('2026-07-30');
  });

  it('should set calendar badge day for beyond budget planned tasks', () => {
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          dayDate: '2020-12-12',
          beyondBudgetTasks: [
            {
              ...FAKE_TASK_ENTRY.data,
              id: 'BEYOND',
              title: 'Beyond budget',
              timeEstimate: H,
              plannedForDay: '2020-12-12',
            } as TaskCopy,
          ],
        }),
      ],
      FH,
    );

    expect(res.beyondBudgetDays[0][0]).toEqual(
      jasmine.objectContaining({
        plannedForDay: '2020-12-12',
        isBeyondBudget: true,
        style: '',
        type: SVEType.TaskPlannedForDay,
      }),
    );
  });

  it('should detect overlap for two zero-duration events at the same time', () => {
    const startTime = new Date(2020, 0, 1, 9, 0).getTime();
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          entries: [
            fakeTaskEntry('AAA', { start: startTime, duration: 0 }),
            fakeTaskEntry('BBB', { start: startTime, duration: 0 }),
          ],
        }),
      ],
      FH,
    );
    expect(res.eventsFlat[0].overlap).toEqual({ count: 2, offset: 0 });
    expect(res.eventsFlat[1].overlap).toEqual({ count: 2, offset: 1 });
  });

  it('should detect overlap for three zero-duration events at the same time', () => {
    const startTime = new Date(2020, 0, 1, 9, 0).getTime();
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          entries: [
            fakeTaskEntry('AAA', { start: startTime, duration: 0 }),
            fakeTaskEntry('BBB', { start: startTime, duration: 0 }),
            fakeTaskEntry('CCC', { start: startTime, duration: 0 }),
          ],
        }),
      ],
      FH,
    );
    expect(res.eventsFlat[0].overlap).toEqual({ count: 3, offset: 0 });
    expect(res.eventsFlat[1].overlap).toEqual({ count: 3, offset: 1 });
    expect(res.eventsFlat[2].overlap).toEqual({ count: 3, offset: 2 });
  });

  it('should detect overlap for two events with normal duration at the same time', () => {
    const startTime = new Date(2020, 0, 1, 9, 0).getTime();
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          entries: [
            fakeTaskEntry('AAA', { start: startTime, duration: H }),
            fakeTaskEntry('BBB', { start: startTime, duration: H }),
          ],
        }),
      ],
      FH,
    );
    expect(res.eventsFlat[0].overlap).toEqual({ count: 2, offset: 0 });
    expect(res.eventsFlat[1].overlap).toEqual({ count: 2, offset: 1 });
  });

  it('should NOT detect overlap for two zero-duration events at different times', () => {
    const res = mapScheduleDaysToScheduleEvents(
      [
        fakeDay({
          entries: [
            fakeTaskEntry('AAA', {
              start: new Date(2020, 0, 1, 9, 0).getTime(),
              duration: 0,
            }),
            fakeTaskEntry('BBB', {
              start: new Date(2020, 0, 1, 10, 0).getTime(),
              duration: 0,
            }),
          ],
        }),
      ],
      FH,
    );
    expect(res.eventsFlat[1].overlap).toBeUndefined();
  });
});
