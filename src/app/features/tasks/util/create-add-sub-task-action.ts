import { untracked } from '@angular/core';
import { Store } from '@ngrx/store';
import { addSubTask } from '../store/task.actions';
import { selectTaskEntities } from '../store/task.selectors';
import { Task } from '../task.model';

/**
 * The `addSubTask` for a task that may already have subtasks. Other devices can
 * know that task by now, so one of them may delete its last subtask at the same
 * time: whether the new one takes over the parent's time and estimate is
 * decided here, from what the user sees, and not again on each replay (#12604).
 *
 * shortcut: what the deleting device tracks or estimates on the parent after the
 * delete is dropped there too, while other devices can keep it. Send the values
 * the parent had here along, and inherit only the rest, if that ever matters.
 */
export const createAddSubTaskAction = (
  store: Store,
  props: { task: Task; parentId: string; isIgnoreShortSyntax?: boolean },
): ReturnType<typeof addSubTask> => {
  const parent = untracked(store.selectSignal(selectTaskEntities))[props.parentId];
  return addSubTask({
    ...props,
    ...(parent?.subTaskIds.length ? { isIgnoreParentTimes: true } : {}),
  });
};
