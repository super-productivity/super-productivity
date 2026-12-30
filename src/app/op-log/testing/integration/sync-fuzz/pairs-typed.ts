import { Action } from '@ngrx/store';
import { updateMetric } from '../../../../features/metric/store/metric.actions';
import {
  setSimpleCounterCounterForDate,
  setSimpleCounterCounterToday,
  updateSimpleCounter,
} from '../../../../features/simple-counter/store/simple-counter.actions';
import { SimpleCounterType } from '../../../../features/simple-counter/simple-counter.model';
import { roundTimeSpentForDay } from '../../../../features/tasks/store/task.actions';
import { updateWorkContextData } from '../../../../features/time-tracking/store/time-tracking.actions';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import type { PairRoot } from './pairs-acts';

const isOf = <T extends Action>(
  creator: { type: string } & ((...args: never[]) => T),
  action: Action,
): action is T => action.type === creator.type;

/**
 * Where a person typed a number in, as the facts of `pairs-view.ts` name it. The judge must
 * not take that from field sync, or both would be wrong together.
 */
export const typedIn = (action: Action, before: PairRoot): string[] => {
  const tasks = (updates: { id: unknown; changes: object }[]): string[] =>
    updates.flatMap(({ id, changes }) =>
      'timeSpentOnDay' in changes ? [`Task ${id}`] : [],
    );
  if (isOf(TaskSharedActions.updateTask, action)) return tasks([action.task]);
  if (isOf(TaskSharedActions.updateTasks, action)) return tasks(action.tasks);
  if (isOf(TaskSharedActions.applyShortSyntax, action))
    return tasks([{ id: action.task.id, changes: action.taskChanges }]);
  if (isOf(roundTimeSpentForDay, action)) return action.taskIds.map((id) => `Task ${id}`);
  if (
    isOf(setSimpleCounterCounterToday, action) ||
    isOf(setSimpleCounterCounterForDate, action)
  ) {
    // A stopwatch sends its new total, but nobody typed it.
    const type = before.simpleCounter.entities[action.id]?.type;
    return action.increaseBy === undefined && type !== SimpleCounterType.StopWatch
      ? [`Habit ${action.id}`]
      : [];
  }
  if (isOf(updateSimpleCounter, action))
    return 'countOnDay' in action.simpleCounter.changes
      ? [`Habit ${action.simpleCounter.id}`]
      : [];
  if (isOf(updateMetric, action))
    return 'focusSessions' in action.metric.changes
      ? [`Evaluation ${action.metric.id}`]
      : [];
  if (isOf(updateWorkContextData, action))
    return Object.keys(action.updates).map(
      (edge) =>
        `Work ${action.ctx.type.toLowerCase()} ${action.ctx.id} ${action.date}.${edge}`,
    );
  return [];
};
