import { Action } from '@ngrx/store';

/**
 * Marks the day-change dispatches of `planTasksForToday`, so time blocking can
 * tell them from the user's own "Add to Today" (only the latter writes to the
 * calendar). Kept beside the action, not in its payload: the payload is
 * persisted in the op log and synced.
 */
const automaticDayPlanActions = new WeakSet<Action>();

export const markAutomaticDayPlanAction = <T extends Action>(action: T): T => {
  automaticDayPlanActions.add(action);
  return action;
};

export const isAutomaticDayPlanAction = (action: Action): boolean =>
  automaticDayPlanActions.has(action);
