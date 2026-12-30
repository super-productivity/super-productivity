import { WorkContext, WorkContextType } from '../../work-context/work-context.model';
import { Dictionary, EntityState } from '@ngrx/entity';
import { Task } from '../../tasks/task.model';
import { calcTotalTimeSpent } from '../../tasks/util/calc-total-time-spent';
import { sumSubTaskTimeLeft } from '../../tasks/util/sum-sub-task-time-left';
import { TODAY_TAG } from '../../tag/tag.const';
import { resolveDisplayTagIds } from '../../tasks/util/resolve-display-tag-ids.util';
import { WorklogContextTask } from '../worklog.model';
import { getTimeWithoutSubtasks } from './get-time-without-subtasks';

export const getCompleteStateForWorkContext = (
  workContext: Pick<WorkContext, 'id' | 'type'>,
  taskState: EntityState<Task>,
  archive: EntityState<Task>,
): {
  completeStateForWorkContext: EntityState<WorklogContextTask>;
  nonArchiveTaskIds: string[];
} => {
  const wid = workContext.id;

  if (wid === TODAY_TAG.id) {
    return {
      completeStateForWorkContext: {
        ids: [...(taskState.ids as string[]), ...(archive.ids as string[])],
        entities: {
          ...archive.entities,
          ...taskState.entities,
        },
      },
      nonArchiveTaskIds: taskState.ids as string[],
    };
  }

  const unarchivedIds: string[] =
    workContext.type === WorkContextType.TAG
      ? _filterIdsForTag(taskState, wid)
      : _filterIdsForProject(taskState, wid);

  const archivedIdsForTag: string[] =
    workContext.type === WorkContextType.TAG
      ? _filterIdsForTag(archive, wid)
      : _filterIdsForProject(archive, wid);

  const unarchivedEntities = _limitStateToIds(taskState, unarchivedIds);
  const archivedEntities = _limitStateToIds(archive, archivedIdsForTag);
  const entities: Dictionary<WorklogContextTask> = {
    ...unarchivedEntities,
    ...archivedEntities,
  };

  if (workContext.type === WorkContextType.TAG) {
    // Exclude the time of children with different tags from the parent row.
    for (const parent of Object.values(entities)) {
      if (!parent?.subTaskIds.some((id) => !entities[id])) continue;
      const visible = parent.subTaskIds
        .map((id) => entities[id])
        .filter((child): child is Task => !!child);
      const timeSpentOnDay = getTimeWithoutSubtasks(parent, (id) =>
        entities[id] ? undefined : (taskState.entities[id] ?? archive.entities[id]),
      );
      entities[parent.id] = {
        ...parent,
        unfilteredTask: parent,
        // History and export count a task directly when it has no visible children.
        subTaskIds: visible.map((task) => task.id),
        timeSpentOnDay,
        timeSpent: calcTotalTimeSpent(timeSpentOnDay),
        timeEstimate: sumSubTaskTimeLeft(visible),
      };
    }
  }

  return {
    completeStateForWorkContext: {
      ids: [...unarchivedIds, ...archivedIdsForTag],
      entities,
    },
    nonArchiveTaskIds: unarchivedIds,
  };
};

const _filterIdsForProject = (
  state: EntityState<Task>,
  workContextId: string,
): string[] =>
  (state.ids as string[]).filter((id) => {
    const t = state.entities[id];
    if (!t) return false;
    if (t.parentId) {
      const parent = state.entities[t.parentId];
      return parent ? parent.projectId === workContextId : t.projectId === workContextId;
    }
    return t.projectId === workContextId;
  });

const _filterIdsForTag = (state: EntityState<Task>, workContextId: string): string[] =>
  (state.ids as string[]).filter((id) => {
    const t = state.entities[id];
    if (!t) return false;
    const parent = t.parentId ? state.entities[t.parentId] : undefined;
    return resolveDisplayTagIds(t, parent).includes(workContextId);
  });

const _limitStateToIds = (
  stateIn: EntityState<Task>,
  ids: string[],
): Dictionary<Task> => {
  const newState: any = {};
  ids.forEach((id) => {
    newState[id] = stateIn.entities[id];
  });
  return newState;

  // NOTE: this might be prettier, but is much much much much slower
  // return ids.reduce((acc, id) => ({
  //   ...acc,
  //   [id]: stateIn.entities[id]
  // }), {});
};
