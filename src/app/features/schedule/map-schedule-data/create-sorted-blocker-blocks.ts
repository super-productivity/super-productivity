import { TaskWithDueTime } from '../../tasks/task.model';
import { getScheduledTaskInterval } from '../../tasks/util/get-scheduled-task-interval';

import { getDateTimeFromClockString } from '../../../util/get-date-time-from-clock-string';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { devError } from '../../../util/dev-error';
import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';
import {
  BlockedBlock,
  BlockedBlockType,
  ScheduleCalendarMapEntry,
  ScheduleLunchBreakCfg,
  ScheduleWorkStartEndCfg,
} from '../schedule.model';
import { getTaskRepeatCfgsForExactDayCached } from '../../task-repeat-cfg/store/get-task-repeat-cfgs-for-exact-day-cached.util';
import { isSameDay } from '../../../util/is-same-day';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import {
  getLogicalDayForClockTime,
  getLogicalDayOfTimestamp,
  getRepeatDueWithTime,
} from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';
const PROJECTION_DAYS: number = 30;

export const createSortedBlockerBlocks = (
  scheduledTasks: TaskWithDueTime[],
  scheduledTaskRepeatCfgs: TaskRepeatCfg[],
  icalEventMap: ScheduleCalendarMapEntry[],
  workStartEndCfg?: ScheduleWorkStartEndCfg,
  lunchBreakCfg?: ScheduleLunchBreakCfg,
  now: number = Date.now(),
  nrOfDays: number = PROJECTION_DAYS,
  realNow?: number,
  startOfNextDayDiffMs: number = 0,
  currentTaskId: string | null = null,
): BlockedBlock[] => {
  if (typeof now !== 'number') {
    throw new Error('No valid now given');
  }
  let blockedBlocks: BlockedBlock[] = [
    ...createBlockerBlocksForScheduledTasks(
      scheduledTasks,
      currentTaskId,
      realNow ?? now,
    ),
    ...createBlockerBlocksForCalendarEvents(icalEventMap),
    ...createBlockerBlocksForScheduledRepeatProjections(
      now,
      nrOfDays,
      scheduledTaskRepeatCfgs,
      scheduledTasks,
      realNow,
      startOfNextDayDiffMs,
    ),
    ...createBlockerBlocksForWorkStartEnd(now, nrOfDays, workStartEndCfg),
    ...createBlockerBlocksForLunchBreak(now, nrOfDays, lunchBreakCfg),
  ];

  blockedBlocks = mergeBlocksRecursively(blockedBlocks);
  blockedBlocks.sort((a, b) => a.start - b.start);
  // Log.log(
  //   blockedBlocks.map(({ start, end }) => ({
  //     // start,
  //     // end,
  //     s: new Date(start),
  //     e: new Date(end),
  //   })),
  // );
  // Log.log(blockedBlocks);

  return blockedBlocks;
};

const getRepeatInstanceDay = (
  dueWithTime: number,
  startTime: string | undefined,
  startOfNextDayDiffMs: number,
): string => {
  if (startOfNextDayDiffMs === 0) return getDbDateStr(dueWithTime);

  const actualDay = getLogicalDayOfTimestamp(dueWithTime, startOfNextDayDiffMs);
  if (!isValidSplitTime(startTime)) return actualDay;

  // A skipped clock time can move past the day boundary. Use the configured
  // day's slot only when it produces this exact timestamp.
  const configuredDay = getLogicalDayForClockTime(
    startTime,
    dueWithTime,
    startOfNextDayDiffMs,
  );
  if (
    configuredDay !== actualDay &&
    getRepeatDueWithTime(
      startTime,
      parseDbDateStr(configuredDay),
      startOfNextDayDiffMs,
    ) === dueWithTime
  ) {
    return configuredDay;
  }
  return actualDay;
};

