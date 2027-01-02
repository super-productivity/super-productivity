import { LocalRestApiResponsePayload } from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { isValidDBDateStr } from '../../util/get-db-date-str';
import { isRecord } from '../../core/electron/local-rest-api-body';
import { createErrorResponse } from '../../core/electron/local-rest-api-response';
import { Task } from './task.model';

/** One day cannot hold more tracked time than this. */
export const MAX_TIME_SPENT_PER_DAY_MS = 24 * 60 * 60 * 1000;

/** Shared validation for adding time (POST) and setting a day's total (PUT). */
export const parseTimeSpentBody = (
  body: unknown,
  todayStr: string,
  method: 'POST' | 'PUT',
): { date: string; duration: number } | { code: string; error: string } => {
  if (!isRecord(body)) {
    return {
      code: 'INVALID_INPUT',
      error: 'Body must be a JSON object with date and duration',
    };
  }
  const unknownField = Object.keys(body).find((k) => k !== 'date' && k !== 'duration');
  if (unknownField) {
    return {
      code: 'UNSUPPORTED_FIELD',
      error: `${unknownField} is not supported — only date and duration`,
    };
  }
  const { date, duration } = body;
  if (typeof date !== 'string' || !isValidDBDateStr(date)) {
    return { code: 'INVALID_INPUT', error: 'date must be a valid YYYY-MM-DD date' };
  }
  // YYYY-MM-DD strings compare in calendar order.
  if (date > todayStr) {
    return { code: 'INVALID_INPUT', error: 'date must not be after today' };
  }
  if (
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    duration < (method === 'PUT' ? 0 : 1) ||
    duration > MAX_TIME_SPENT_PER_DAY_MS
  ) {
    const range = method === 'PUT' ? 'non-negative' : 'positive';
    return {
      code: 'INVALID_INPUT',
      error: `duration must be a ${range} integer of milliseconds, at most 24h`,
    };
  }
  return { date, duration };
};

/** Whether adding `duration` to `date` would put more than 24h on that day. */
export const exceedsTimeSpentPerDay = (
  timeSpentOnDay: Record<string, number> | undefined,
  { date, duration }: { date: string; duration: number },
): boolean => (timeSpentOnDay?.[date] || 0) + duration > MAX_TIME_SPENT_PER_DAY_MS;

/**
 * The day map after PUT sets `date` to `duration` (0 removes the day), or null
 * when that changes nothing.
 */
export const replaceTimeSpentOnDay = (
  timeSpentOnDay: Record<string, number> | undefined,
  { date, duration }: { date: string; duration: number },
): Record<string, number> | null => {
  const previous = timeSpentOnDay?.[date];
  if (duration === (previous ?? 0) && !(duration === 0 && previous !== undefined)) {
    return null;
  }
  const next = { ...timeSpentOnDay };
  if (duration === 0) {
    delete next[date];
  } else {
    next[date] = duration;
  }
  return next;
};

/**
 * `timeSpent` is the sum of `timeSpentOnDay` and is recalculated from it, so a
 * total written on its own wouldn't last. Task create and update reject a
 * `timeSpent` that differs from the current total (0 for a new task, when no
 * `task` is given) and point to the per-day routes instead. An unchanged value
 * is ignored, so GET→PATCH round trips keep working, as with a subtask's
 * unchanged `projectId`.
 *
 * While the task or one of its subtasks is tracked, its total grows every
 * second, so a value read a moment earlier is already below it. Any value up to
 * the current total is then taken as such an echo and ignored as well.
 */
export const isTimeSpentChange = (
  body: Record<string, unknown>,
  task?: Pick<Task, 'id' | 'timeSpent' | 'subTaskIds'>,
  currentTaskId?: string | null,
): boolean => {
  if (!Object.prototype.hasOwnProperty.call(body, 'timeSpent')) {
    return false;
  }
  const value = body.timeSpent;
  const total = task?.timeSpent ?? 0;
  const isTracked =
    !!task &&
    !!currentTaskId &&
    (task.id === currentTaskId || task.subTaskIds.includes(currentTaskId));
  if (isTracked && typeof value === 'number' && value >= 0 && value <= total) {
    return false;
  }
  return value !== total;
};

export const rejectTimeSpentField = (requestId: string): LocalRestApiResponsePayload =>
  createErrorResponse(
    requestId,
    400,
    'UNSUPPORTED_FIELD',
    'timeSpent cannot be set directly — add time to a day with POST /tasks/:id/time or replace it with PUT /tasks/:id/time',
  );
