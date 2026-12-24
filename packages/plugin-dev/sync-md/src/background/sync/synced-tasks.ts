import { Project, Task } from '@super-productivity/plugin-api';

type ProjectLists = Pick<Project, 'id'> & Partial<Pick<Project, 'backlogTaskIds'>>;

/**
 * The project's tasks that belong in the file: all but the backlog. A task is in the
 * backlog if its parent is, or if the project lists it there, whatever `taskIds` says.
 */
export const getSyncedTasks = (allTasks: Task[], project: ProjectLists): Task[] => {
  const backlogIds = new Set(project.backlogTaskIds ?? []);
  return allTasks.filter(
    (task) => task.projectId === project.id && !backlogIds.has(task.parentId || task.id),
  );
};

/**
 * Top-level tasks in the order of the project's list, then all others. Those include
 * tasks missing from the list (possible after changes on two devices).
 */
export const orderTasks = (tasks: Task[], rootIds: string[] = []): Task[] => {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const listedTasks = new Set(
    rootIds.flatMap((id) => {
      const task = taskById.get(id);
      return task && !task.parentId ? [task] : [];
    }),
  );
  return [...listedTasks, ...tasks.filter((task) => !listedTasks.has(task))];
};

/** The tasks an export writes, in the order it writes them. */
export const readSyncedTasks = async (projectId: string): Promise<Task[]> => {
  const allTasks = await PluginAPI.getTasks();
  const projects = await PluginAPI.getAllProjects();
  const project = projects.find(({ id }) => id === projectId);
  if (!project) {
    // An export for a deleted project would remove all tasks from the user's file
    throw new Error(`Project ${projectId} not found`);
  }
  return orderTasks(getSyncedTasks(allTasks, project), project.taskIds);
};