const createBlockerBlocksForScheduledRepeatProjections = (
  now: number,
  nrOfDays: number,
  scheduledTaskRepeatCfgs: TaskRepeatCfg[],
  scheduledTasks: TaskWithDueTime[],
  realNow?: number,
  startOfNextDayDiffMs: number = 0,
): BlockedBlock[] => {
  const blockedBlocks: BlockedBlock[] = [];
  // Days that already have a concrete (timed) instance of a repeat cfg, keyed
  // by `${repeatCfgId}|${dayStr}`. Such days must not also render a projection
  // for the same cfg, or the schedule shows the real task AND its projection
  // (#7853). The today-skip below (i starts at 1) only ever covered today;
  // future-dated instances slipped through whenever the cfg's
  // lastTaskCreationDay lagged behind the instance's day.
  const repeatStartTimes = startOfNextDayDiffMs
    ? new Map(scheduledTaskRepeatCfgs.map((cfg) => [cfg.id, cfg.startTime]))
    : undefined;
  const concreteInstanceDays = new Set<string>();
  scheduledTasks.forEach((task) => {
    if (task.repeatCfgId) {
      const day = getRepeatInstanceDay(
        task.dueWithTime,
        repeatStartTimes?.get(task.repeatCfgId),
        startOfNextDayDiffMs,
      );
      concreteInstanceDays.add(`${task.repeatCfgId}|${day}`);
    }
  });

  const isViewingCurrentDay = realNow === undefined || isSameDay(realNow, now);
  // Before the day boundary "today" is still the previous logical day, and the
  // next logical day has no instance yet; one extra day keeps the view filled (#3378)
  const firstDate = new Date(isViewingCurrentDay ? now - startOfNextDayDiffMs : now);
  const lastI = isSameDay(firstDate.getTime(), now) ? nrOfDays : nrOfDays + 1;
  // Today's instance exists as a task, so a view of today starts with tomorrow. Any
  // other view starts a day early: a late task runs past midnight into it (#10087)
  let i: number = isViewingCurrentDay ? 1 : -1;
  const viewStart = new Date(firstDate).setHours(0, 0, 0, 0);
  while (i < lastI) {
    // Calculate proper day start instead of adding 24-hour increments
    const targetDate = new Date(firstDate);
    targetDate.setDate(firstDate.getDate() + i);
    targetDate.setHours(0, 0, 0, 0);
    const currentDayTimestamp = targetDate.getTime();
    const currentDayStr = getDbDateStr(currentDayTimestamp);

    const allRepeatableTasksForDay = getTaskRepeatCfgsForExactDayCached(
      scheduledTaskRepeatCfgs,
      currentDayTimestamp,
    );
    i++;

    allRepeatableTasksForDay.forEach((repeatCfg) => {
      if (concreteInstanceDays.has(`${repeatCfg.id}|${currentDayStr}`)) {
        return;
      }
      if (!repeatCfg.startTime || !isValidSplitTime(repeatCfg.startTime)) {
        devError('Timeline: Invalid or missing startTime for repeat projection');
        return;
      }
      const start = getRepeatDueWithTime(
        repeatCfg.startTime,
        currentDayTimestamp,
        startOfNextDayDiffMs,
      );
      const end = start + (repeatCfg.defaultEstimate || 0);
      // what ends before the view starts is not part of it
      if (start < viewStart && end <= viewStart) {
        return;
      }
      blockedBlocks.push({
        start,
        end,
        entries: [
          {
            type: BlockedBlockType.ScheduledRepeatProjection,
            data: repeatCfg,
            start,
            end,
            sourceOccurrenceDate: currentDayStr,
          },
        ],
      });
    });
  }

  return blockedBlocks;
};

