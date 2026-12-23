// HELPER
// ------
import {
  Task,
  TaskCopy,
  TaskState,
  TaskWithSubTasks,
  TimeSpentOnDay,
} from '../task.model';
import { calcTotalTimeSpent } from '../util/calc-total-time-spent';
import { taskAdapter } from './task.adapter';
import { filterOutId } from '../../../util/filter-out-id';
import { Update } from '@ngrx/entity';
import { TaskLog } from '../../../core/log';
import { devError } from '../../../util/dev-error';
import { sumSubTaskTimeLeft } from '../util/sum-sub-task-time-left';

export const getTaskById = (taskId: string, state: TaskState): Task => {
  if (!state.entities[taskId]) {
    throw new Error('Task not found: ' + taskId);
  } else {
    return state.entities[taskId] as Task;
  }
};

// SHARED REDUCER ACTIONS
// ----------------------
export const reCalcTimesForParentIfParent = (
  parentId: string,
  state: TaskState,
): TaskState => {
  const stateWithTimeEstimate = reCalcTimeEstimateForParentIfParent(parentId, state);
  return reCalcTimeSpentForParentIfParent(parentId, stateWithTimeEstimate);
};

export const reCalcTimeSpentForParentIfParent = (
  parentId: string,
  state: TaskState,
): TaskState => {
  if (parentId) {
    const parentTask = state.entities[parentId];
    if (!parentTask) {
      TaskLog.err(
        `Parent task ${parentId} not found in reCalcTimeSpentForParentIfParent`,
      );
      return state;
    }

    const subTasks = parentTask.subTaskIds
      .map((id) => state.entities[id])
      .filter((task): task is Task => !!task);

    const timeSpentOnDayParent: { [key: string]: number } = {};

    subTasks.forEach((subTask: Task) => {
      if (subTask.timeSpentOnDay) {
        Object.keys(subTask.timeSpentOnDay).forEach((strDate) => {
          if (subTask.timeSpentOnDay[strDate]) {
            if (!timeSpentOnDayParent[strDate]) {
              timeSpentOnDayParent[strDate] = 0;
            }
            timeSpentOnDayParent[strDate] += subTask.timeSpentOnDay[strDate];
          }
        });
      }
    });
    return taskAdapter.updateOne(
      {
        id: parentId,
        changes: {
          timeSpentOnDay: timeSpentOnDayParent,
          timeSpent: calcTotalTimeSpent(timeSpentOnDayParent),
        },
      },
      state,
    );
  } else {
    return state;
  }
};

const getSubTaskTimeOnDay = (parentId: string, state: TaskState): TimeSpentOnDay =>
  reCalcTimeSpentForParentIfParent(parentId, state).entities[parentId]?.timeSpentOnDay ??
  {};

/**
 * Moves a parent's time from the subtask sum in `before` to the sum in `after`.
 * A stored total above the old sum is never lowered: it holds time tracked on
 * the parent itself or left there by its last subtask, or the parent's own LWW
 * row arrived first and already counts this one. Adding the difference on top
 * would count that time twice.
 */
export const moveParentTimeWithSubTasks = (
  parentId: string,
  before: TaskState,
  after: TaskState,
): TaskState => {
  const stored = after.entities[parentId]?.timeSpentOnDay ?? {};
  const oldSum = getSubTaskTimeOnDay(parentId, before);
  const newSum = getSubTaskTimeOnDay(parentId, after);
  const timeSpentOnDay: Record<string, number> = {};
  for (const day of new Set([...Object.keys(stored), ...Object.keys(newSum)])) {
    const isAbove = (stored[day] ?? 0) > (oldSum[day] ?? 0);
    const total = Math.max(newSum[day] ?? 0, isAbove ? stored[day] : 0);
    if (total > 0) timeSpentOnDay[day] = total;
  }
  const changes = { timeSpentOnDay, timeSpent: calcTotalTimeSpent(timeSpentOnDay) };
  return taskAdapter.updateOne({ id: parentId, changes }, after);
};

export const reCalcTimeEstimateForParentIfParent = (
  parentId: string,
  state: TaskState,
  upd?: Update<TaskCopy>,
): TaskState => {
  const parentTask = state.entities[parentId];
  if (!parentTask) {
    TaskLog.err(
      `Parent task ${parentId} not found in reCalcTimeEstimateForParentIfParent`,
    );
    return state;
  }

  const subTasks = parentTask.subTaskIds
    .map((id) => {
      const task = state.entities[id];
      if (!task) return null;
      // we do this since we also need to consider the done value of the update
      return upd && upd.id === id ? { ...task, ...upd.changes } : task;
    })
    .filter((task): task is Task => !!task);
  // TaskLog.log(
  //   subTasks.reduce((acc: number, st: Task) => {
  //     TaskLog.log(
  //       (st.isDone ? 0 : Math.max(0, st.timeEstimate - st.timeSpent)) / 60 / 1000,
  //     );
  //
  //     return acc + (st.isDone ? 0 : Math.max(0, st.timeEstimate - st.timeSpent));
  //   }, 0) /
  //     60 /
  //     1000,
  // );

  return taskAdapter.updateOne(
    {
      id: parentId,
      changes: {
        timeEstimate: sumSubTaskTimeLeft(subTasks),
      },
    },
    state,
  );
};

