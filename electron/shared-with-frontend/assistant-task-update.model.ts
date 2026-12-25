// This renderer route only accepts requests marked as coming from MCP.
export const ASSISTANT_UPDATE_PATH = '/assistant/update';

// Task, project and tag ids are nanoids or other path-safe ids.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

export const ASSISTANT_TASK_STATUSES = ['open', 'done', 'wont-do'] as const;
export type AssistantTaskStatus = (typeof ASSISTANT_TASK_STATUSES)[number];

export interface AssistantTaskUpdate {
  id: string;
  priority?: 1 | 2 | 3 | null;
  status?: AssistantTaskStatus;
}

export const isAssistantTaskUpdate = (value: unknown): value is AssistantTaskUpdate => {
  if (!value || typeof value !== 'object') return false;
  const input = value as Record<string, unknown>;
  return (
    Object.keys(input).every((key) => ['id', 'priority', 'status'].includes(key)) &&
    typeof input.id === 'string' &&
    ID_PATTERN.test(input.id) &&
    (input.priority !== undefined || input.status !== undefined) &&
    (input.priority === undefined ||
      input.priority === null ||
      input.priority === 1 ||
      input.priority === 2 ||
      input.priority === 3) &&
    (input.status === undefined ||
      ASSISTANT_TASK_STATUSES.some((status) => input.status === status))
  );
};