const createBlockerBlocksForWorkStartEnd = (
  now: number,
  nrOfDays: number,
  workStartEndCfg?: ScheduleWorkStartEndCfg,
): BlockedBlock[] => {
  const blockedBlocks: BlockedBlock[] = [];

  if (!workStartEndCfg) {
    return blockedBlocks;
  }
  // Same corrupt-data class as the repeat-cfg guard above (#7067): the schedule
  // config is taken verbatim from an imported/synced snapshot -- `loadAllData`
  // spreads `globalConfig` over the defaults at the top level only, so unlike
  // `misc`/`tasks`/... the `schedule` section gets no per-field defaulting, and
  // typia accepts '' for a `string` so autoFixTypiaErrors never repairs it.
  // Without this, a single bad value throws on every Schedule panel open,
  // permanently (#5358, #4842). Reported once here rather than per day.
  if (
    !isValidSplitTime(workStartEndCfg.startTime) ||
    !isValidSplitTime(workStartEndCfg.endTime)
  ) {
    devError('Timeline: Invalid work start/end time in schedule config');
    return blockedBlocks;
  }
  const addBlock = (start: number, end: number): void => {
    blockedBlocks.push({
      start,
      end,
      entries: [
        { type: BlockedBlockType.WorkdayStartEnd, data: workStartEndCfg, start, end },
      ],
    });
  };
  // Later mornings are covered by the previous evening's overnight block. A night
  // shift (start after end) is still at work in the morning, so nothing is blocked.
  const firstWorkStart = getDateTimeFromClockString(workStartEndCfg.startTime, now);
  const firstWorkEnd = getDateTimeFromClockString(workStartEndCfg.endTime, now);
  if (nrOfDays > 0 && now < firstWorkStart && firstWorkStart < firstWorkEnd) {
    addBlock(new Date(now).setHours(0, 0, 0, 0), firstWorkStart);
  }
  let i: number = 0;
  while (i < nrOfDays) {
    // Calculate proper day start instead of adding 24-hour increments
    const nowDate = new Date(now);
    const currentDate = new Date(nowDate);
    currentDate.setDate(nowDate.getDate() + i);
    currentDate.setHours(0, 0, 0, 0);
    const currentDayTimestamp = currentDate.getTime();

    const nextDate = new Date(nowDate);
    nextDate.setDate(nowDate.getDate() + i + 1);
    nextDate.setHours(0, 0, 0, 0);
    const nextDayTimestamp = nextDate.getTime();

    const start = getDateTimeFromClockString(
      workStartEndCfg.endTime,
      currentDayTimestamp,
    );
    const end = getDateTimeFromClockString(workStartEndCfg.startTime, nextDayTimestamp);
    addBlock(start, end);
    i++;
  }

  return blockedBlocks;
};

const createBlockerBlocksForLunchBreak = (
  now: number,
  nrOfDays: number,
  lunchBreakCfg?: ScheduleLunchBreakCfg,
): BlockedBlock[] => {
  const blockedBlocks: BlockedBlock[] = [];

  if (!lunchBreakCfg) {
    return blockedBlocks;
  }
  if (
    !isValidSplitTime(lunchBreakCfg.startTime) ||
    !isValidSplitTime(lunchBreakCfg.endTime)
  ) {
    devError('Timeline: Invalid lunch break time in schedule config');
    return blockedBlocks;
  }
  let i: number = 0;
  while (i < nrOfDays) {
    // Calculate proper day start instead of adding 24-hour increments
    const nowDate = new Date(now);
    const targetDate = new Date(nowDate);
    targetDate.setDate(nowDate.getDate() + i);
    targetDate.setHours(0, 0, 0, 0);
    const currentDayTimestamp = targetDate.getTime();

    const start = getDateTimeFromClockString(
      lunchBreakCfg.startTime,
      currentDayTimestamp,
    );
    const end = getDateTimeFromClockString(lunchBreakCfg.endTime, currentDayTimestamp);
    blockedBlocks.push({
      start,
      end,
      entries: [
        {
          type: BlockedBlockType.LunchBreak,
          data: lunchBreakCfg,
          start,
          end,
        },
      ],
    });
    i++;
  }

  return blockedBlocks;
};

