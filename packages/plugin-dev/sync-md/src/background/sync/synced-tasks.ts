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
