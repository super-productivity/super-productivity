import { Project, Task } from '@super-productivity/plugin-api';
import { getVisibleTasks } from './match-tasks';

interface LoadedProject {
  project: Project;
  /** The tasks that belong into the note. */
  tasks: Task[];
  /** The tasks in the backlog and their subtasks. */
  backlogIds: string[];
}

export const loadProject = async (projectId: string): Promise<LoadedProject> => {
  const allTasks = await PluginAPI.getTasks();
  const project = (await PluginAPI.getAllProjects()).find(({ id }) => id === projectId);
  if (!project) {
    throw new Error(`Project ${projectId} not found`);
  }
  const mainIds = new Set(project.backlogTaskIds);
  const backlogTasks = allTasks.filter(({ id, parentId }) => mainIds.has(parentId || id));
  return {
    project,
    tasks: getVisibleTasks(project, allTasks),
    backlogIds: backlogTasks.map(({ id }) => id),
  };
};
