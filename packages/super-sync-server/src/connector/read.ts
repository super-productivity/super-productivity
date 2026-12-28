import { AssistantEntry as Entry } from '@sp/sync-core';
import { Seen, ToolError, View } from './view';

const SUMMARY = [
  'id',
  'title',
  'isDone',
  'projectId',
  'tagIds',
  'parentId',
  'subTaskIds',
  'dueDay',
  'dueWithTime',
  'deadlineDay',
  'deadlineWithTime',
  'timeEstimate',
  'timeSpent',
  'priority',
  'repeatCfgId',
  'fixed',
];
const toTaskSummary = (task: Entry): Entry =>
  Object.fromEntries(
    SUMMARY.filter((f) => task[f] !== undefined && task[f] !== null).map((f) => [
      f,
      task[f],
    ]),
  );

/** The tools that only read. */
export const readFrom = (tool: string, args: Entry, view: View): Entry => {
  const flags = (t: Seen): Entry => ({
    ...(t.isWaiting ? { isWaiting: true } : {}),
    ...(t.isNotAddedYet ? { isNotAddedYet: true } : {}),
    ...(t.isArchived ? { isArchived: true } : {}),
  });
  if (tool === 'get_tasks')
    return {
      tasks: (args['ids'] as string[]).map((id) => {
        const task = view.tasks.get(id) ?? view.archived.get(id);
        if (view.goingAway.has(id))
          throw new ToolError(
            `TASK_NOT_FOUND: ${id} is going to be deleted by a waiting request`,
          );
        if (!task) throw new ToolError(`TASK_NOT_FOUND: ${id}`);
        return { ...task, others: undefined };
      }),
    };
  if (tool === 'list_projects_and_tags')
    return {
      projects: [...view.projects.values()].filter((p) => !p['isArchived']),
      tags: [...view.tags.values()],
    };
  if (tool === 'notes') return { notes: [...view.notes.values()] };
  if (tool === 'repeating_tasks') return { repeating: [...view.repeating.values()] };

  const { query, projectId, tagId, includeDone, source } = args;
  const hidden = new Set(
    [...view.projects.values()].filter((p) => p['isArchived']).map((p) => p['id']),
  );
  let list: Seen[] = [
    ...(source === 'archived'
      ? []
      : [...view.tasks.values()].filter(
          (t) => source === 'all' || !hidden.has(t['projectId']),
        )),
    ...(source === 'archived' || source === 'all' ? view.archived.values() : []),
  ];
  if (query) {
    const q = (query as string).toLowerCase();
    list = list.filter((t) => ((t['title'] as string) ?? '').toLowerCase().includes(q));
  }
  if (projectId) list = list.filter((t) => t['projectId'] === projectId);
  if (tagId === 'TODAY') list = list.filter((t) => view.isToday(t));
  else if (tagId)
    list = list.filter((t) => (t['tagIds'] as string[])?.includes(tagId as string));
  if (!includeDone && source !== 'archived') list = list.filter((t) => !t['isDone']);
  const from = Number(args['offset'] ?? 0);
  return {
    ...(view.goingAway.size ? { waitingToBeDeleted: [...view.goingAway] } : {}),
    total: list.length,
    tasks: list
      .slice(from, from + Number(args['limit'] ?? 100))
      .map((t) => ({ ...toTaskSummary(t), ...flags(t) })),
  };
};
