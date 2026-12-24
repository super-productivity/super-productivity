import { ScheduleDay, ScheduleEvent } from '../schedule.model';
import { getTimeLeftForTask } from '../../../util/get-time-left-for-task';
import { SVEType } from '../schedule.const';
import { TaskWithPlannedForDayIndication } from '../../tasks/task.model';

export const mapScheduleDaysToScheduleEvents = (
  days: ScheduleDay[],
  FH: number,
): {
  eventsFlat: ScheduleEvent[];
  beyondBudgetDays: ScheduleEvent[][];
} => {
  const eventsFlat: ScheduleEvent[] = [];
  const beyondBudgetDays: ScheduleEvent[][] = [];

  days.forEach((day, dayIndex) => {
    beyondBudgetDays[dayIndex] = day.beyondBudgetTasks.map((taskPlannedForDay) => {
      const timeLeft = getTimeLeftForTask(taskPlannedForDay);
      const timeLeftInHours = timeLeft / 1000 / 60 / 60;
      const plannedForDay =
        (taskPlannedForDay as TaskWithPlannedForDayIndication).plannedForDay ||
        taskPlannedForDay.dueDay ||
        day.dayDate;
      return {
        id: taskPlannedForDay.id,
        data: taskPlannedForDay,
        type: SVEType.TaskPlannedForDay,
        style: '',
        timeLeftInHours,
        startHours: 0,
        plannedForDay,
        isBeyondBudget: true,
      };
    });

    const activeEntries: (
      | { entry: (typeof day.entries)[number]; eventIndex: number }
      | undefined
    )[] = [];

    day.entries.forEach((entry) => {
      if (entry.type !== SVEType.WorkdayEnd && entry.type !== SVEType.WorkdayStart) {
        const start = new Date(entry.start);
        const startHour = start.getHours();
        const startMinute = start.getMinutes();
        // eslint-disable-next-line no-mixed-operators
        const hoursToday = startHour + startMinute / 60;

        // NOTE: +1 cause grids start on 1
        const startRow = Math.round(hoursToday * FH) + 1;
        const timeLeft = entry.duration;

        // NOTE since we only use getMinutes we also need to floor the minutes for timeLeftInHours
        const timeLeftInHours = Math.floor(timeLeft / 1000 / 60) / 60;

        // Round the end, not the length: the next event starts there, and rounding
        // both on their own can put its first row on top of this event.
        const msIntoMinute = entry.start % 60000;
        const minutesUntilEnd = Math.floor((msIntoMinute + timeLeft) / 60000);
        // eslint-disable-next-line no-mixed-operators
        const endHours = hoursToday + minutesUntilEnd / 60;
        const endRow = Math.round(endHours * FH) + 1;
        const rowSpan = Math.max(1, endRow - startRow);

        const eventIndex = eventsFlat.length;
        eventsFlat.push({
          id: entry.id,
          type: entry.type as SVEType,
          startHours: hoursToday,
          timeLeftInHours,
          style: `grid-column: ${dayIndex + 2};  grid-row: ${startRow} / span ${rowSpan}`,
          data: entry.data,
          plannedForDay: entry.plannedForDay,
          ...(entry.sourceOccurrenceDate
            ? { sourceOccurrenceDate: entry.sourceOccurrenceDate }
            : {}),
          isBeyondBudget: entry.isBeyondBudget,
        });

        let overlapCount = 0;
        for (let i = 0; i < activeEntries.length; i++) {
          const activeEntry = activeEntries[i];
          if (!activeEntry) {
            continue;
          }
          const entryEnd = entry.start + Math.max(entry.duration, 1);
          const activeEnd =
            activeEntry.entry.start + Math.max(activeEntry.entry.duration, 1);
          if (entryEnd <= activeEntry.entry.start || activeEnd <= entry.start) {
            delete activeEntries[i];
          } else {
            overlapCount += 1;
          }
        }

        let nextInactiveSlot = activeEntries.findIndex((s) => !s);
        if (nextInactiveSlot === -1) {
          nextInactiveSlot = activeEntries.length === 0 ? 0 : activeEntries.length;
        }

        activeEntries[nextInactiveSlot] = { entry, eventIndex };

        if (overlapCount > 0 || nextInactiveSlot > 0) {
          const activeEventSlots = activeEntries
            .map((activeEntry, offset) => ({ activeEntry, offset }))
            .filter(
              (
                activeEventSlot,
              ): activeEventSlot is {
                activeEntry: { entry: (typeof day.entries)[number]; eventIndex: number };
                offset: number;
              } => !!activeEventSlot.activeEntry,
            );
          const laneCount = Math.max(
            ...activeEventSlots.map(({ activeEntry, offset }) =>
              Math.max(
                offset + 1,
                eventsFlat[activeEntry.eventIndex].overlap?.count ?? 1,
              ),
            ),
          );

          activeEventSlots.forEach(({ activeEntry, offset }) => {
            eventsFlat[activeEntry.eventIndex].overlap = {
              count: laneCount,
              offset,
            };
          });
        }
      }
    });
  });

  return { eventsFlat, beyondBudgetDays };
};
