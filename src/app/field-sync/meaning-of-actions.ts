import { isAutomatic } from '../util/automatic-action';
import { Action } from '@ngrx/store';
import { isAutomaticDayPlanAction } from '../features/calendar-integration/time-block/automatic-day-plan-actions';
import {
  archiveProject,
  completeProject,
} from '../features/project/store/project.actions';
import {
  addSimpleCounter,
  setSimpleCounterCounterForDate,
} from '../features/simple-counter/store/simple-counter.actions';
import {
  removeTimeSpent,
  roundTimeSpentForDay,
} from '../features/tasks/store/task.actions';
import { Meaning, NamedWrite } from './core/capture';

/**
 * What two app states cannot show about a change: which fields the command means, also if
 * it wrote the value that was already there, whether a number was counted or typed in, and
 * whether a person did it at all.
 */
export const meaningOf = (action: Action): Meaning => ({
  isAutomatic:
    isAutomaticDayPlanAction(action) ||
    isAutomatic(action) ||
    !!(action as { isExampleTask?: boolean }).isExampleTask,
  writes: namedWrites(action),
  notes: notesOn(action),
});

/** Example tasks of a new install, see `_untouchedExamples` in the engine. */
const notesOn = (action: Action): Meaning['notes'] => {
  const { task, isExampleTask } = action as Action & {
    task?: { id: string };
    isExampleTask?: boolean;
  };
  return isExampleTask && task
    ? new Map([[`task:${task.id}`, { example: true }]])
    : undefined;
};

const UPDATES = [
  ['task', 'task'],
  ['project', 'project'],
  ['tag', 'tag'],
  ['note', 'note'],
  ['simpleCounter', 'habit'],
  ['taskRepeatCfg', 'repeat'],
  ['section', 'section'],
  ['issueProvider', 'provider'],
] as const;

const namedWrites = (action: Action): NamedWrite[] => {
  const a = action as unknown as Record<string, unknown>;
  const { type } = action;
  const id = (a['taskId'] ?? a['id'] ?? (a['task'] as { id: string })?.id) as string;
  // Becoming a subtask or a main task also drops the plan or copies tags.
  if (/convertTo(Sub|Main)Task/i.test(type))
    return [{ entity: `task:${id}`, field: 'parentId', isOnly: true }];
  if (type === removeTimeSpent.type)
    return [{ entity: `task:${id}`, field: 'timeSpentOnDay', number: 'add' }];
  // Rounding says what the day shall be, so doing it on two devices rounds once.
  if (type === roundTimeSpentForDay.type)
    return (a['taskIds'] as string[]).map((task) => ({
      entity: `task:${task}`,
      field: 'timeSpentOnDay',
      number: 'set',
    }));
  // A tap says by how much (#12927): only a typed number replaces what others did.
  if (type === setSimpleCounterCounterForDate.type && !a['increaseBy'])
    return [{ entity: `habit:${id}`, field: 'countOnDay', number: 'set' }];
  // A plugin names its habit itself, so two devices can create the same one, each with what
  // it found. That is not counted twice.
  if (type === addSimpleCounter.type) {
    const { simpleCounter } = action as unknown as { simpleCounter: { id: string } };
    return [{ entity: `habit:${simpleCounter.id}`, field: 'countOnDay', number: 'set' }];
  }
  if (type === archiveProject.type)
    return [{ entity: `project:${id}`, field: 'isArchived' }];
  if (type === completeProject.type)
    return ['isArchived', 'isDone'].map((field) => ({ entity: `project:${id}`, field }));
  for (const [key, row] of UPDATES) {
    const update = a[key] as { id: string; changes?: object } | undefined;
    if (update?.changes)
      return Object.keys(update.changes).map((field) => ({
        entity: `${row}:${update.id}`,
        field,
        ...(field === 'timeSpentOnDay' || field === 'countOnDay'
          ? { number: 'set' as const }
          : {}),
      }));
  }
  const due = (task: string): NamedWrite[] => [
    { entity: `task:${task}`, field: 'dueDay' },
  ];
  if (/planTasksForToday/i.test(type)) return (a['taskIds'] as string[]).flatMap(due);
  if (/Schedule|Plan Task/i.test(type) && id) return due(id);
  return [];
};
