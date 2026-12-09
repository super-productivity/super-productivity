import { createViewEntriesForBlock } from './create-view-entries-for-block';
import { TaskWithDueTime } from '../../tasks/task.model';
import { SVEType } from '../schedule.const';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../task-repeat-cfg/task-repeat-cfg.model';
import { BlockedBlockType } from '../schedule.model';
import { createBlockedBlocksByDayMap } from './create-blocked-blocks-by-day-map';
import { getDbDateStr } from '../../../util/get-db-date-str';

const ESA: string[] = [];
const FIXED_TIMESTAMP = 1234567890000;

describe('createViewEntriesForBlock()', () => {
  it('should work for empty case', () => {
    const r = createViewEntriesForBlock({ entries: [], start: 0, end: 0 }, 'DD');
    expect(r).toEqual([]);
  });

  it('should work for minimal case', () => {
    const r = createViewEntriesForBlock(
      {
        entries: [
          {
            start: 0,
            end: 1000,
            type: BlockedBlockType.ScheduledTask,
            data: {
              id: '1',
              projectId: 'test-project',
              timeSpentOnDay: {},
              attachments: [],
              dueWithTime: 0,
              timeSpent: 0,
              subTaskIds: ESA,
              tagIds: ESA,
              timeEstimate: 1000,
              isDone: false,
              title: 'Test Task',
              created: FIXED_TIMESTAMP,
            } as TaskWithDueTime,
          },
        ],
        start: 0,
        end: 1000,
      },
      'DD',
    );
    expect(r).toEqual([
      {
        data: {
          id: '1',
          projectId: 'test-project',
          timeSpentOnDay: {},
          attachments: [],
          dueWithTime: 0,
          subTaskIds: ESA,
          tagIds: ESA,
          timeEstimate: 1000,
          timeSpent: 0,
          isDone: false,
          title: 'Test Task',
          created: FIXED_TIMESTAMP,
        } as TaskWithDueTime,
        id: '1',
        start: 0,
        duration: 1000,
        type: SVEType.ScheduledTask,
      },
    ]);
  });

  it('should work for all case', () => {
    const r = createViewEntriesForBlock(
      {
        entries: [
          {
            start: 0,
            end: 1000,
            type: BlockedBlockType.ScheduledTask,
            data: {
              id: '1',
              projectId: 'test-project',
              timeSpentOnDay: {},
              attachments: [],
              dueWithTime: 0,
              timeSpent: 0,
              subTaskIds: ESA,
              tagIds: ESA,
              timeEstimate: 1000,
              isDone: false,
              title: 'Test Task',
              created: FIXED_TIMESTAMP,
            } as TaskWithDueTime,
          },
          {
            start: 1000,
            end: 3000,
            type: BlockedBlockType.ScheduledRepeatProjection,
            data: {
              id: '2',
              defaultEstimate: 2000,
            } as TaskRepeatCfg,
          },
          {
            start: 1000,
            end: 5000,
            type: BlockedBlockType.LunchBreak,
            data: {
              startTime: '9:00',
              endTime: '10:00',
            },
          },
          {
            start: 2000,
            end: 5000,
            type: BlockedBlockType.CalendarEvent,
            data: {
              id: 'calEvId1',
              calProviderId: 'calProvId1',
              title: 'Title',
              duration: 3000,
              start: 2000,
              issueProviderKey: 'ICAL',
            },
          },
        ],
        start: 0,
        end: 5000,
      },
      'DD',
    );
    expect(r).toEqual([
      {
        data: {
          id: '1',
          projectId: 'test-project',
          timeSpentOnDay: {},
          attachments: [],
          dueWithTime: 0,
          subTaskIds: ESA,
          tagIds: ESA,
          timeEstimate: 1000,
          timeSpent: 0,
          isDone: false,
          title: 'Test Task',
          created: FIXED_TIMESTAMP,
        } as TaskWithDueTime,
        id: '1',
        start: 0,
        duration: 1000,
        type: SVEType.ScheduledTask,
      },
      {
        data: { defaultEstimate: 2000, id: '2' },
        id: '2_DD',
        start: 1000,
        duration: 2000,
        type: 'ScheduledRepeatProjection',
        plannedForDay: 'DD',
      },
      {
        data: { endTime: '10:00', startTime: '9:00' },
        id: 'LUNCH_BREAK_DD',
        start: 1000,
        duration: 4000,
        type: 'LunchBreak',
      },
      {
        data: {
          calProviderId: 'calProvId1',
          duration: 3000,
          icon: 'event',
          id: 'calEvId1',
          issueProviderKey: 'ICAL',
          start: 2000,
          title: 'Title',
        },
        id: 'calEvId1_DD',
        start: 2000,
        duration: 3000,
        type: 'CalendarEvent',
      },
    ] as any);
  });

  describe('blocks split at midnight', () => {
    const MIN = 60 * 1000;
    // local time, so the day split happens at local midnight in any test TZ
    const evStart = new Date(2026, 9, 23, 22, 0).getTime();
    const evDuration = 210 * MIN; // 22:00 -> 01:30
    const day1 = getDbDateStr(evStart);
    const day2 = getDbDateStr(new Date(2026, 9, 24));
    const midnight = new Date(2026, 9, 24, 0, 0).getTime();

    const viewEntriesByDay = (
      blockedBlocksByDay: ReturnType<typeof createBlockedBlocksByDayMap>,
    ): Record<string, { start: number; duration: number; type: string }[]> =>
      Object.fromEntries(
        Object.entries(blockedBlocksByDay).map(([day, blocks]) => [
          day,
          blocks
            .flatMap((b) => createViewEntriesForBlock(b, day))
            .map(({ start, duration, type }) => ({ start, duration, type })),
        ]),
      );

    it('should give each part of an overnight calendar event only its own length', () => {
      const byDay = viewEntriesByDay(
        createBlockedBlocksByDayMap(
          [],
          [],
          [
            {
              items: [
                {
                  id: 'overnight',
                  calProviderId: 'calProvId1',
                  title: 'Overnight',
                  start: evStart,
                  duration: evDuration,
                  issueProviderKey: 'ICAL',
                },
              ],
            },
          ],
          undefined,
          undefined,
          evStart,
        ),
      );

      expect(byDay[day1]).toEqual([
        { start: evStart, duration: 120 * MIN, type: SVEType.CalendarEvent },
      ]);
      expect(byDay[day2]).toEqual([
        { start: midnight, duration: 90 * MIN, type: SVEType.CalendarEvent },
      ]);
    });

    it('should split a calendar event spanning several days into per-day lengths', () => {
      const byDay = viewEntriesByDay(
        createBlockedBlocksByDayMap(
          [],
          [],
          [
            {
              items: [
                {
                  id: 'multi',
                  calProviderId: 'calProvId1',
                  title: 'Multi',
                  start: evStart,
                  // 22:00 day1 -> 01:30 day4 (local; in Europe/Berlin this crosses the DST change on Oct 25)
                  duration: new Date(2026, 9, 26, 1, 30).getTime() - evStart,
                  issueProviderKey: 'ICAL',
                },
              ],
            },
          ],
          undefined,
          undefined,
          evStart,
        ),
      );
      const day3Midnight = new Date(2026, 9, 25, 0, 0).getTime();
      const day4Midnight = new Date(2026, 9, 26, 0, 0).getTime();

      expect(byDay[day1].map((e) => e.duration)).toEqual([120 * MIN]);
      expect(byDay[day2].map((e) => e.duration)).toEqual([day3Midnight - midnight]);
      expect(byDay[getDbDateStr(day3Midnight)].map((e) => e.duration)).toEqual([
        day4Midnight - day3Midnight,
      ]);
      expect(byDay[getDbDateStr(day4Midnight)]).toEqual([
        { start: day4Midnight, duration: 90 * MIN, type: SVEType.CalendarEvent },
      ]);
    });

    it('should cut the first part of an overnight scheduled repeat projection at midnight', () => {
      const byDay = viewEntriesByDay(
        createBlockedBlocksByDayMap(
          [],
          [
            {
              ...DEFAULT_TASK_REPEAT_CFG,
              id: 'R1',
              title: 'Overnight repeat',
              startTime: '22:00',
              defaultEstimate: evDuration,
              // see create-blocked-blocks-by-day-map.spec.ts: the defaults freeze
              // the real current day, which would stop the projection
              lastTaskCreation: undefined,
              lastTaskCreationDay: undefined,
              quickSetting: 'DAILY',
              repeatCycle: 'DAILY',
              startDate: day1,
            },
          ],
          [],
          undefined,
          undefined,
          evStart,
          2,
          new Date(2026, 9, 24, 12, 0).getTime(),
        ),
      );

      expect(byDay[day1]).toEqual([
        {
          start: evStart,
          duration: 120 * MIN,
          type: SVEType.ScheduledRepeatProjection,
        },
      ]);
      // day2 also holds its own 22:00 occurrence; only the continuation matters here
      expect(
        byDay[day2].filter((e) => e.start < new Date(2026, 9, 24, 22, 0).getTime()),
      ).toEqual([
        {
          start: midnight,
          duration: 90 * MIN,
          type: SVEType.RepeatProjectionSplitContinuedLast,
        },
      ]);
    });
  });
});
