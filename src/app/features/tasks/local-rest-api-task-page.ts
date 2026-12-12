import {
  ASSISTANT_TASK_SUMMARY_FIELDS,
  MAX_ASSISTANT_LIST_LIMIT,
} from '../../../../electron/shared-with-frontend/assistant-access.model';
import { getTaskPriority } from './task-priority.const';
import { isWontDoTask } from './util/is-wont-do-task';
import { Task } from './task.model';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../core/electron/local-rest-api-response';
import { LocalRestApiResponsePayload } from '../../../../electron/shared-with-frontend/local-rest-api.model';

export const getQueryParam = (
  query: Record<string, string | string[]>,
  key: string,
): string | undefined => {
  const value = query[key];
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[0] : value;
};

export const toAssistantTaskSummary = (task: Task): Record<string, unknown> => {
  const fields = {
    ...task,
    priority: getTaskPriority(task.priority),
    status: task.isDone ? (isWontDoTask(task) ? 'wont-do' : 'done') : 'open',
  };
  return Object.fromEntries(
    ASSISTANT_TASK_SUMMARY_FIELDS.map((field) => [field, fields[field]]),
  );
};

const taskCreated = (task: Task): number =>
  Number.isFinite(task.created) ? task.created : 0;

const compareTaskId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const toAssistantTaskPage = (
  requestId: string,
  filtered: readonly Task[],
  query: Record<string, string | string[]>,
): LocalRestApiResponsePayload => {
  const limit = Number(getQueryParam(query, 'limit'));
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ASSISTANT_LIST_LIMIT) {
    return createErrorResponse(requestId, 400, 'INVALID_INPUT', 'Invalid list limit');
  }
  const afterId = getQueryParam(query, 'afterId');
  if (afterId !== undefined) {
    const afterCreated = Number(getQueryParam(query, 'afterCreated'));
    if (!Number.isFinite(afterCreated)) {
      return createErrorResponse(requestId, 400, 'INVALID_INPUT', 'Invalid task cursor');
    }
    filtered = filtered.filter(
      (task) => (taskCreated(task) - afterCreated || compareTaskId(task.id, afterId)) > 0,
    );
  }
  const sorted = [...filtered].sort(
    (a, b) => taskCreated(a) - taskCreated(b) || compareTaskId(a.id, b.id),
  );
  const tasksOnPage = sorted.slice(0, limit).map((task) => ({
    ...toAssistantTaskSummary(task),
    created: taskCreated(task),
  }));
  return createSuccessResponse(requestId, 200, {
    tasks: tasksOnPage,
    hasMore: sorted.length > limit,
  });
};
