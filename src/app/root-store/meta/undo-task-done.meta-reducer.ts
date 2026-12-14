import { Action, ActionReducer } from '@ngrx/store';
import { RootState } from '../root-state';
import { TaskSharedActions } from './task-shared.actions';
import { TASK_FEATURE_NAME } from '../../features/tasks/store/task.reducer';
import { PersistentAction } from '../../op-log/core/persistent-action.interface';

/**
 * Local `updateTask` actions that genuinely transitioned a task's `isDone`
 * from `false` to `true`. Keyed by action instance (`WeakSet`, so nothing is
 * retained) rather than mutating the action, keeping NgRx actions serializable
 * and leaving the op-log / sync wire untouched.
 */
const newlyCompletedActions = new WeakSet<Action>();

/**
 * Maps an auto-completed parent `updateTask` action (dispatched by
 * `TaskInternalEffects.onAllSubTasksDone$`) to the triggering subtask ID so
 * clicking Undo on the parent snackbar restores both tasks.
 */
const autoCompletedTriggerSubTaskIds = new WeakMap<Action, string>();

export const wasTaskNewlyCompleted = (action: Action): boolean =>
  newlyCompletedActions.has(action);

export const markTaskNewlyCompletedForTest = (action: Action): void => {
  newlyCompletedActions.add(action);
};

export const markAutoCompletedParentAction = (
  parentAction: Action,
  triggerSubTaskId: string,
): void => {
  autoCompletedTriggerSubTaskIds.set(parentAction, triggerSubTaskId);
};

export const getAutoCompletedTriggerSubTaskId = (action: Action): string | undefined =>
  autoCompletedTriggerSubTaskIds.get(action);

/**
 * Meta-reducer that records when a local `updateTask` action transitions a
 * task from `isDone: false` to `isDone: true`. Because reducers run before
 * effects, `TaskUiEffects.taskDoneSnack$` cannot tell a real completion from
 * a redundant `updateTask({ isDone: true })` on an already-done task without
 * checking pre-reducer state here.
 */
export const undoTaskDoneMetaReducer = (
  reducer: ActionReducer<any, any>,
): ActionReducer<any, any> => {
  return (state: RootState, action: Action) => {
    if (action.type === TaskSharedActions.updateTask.type) {
      if ((action as PersistentAction).meta?.isRemote) {
        return reducer(state, action);
      }
      const { task } = action as ReturnType<typeof TaskSharedActions.updateTask>;
      const prevTask =
        task.changes.isDone === true
          ? state?.[TASK_FEATURE_NAME]?.entities?.[task.id as string]
          : undefined;
      const isFalseToTrue = !!prevTask && !prevTask.isDone;
      const nextState = reducer(state, action);
      if (isFalseToTrue) {
        newlyCompletedActions.add(action);
      }
      return nextState;
    }
    return reducer(state, action);
  };
};