const createBlockerBlocksForScheduledTasks = (
  scheduledTasks: TaskWithDueTime[],
  currentTaskId: string | null,
  now: number,
): BlockedBlock[] => {
  const blockedBlocks: BlockedBlock[] = [];
  scheduledTasks.forEach((task) => {
    const { start, end } = getScheduledTaskInterval(task, currentTaskId, now);

    let wasMerged = false;
    for (const blockedBlock of blockedBlocks) {
      if (isOverlappingBlock({ start, end }, blockedBlock)) {
        blockedBlock.start = Math.min(start, blockedBlock.start);
        blockedBlock.end = Math.max(end, blockedBlock.end);
        blockedBlock.entries.push({
          start,
          end,
          type: BlockedBlockType.ScheduledTask,
          data: task,
        });
        wasMerged = true;
        break;
      }
    }

    if (!wasMerged) {
      blockedBlocks.push({
        start,
        end,
        entries: [
          {
            start,
            end,
            type: BlockedBlockType.ScheduledTask,
            data: task,
          },
        ],
      });
    }
  });

  return blockedBlocks;
};

const createBlockerBlocksForCalendarEvents = (
  icalEventMap: ScheduleCalendarMapEntry[],
): BlockedBlock[] => {
  const blockedBlocks: BlockedBlock[] = [];
  icalEventMap.forEach((icalMapEntry) => {
    icalMapEntry.items.forEach((calEv) => {
      // Skip all-day events - they don't block time slots
      if (calEv.isAllDay) {
        return;
      }

      const start = calEv.start;
      const end = calEv.start + calEv.duration;

      let wasMerged = false;
      for (const blockedBlock of blockedBlocks) {
        if (isOverlappingBlock({ start, end }, blockedBlock)) {
          blockedBlock.start = Math.min(start, blockedBlock.start);
          blockedBlock.end = Math.max(end, blockedBlock.end);
          blockedBlock.entries.push({
            start,
            end,
            type: BlockedBlockType.CalendarEvent,
            data: { ...calEv },
          });
          wasMerged = true;
          break;
        }
      }

      if (!wasMerged) {
        blockedBlocks.push({
          start,
          end,
          entries: [
            {
              start,
              end,
              type: BlockedBlockType.CalendarEvent,
              data: { ...calEv },
            },
          ],
        });
      }
    });
  });

  return blockedBlocks;
};

// Merge overlapping blocks using an efficient O(n log n) algorithm
// Sort by start time, then single-pass merge of consecutive overlapping blocks
const mergeBlocksRecursively = (blockedBlocks: BlockedBlock[]): BlockedBlock[] => {
  if (blockedBlocks.length <= 1) {
    return blockedBlocks;
  }

  // Sort by start time
  blockedBlocks.sort((a, b) => a.start - b.start);

  const merged: BlockedBlock[] = [blockedBlocks[0]];

  for (let i = 1; i < blockedBlocks.length; i++) {
    const current = blockedBlocks[i];
    const last = merged[merged.length - 1];

    // Check if current block overlaps or touches the last merged block
    // Two blocks overlap/touch if current.start <= last.end
    if (current.start <= last.end) {
      // Merge: extend end time and combine entries
      last.end = Math.max(last.end, current.end);
      last.entries = last.entries.concat(current.entries);
    } else {
      // No overlap, add as new block
      merged.push(current);
    }
  }

  // Sort entries within each merged block by start time for consistent ordering
  for (const block of merged) {
    block.entries.sort((a, b) => a.start - b.start);
  }

  return merged;
};

const isOverlappingBlock = (
  { start, end }: { start: number; end: number },
  blockedBlock: BlockedBlock,
): boolean => {
  return (
    (start >= blockedBlock.start && start <= blockedBlock.end) || // start is between block
    (end >= blockedBlock.start && end <= blockedBlock.end)
  ); // end is between block;
};
