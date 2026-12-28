import { Project } from '@super-productivity/plugin-api';

/**
 * The project's parent tasks as they are listed in the file: regular ones, then the backlog.
 *
 * Up to v20.4 a batch update could leave a task in both lists; it is listed once.
 */
export const getProjectTaskOrder = (project: Project | undefined): string[] => [
  ...new Set([...(project?.taskIds ?? []), ...(project?.backlogTaskIds ?? [])]),
];