export const updateDoneOnForTask = (upd: Update<Task>, state: TaskState): TaskState => {
  const task = state.entities[upd.id] as Task;
  const isToDone = upd.changes.isDone === true;
  const isToUnDone = upd.changes.isDone === false;
  if (isToDone || isToUnDone) {
    // Completion records ONLY `doneOn`. It never synthesizes a `dueDay`: that
    // stays a pure planning field. Any existing schedule is left untouched, and
    // the Today "Done" list is driven by `isDone`/`doneOn`, not `dueDay`.
    const doneOn =
      typeof upd.changes.doneOn === 'number' ? upd.changes.doneOn : Date.now();
    const changes = {
      ...(isToDone ? { doneOn } : {}),
      ...(isToUnDone ? { doneOn: undefined } : {}),
    };
    return taskAdapter.updateOne(
      {
        id: task.id,
        changes,
      },
      state,
    );
  } else {
    return state;
  }
};

export const updateStartDateForRepeatableTask = (
  upd: Update<Task>,
  state: TaskState,
): TaskState => {
  const task = state.entities[upd.id] as Task;
  const isToDone = upd.changes.isDone === true;
  const isToUnDone = upd.changes.isDone === false;

  if (isToDone || isToUnDone) {
    const changes = {
      ...(isToDone ? { doneOn: Date.now(), dueDay: undefined } : {}),
      ...(isToUnDone ? { doneOn: undefined } : {}),
    };
    return taskAdapter.updateOne(
      {
        id: task.id,
        changes,
      },
      state,
    );
  } else {
    return state;
  }
};

/**
 * Incrementally updates parent's timeSpentOnDay based on delta from subtask change.
 * Much faster than full recalculation when only one day changed.
 */
const updateParentTimeSpentIncremental = (
  parentId: string,
  oldTimeSpentOnDay: TimeSpentOnDay | undefined,
  newTimeSpentOnDay: TimeSpentOnDay,
  state: TaskState,
): TaskState => {
  const parent = state.entities[parentId];
  if (!parent) return state;

  // Find what days changed and by how much
  const allDays = new Set([
    ...Object.keys(oldTimeSpentOnDay || {}),
    ...Object.keys(newTimeSpentOnDay),
  ]);

  let totalDelta = 0;
  const parentTimeSpentOnDay = { ...parent.timeSpentOnDay };

  for (const day of allDays) {
    const oldVal = oldTimeSpentOnDay?.[day] || 0;
    const newVal = newTimeSpentOnDay[day] || 0;
    const delta = newVal - oldVal;

    if (delta !== 0) {
      totalDelta += delta;
      const currentParentVal = parentTimeSpentOnDay[day] || 0;
      const newParentVal = currentParentVal + delta;

      if (newParentVal > 0) {
        parentTimeSpentOnDay[day] = newParentVal;
      } else {
        delete parentTimeSpentOnDay[day];
      }
    }
  }

  return taskAdapter.updateOne(
    {
      id: parentId,
      changes: {
        timeSpentOnDay: parentTimeSpentOnDay,
        timeSpent: parent.timeSpent + totalDelta,
      },
    },
    state,
  );
};

export const updateTimeSpentForTask = (
  id: string,
  newTimeSpentOnDay: TimeSpentOnDay,
  state: TaskState,
): TaskState => {
  if (!newTimeSpentOnDay) {
    return state;
  }

  const task = getTaskById(id, state);
  const oldTimeSpentOnDay = task.timeSpentOnDay;
  const timeSpent = calcTotalTimeSpent(newTimeSpentOnDay);

  const stateAfterUpdate = taskAdapter.updateOne(
    {
      id,
      changes: {
        timeSpentOnDay: newTimeSpentOnDay,
        timeSpent,
      },
    },
    state,
  );

  // Use incremental update for parent instead of full recalculation
  return task.parentId
    ? updateParentTimeSpentIncremental(
        task.parentId,
        oldTimeSpentOnDay,
        newTimeSpentOnDay,
        stateAfterUpdate,
      )
    : stateAfterUpdate;
};

