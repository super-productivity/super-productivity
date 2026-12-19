import { Action } from '@ngrx/store';
import {
  getAutoCompletedTriggerSubTaskId,
  markAutoCompletedParentAction,
  undoTaskDoneMetaReducer,
  wasTaskNewlyCompleted,
} from './undo-task-done.meta-reducer';
import { TaskSharedActions } from './task-shared.actions';
import { TASK_FEATURE_NAME } from '../../features/tasks/store/task.reducer';
import { RootState } from '../root-state';
import { Task } from '../../features/tasks/task.model';

describe('undoTaskDoneMetaReducer', () => {
  const passThrough = (state: RootState, _action: Action): RootState => state;
  const metaReducer = undoTaskDoneMetaReducer(passThrough);

  const createState = (entities: Record<string, Partial<Task>>): RootState =>
    ({
      [TASK_FEATURE_NAME]: {
        ids: Object.keys(entities),
        entities,
      },
    }) as unknown as RootState;

  it('marks a local updateTask action when isDone transitions from false to true', () => {
    const state = createState({ t1: { id: 't1', isDone: false } });
    const action = TaskSharedActions.updateTask({
      task: { id: 't1', changes: { isDone: true } },
    });

    metaReducer(state, action);

    expect(wasTaskNewlyCompleted(action)).toBeTrue();
  });

  it('does NOT mark a redundant updateTask when task is already done', () => {
    const state = createState({ t1: { id: 't1', isDone: true } });
    const action = TaskSharedActions.updateTask({
      task: { id: 't1', changes: { isDone: true, title: 'Edited' } },
    });

    metaReducer(state, action);

    expect(wasTaskNewlyCompleted(action)).toBeFalse();
  });

  it('does NOT mark an updateTask with isDone: false or without isDone', () => {
    const state = createState({ t1: { id: 't1', isDone: false } });
    const undoneAction = TaskSharedActions.updateTask({
      task: { id: 't1', changes: { isDone: false } },
    });
    const titleAction = TaskSharedActions.updateTask({
      task: { id: 't1', changes: { title: 'Renamed' } },
    });

    metaReducer(state, undoneAction);
    metaReducer(state, titleAction);

    expect(wasTaskNewlyCompleted(undoneAction)).toBeFalse();
    expect(wasTaskNewlyCompleted(titleAction)).toBeFalse();
  });

  it('does NOT mark a remote updateTask action', () => {
    const state = createState({ t1: { id: 't1', isDone: false } });
    const baseAction = TaskSharedActions.updateTask({
      task: { id: 't1', changes: { isDone: true } },
    });
    const remoteAction = {
      ...baseAction,
      meta: { ...baseAction.meta, isRemote: true },
    };

    metaReducer(state, remoteAction);

    expect(wasTaskNewlyCompleted(remoteAction)).toBeFalse();
  });

  it('does NOT mark an updateTask when the task entity does not exist', () => {
    const state = createState({});
    const action = TaskSharedActions.updateTask({
      task: { id: 'missing', changes: { isDone: true } },
    });

    metaReducer(state, action);

    expect(wasTaskNewlyCompleted(action)).toBeFalse();
  });

  it('tracks the triggering subtask ID for an auto-completed parent action', () => {
    const parentAction = TaskSharedActions.updateTask({
      task: { id: 'parent1', changes: { isDone: true } },
    });

    expect(getAutoCompletedTriggerSubTaskId(parentAction)).toBeUndefined();

    markAutoCompletedParentAction(parentAction, 'sub2');

    expect(getAutoCompletedTriggerSubTaskId(parentAction)).toBe('sub2');
  });
});
