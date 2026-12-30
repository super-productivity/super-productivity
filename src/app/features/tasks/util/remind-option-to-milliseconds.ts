import { Task, TaskReminderOptionId } from '../task.model';

const DAY_MS = 24 * 60 * 60 * 1000;
const THREE_DAYS_MS = 3 * DAY_MS;
const WEEK_MS = 7 * DAY_MS;

export const remindOptionToMilliseconds = (
  due: number,
  remindOptId: TaskReminderOptionId,
): number | undefined => {
  switch (remindOptId) {
    case TaskReminderOptionId.AtStart: {
      return due;
    }
    case TaskReminderOptionId.m5: {
      // prettier-ignore
      return due - (5 * 60 * 1000);
    }
    case TaskReminderOptionId.m10: {
      // prettier-ignore
      return due - (10 * 60 * 1000);
    }
    case TaskReminderOptionId.m15: {
      // prettier-ignore
      return due - (15 * 60 * 1000);
    }
    case TaskReminderOptionId.m30: {
      // prettier-ignore
      return due - (30 * 60 * 1000);
    }
    case TaskReminderOptionId.h1: {
      // prettier-ignore
      return due - (60 * 60 * 1000);
    }
    // shortcut: fixed 24h days — a DST switch in between shifts the reminder by 1h
    case TaskReminderOptionId.d1: {
      return due - DAY_MS;
    }
    case TaskReminderOptionId.d3: {
      return due - THREE_DAYS_MS;
    }
    case TaskReminderOptionId.w1: {
      return due - WEEK_MS;
    }
  }
  return undefined;
};

export const millisecondsDiffToRemindOption = (
  due: number,
  remindAt?: number,
): TaskReminderOptionId => {
  if (typeof remindAt !== 'number') {
    return TaskReminderOptionId.DoNotRemind;
  }
  const diff: number = due - remindAt;
  const diffInMinutes = diff / (60 * 1000);
  const diffInDays = diff / DAY_MS;

  if (diffInDays >= 5) {
    return TaskReminderOptionId.w1;
  } else if (diffInDays >= 2) {
    return TaskReminderOptionId.d3;
  } else if (diffInDays >= 0.5) {
    return TaskReminderOptionId.d1;
  } else if (diffInMinutes >= 45) {
    return TaskReminderOptionId.h1;
  } else if (diffInMinutes >= 22.5) {
    return TaskReminderOptionId.m30;
  } else if (diffInMinutes >= 12.5) {
    return TaskReminderOptionId.m15;
  } else if (diffInMinutes >= 7.5) {
    return TaskReminderOptionId.m10;
  } else if (diffInMinutes >= 2.5) {
    return TaskReminderOptionId.m5;
  } else {
    // Also handles diff <= 0
    return TaskReminderOptionId.AtStart;
  }
};

// The time picker has no seconds, and saving takes a moment: picking the minute
// that is running still means "now" and must remind.
const PICKED_NOW_TOLERANCE_MS = 2 * 60 * 1000;

/**
 * `remindAt` for a time the user just picked or typed. Reminders fire as soon as
 * `remindAt` is in the past, so a time that has already passed gets none (#12434).
 * An upcoming time keeps its reminder even if the lead has already started.
 * Pass `pickedAt` when the time was picked earlier than now.
 */
export const getRemindAtForPickedTime = (
  due: number,
  remindOptId: TaskReminderOptionId,
  pickedAt: number = Date.now(),
): number | undefined =>
  due < pickedAt - PICKED_NOW_TOLERANCE_MS
    ? undefined
    : remindOptionToMilliseconds(due, remindOptId);

/**
 * `remindAt` for a task dropped on a time in the schedule. An existing reminder
 * moves along, keeping its option (e.g. 30 minutes before) like the planner; a
 * task scheduled without a reminder stays without one; a task new to scheduling
 * gets the default. A time that has already passed gets none.
 */
export const getRemindAtForDroppedTime = (
  task: Pick<Task, 'dueWithTime' | 'remindAt' | 'reminderId'>,
  due: number,
  defaultRemindOptId: TaskReminderOptionId,
): number | undefined => {
  const hasReminder = !!(task.remindAt ?? task.reminderId);
  if (!hasReminder) {
    return task.dueWithTime
      ? undefined
      : getRemindAtForPickedTime(due, defaultRemindOptId);
  }
  // Without a usable time there is no option to keep: remind at the dropped time.
  const remindOptId =
    task.dueWithTime && typeof task.remindAt === 'number'
      ? millisecondsDiffToRemindOption(task.dueWithTime, task.remindAt)
      : TaskReminderOptionId.AtStart;
  return getRemindAtForPickedTime(due, remindOptId);
};