export const updateTimeEstimateForTask = (
  upd: Update<TaskCopy>,
  newEstimate: number | null = null,
  state: TaskState,
): TaskState => {
  if (typeof newEstimate === 'number' || 'isDone' in upd.changes) {
    const task = getTaskById(upd.id as string, state);
    const stateAfterUpdate =
      typeof newEstimate === 'number'
        ? taskAdapter.updateOne(
            {
              id: upd.id as string,
              changes: {
                timeEstimate: newEstimate,
              },
            },
            state,
          )
        : state;
    return task.parentId
      ? reCalcTimeEstimateForParentIfParent(task.parentId, stateAfterUpdate, upd)
      : stateAfterUpdate;
  }
  return state;
};

export const deleteTaskHelper = (
  state: TaskState,
  taskToDelete: TaskWithSubTasks | Task,
  isCopyTimesAfterLast = true,
): TaskState => {
  // #9946: without this, an id-less task makes the `parentId === taskToDelete.id`
  // subtask lookup below match every top-level task (whose parentId is also
  // undefined) and delete the entire list. Deleting nothing is the safe outcome.
  if (!taskToDelete.id) {
    devError('[deleteTaskHelper] Refusing to delete a task without an id');
    return state;
  }

  let stateCopy: TaskState = taskAdapter.removeOne(taskToDelete.id, state);

  let currentTaskId =
    state.currentTaskId === taskToDelete.id ? null : state.currentTaskId;

  // PARENT TASK side effects
  // also delete from parent task if any
  if (taskToDelete.parentId) {
    stateCopy = removeTaskFromParentSideEffects(
      stateCopy,
      taskToDelete,
      isCopyTimesAfterLast,
    );
  }

  // SUB TASK side effects
  // also delete all sub tasks if any
  const payloadSubTaskIds = taskToDelete.subTaskIds || [];

  // DEFENSIVE FIX: Also check state for subtasks not in subTaskIds.
  // This handles race conditions where subtasks were added but parent's
  // subTaskIds wasn't synced before a SYNC_IMPORT + moveToArchive.
  // See: https://github.com/johannesjo/super-productivity/issues/XXXX
  const stateSubTaskIds = (state.ids as string[]).filter(
    (id) => state.entities[id]?.parentId === taskToDelete.id,
  );

  // Find orphans: subtasks in state but NOT in payload's subTaskIds
  const orphanSubTaskIds = stateSubTaskIds.filter(
    (id) => !payloadSubTaskIds.includes(id),
  );

  // Log devError if we found orphan subtasks - this indicates an upstream bug
  if (orphanSubTaskIds.length > 0) {
    devError(
      `[deleteTaskHelper] Found ${orphanSubTaskIds.length} orphan subtask(s) not in parent's subTaskIds. ` +
        `Parent: ${taskToDelete.id}, Orphans: ${orphanSubTaskIds.join(', ')}. ` +
        `This indicates a sync race condition - subtasks added but parent.subTaskIds not updated before archive.`,
    );
  }

  // Combine both lists to ensure all subtasks are removed
  const allSubTaskIds = [...new Set([...payloadSubTaskIds, ...stateSubTaskIds])];

  if (allSubTaskIds.length > 0) {
    stateCopy = taskAdapter.removeMany(allSubTaskIds, stateCopy);
    // unset current if one of them is the current task
    currentTaskId =
      !!currentTaskId && allSubTaskIds.includes(currentTaskId) ? null : currentTaskId;
  }

  return {
    ...stateCopy,
    currentTaskId,
  };
};

export const removeTaskFromParentSideEffects = (
  state: TaskState,
  taskToRemove: Task,
  isCopyTimesAfterLast: boolean = false,
): TaskState => {
  const parentId: string = taskToRemove.parentId as string;
  const parentTask = state.entities[parentId] as Task;

  if (!parentTask) {
    TaskLog.err(`Parent task ${parentId} not found in removeTaskFromParentSideEffects`);
    return state;
  }

  const isWasLastSubTask = parentTask.subTaskIds.length === 1;

  let newState = taskAdapter.updateOne(
    {
      id: parentId,
      changes: {
        subTaskIds: parentTask.subTaskIds.filter(filterOutId(taskToRemove.id)),

        // copy over sub task time stuff if it was the last sub task
        ...(isWasLastSubTask && isCopyTimesAfterLast
          ? {
              timeSpentOnDay: taskToRemove.timeSpentOnDay,
              timeEstimate: taskToRemove.timeEstimate,
            }
          : {}),
      },
    },
    state,
  );
  // also update time spent for parent if it was not copied over from sub task
  if (!isWasLastSubTask || !isCopyTimesAfterLast) {
    newState = reCalcTimeSpentForParentIfParent(parentId, newState);
    newState = reCalcTimeEstimateForParentIfParent(parentId, newState);
  }
  return newState;
};
