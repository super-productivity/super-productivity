import { PluginCreateTaskData } from '@super-productivity/plugin-api';
import { TaskCopy } from '../../features/tasks/task.model';
import { INBOX_PROJECT } from '../../features/project/project.const';

/**
 * One mapping from PluginCreateTaskData to task defaults for main tasks and
 * subtasks: maintaining it twice is how `dueDay` came to be honoured for main
 * tasks and silently dropped for subtasks.
 */
export const toPluginTaskDefaults = (
  taskData: PluginCreateTaskData,
  defaultProjectId: string | false | null | undefined,
): Partial<TaskCopy> => ({
  ...(taskData.id ? { id: taskData.id } : {}),
  // Without a project the task goes to the one that is open. Devices creating the
  // same task must agree on it, or syncing lists that task in two projects.
  projectId:
    taskData.projectId ||
    (taskData.id ? defaultProjectId || INBOX_PROJECT.id : undefined),
  tagIds: taskData.tagIds || [],
  notes: taskData.notes || '',
  timeEstimate: taskData.timeEstimate || 0,
  isDone: taskData.isDone || false,
  // The dueDay key must always be present, even when undefined:
  // createNewTaskWithDefaults only auto-assigns today's date while
  // `'dueDay' in additional` is false, and a task created through the API
  // must not inherit a due date from whichever view the user happened to be
  // on. Matches TaskService.addSubTaskTo().
  dueDay: taskData.dueDay ?? undefined,
});
