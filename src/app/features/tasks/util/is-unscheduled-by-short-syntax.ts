import { Task } from '../task.model';

/**
 * Whether the `taskChanges` of an `applyShortSyntax` action come from "@none". A
 * typed date sets `dueWithTime` or, for other syntax, leaves it out.
 */
export const isUnscheduledByShortSyntax = (taskChanges: Partial<Task>): boolean =>
  taskChanges.dueWithTime === null;
