import { Action } from '@ngrx/store';

/**
 * Marks dispatches that aren't the user's own, but share their action type with
 * one that is, so time blocking doesn't write to the calendar for them: the
 * day-change `planTasksForToday` and the default estimate of a new task. Kept
 * beside the action, not in its payload: the payload is persisted in the op log
 * and synced.
 */
const automaticActions = new WeakSet<Action>();

export const markAutomaticAction = <T extends Action>(action: T): T => {
  automaticActions.add(action);
  return action;
};

export const isAutomaticAction = (action: Action): boolean =>
  automaticActions.has(action);
