import { Action } from '@ngrx/store';

/**
 * Marks what the app writes by itself, or on the side of what a person asked for, such as
 * the day's repeating tasks. Only the field sync trial reads it
 * (docs/plans/2026-12-26-field-sync-trial.md, rule 1): such a write must never beat a
 * person's. Kept beside the action, because the payload is saved and synced.
 */
const automaticActions = new WeakSet<Action>();
let depth = 0;

export const markAutomatic = <T extends Action>(action: T): T => {
  automaticActions.add(action);
  return action;
};

/** For code that dispatches somewhere further down. Not for anything asynchronous. */
export const automatically = <T>(run: () => T): T => {
  depth++;
  try {
    return run();
  } finally {
    depth--;
  }
};

export const isAutomatic = (action: Action): boolean =>
  depth > 0 || automaticActions.has(action);
