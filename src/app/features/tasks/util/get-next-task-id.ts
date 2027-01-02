import { IN_PROGRESS_TAG } from '../../tag/tag.const';
import { mapSubTasksToTask } from '../store/task.selectors';
import { isLaterTodayEntryUpcoming } from './later-today-window';
import { Task, TaskState } from '../task.model';

/**
 * The app-wide "next task" order, shared so every consumer stays in sync
 * (tracking start without a selection, `isAutoStartNextTask` in
 * task-internal.effects, focus mode's suggestion): with `oldCurrentId`, the
 * next undone sibling sub-task first, then today-list order after (and then
 * before) it; without, the last tracked task, else the first undone task in
 * list order preferring the IN_PROGRESS tag. Sub-tasks are flattened into
 * the list.
 */
export const getNextTaskId = (
  taskState: TaskState,
  todaysTaskIds: readonly string[],
  oldCurrentId?: string,
): string | null => {
  let nextId: string | null = null;
  const { entities } = taskState;

  // A parent can list a subtask that a later part of a plugin batch creates
  const filterUndoneNotCurrent = (id: string): boolean =>
    !!entities[id] && !entities[id].isDone && id !== oldCurrentId;
  const flattenToSelectable = (arr: readonly string[]): string[] =>
    arr.reduce((acc: string[], next: string) => {
      return (entities[next] as Task).subTaskIds.length > 0
        ? acc.concat((entities[next] as Task).subTaskIds)
        : acc.concat(next);
    }, []);

  if (oldCurrentId) {
    const oldCurTask = entities[oldCurrentId];
    if (oldCurTask && oldCurTask.parentId) {
      (entities[oldCurTask.parentId] as Task).subTaskIds.some((id) => {
        return filterUndoneNotCurrent(id)
          ? (nextId = id) && true // assign !!!
          : false;
      });
    }

    if (!nextId) {
      const oldCurIndex = todaysTaskIds.indexOf(oldCurrentId);
      const mainTasksBefore = todaysTaskIds.slice(0, oldCurIndex);
      const mainTasksAfter = todaysTaskIds.slice(oldCurIndex + 1);
      const selectableBefore = flattenToSelectable(mainTasksBefore);
      const selectableAfter = flattenToSelectable(mainTasksAfter);
      nextId =
        selectableAfter.find(filterUndoneNotCurrent) ||
        selectableBefore.reverse().find(filterUndoneNotCurrent) ||
        null;
      nextId = Array.isArray(nextId) ? nextId[0] : nextId;
    }
  } else {
    const lastTask = taskState.lastCurrentTaskId && entities[taskState.lastCurrentTaskId];
    const isLastSelectable =
      taskState.lastCurrentTaskId &&
      lastTask &&
      !lastTask.isDone &&
      !lastTask.subTaskIds.length;
    if (isLastSelectable) {
      nextId = taskState.lastCurrentTaskId;
    } else {
      const selectableIds = flattenToSelectable(todaysTaskIds);
      const isInProgress = (id: string): boolean => {
        const task = entities[id];
        if (!task) {
          return false;
        }
        if (task.tagIds?.includes(IN_PROGRESS_TAG.id)) {
          return true;
        }
        const parent = task.parentId ? entities[task.parentId] : undefined;
        return (
          !!parent && !parent.isDone && !!parent.tagIds?.includes(IN_PROGRESS_TAG.id)
        );
      };
      nextId =
        selectableIds.find((id) => filterUndoneNotCurrent(id) && isInProgress(id)) ??
        selectableIds.find(filterUndoneNotCurrent) ??
        null;
    }
  }

  return nextId;
};

/**
 * The next task with "Later Today" demotion: an upcoming appointment keeps its
 * place in the Today list but is only picked when nothing else is left to
 * track now. A task tagged IN_PROGRESS (or a parent of one) stays a candidate.
 * Outside the Today context the plain order applies.
 */
export const getNextTaskIdNowFirst = (
  taskState: TaskState,
  todaysTaskIds: readonly string[],
  opts: {
    isTodayContext: boolean;
    now: number;
    endOfTodayTime: number;
    oldCurrentId?: string;
  },
): string | null => {
  const { isTodayContext, now, endOfTodayTime } = opts;

  if (!isTodayContext) {
    return getNextTaskId(taskState, todaysTaskIds, opts.oldCurrentId);
  }

  const isInProgress = (task: Task): boolean =>
    !task.isDone && task.tagIds.includes(IN_PROGRESS_TAG.id);
  const isNowCandidate = (task: Task | null): boolean => {
    const entry = mapSubTasksToTask(task, taskState);
    return (
      !entry ||
      isInProgress(entry) ||
      entry.subTasks.some(isInProgress) ||
      !isLaterTodayEntryUpcoming(entry, now, endOfTodayTime)
    );
  };
  const nowTaskIds = todaysTaskIds.filter(
    (id) => id === opts.oldCurrentId || isNowCandidate(taskState.entities[id] ?? null),
  );

  // The last-task shortcut bypasses list filtering. Suppress it for the first
  // pass when it points to an upcoming entry; the fallback can still pick it.
  const lastTask = taskState.lastCurrentTaskId
    ? taskState.entities[taskState.lastCurrentTaskId]
    : undefined;
  const lastEntryTask = lastTask?.parentId
    ? (taskState.entities[lastTask.parentId] ?? lastTask)
    : lastTask;
  const nowTaskState =
    lastEntryTask && !isNowCandidate(lastEntryTask)
      ? { ...taskState, lastCurrentTaskId: null }
      : taskState;

  return (
    getNextTaskId(nowTaskState, nowTaskIds, opts.oldCurrentId) ??
    getNextTaskId(taskState, todaysTaskIds, opts.oldCurrentId)
  );
};
