import { Action } from '@ngrx/store';
import {
  mapTasksToArchiveFormat,
  sanitizeTasksForArchiving,
} from '../features/archive/archive.service';
import { compressArchive } from '../features/archive/store/archive.actions';
import { flattenTasks } from '../features/tasks/store/task.selectors';
import type { AppStateSnapshot } from '../op-log/core/types/backup.types';
import { loadAllData } from '../root-store/meta/load-all-data.action';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { Adapter, Entity } from './core/flatten';
import { LiveState } from './field-sync.db';

export type Archives = Pick<AppStateSnapshot, 'archiveYoung' | 'archiveOld'>;

/**
 * Archived tasks are not in the store, so two of its states do not show what a command did
 * to them. This says which ones it is about, and what they are like afterwards.
 */
export interface ArchivePart {
  /** Archived tasks whose rows are needed first. */
  needs: readonly string[] | 'all';
  /** Those of `needs` that are still archived afterwards, and the ones that are now. */
  after(before: Adapter): Adapter;
  /** The whole archive was written anew: this is what it says now. */
  whole?: Archives | 'on disk';
  /** Nobody asked for it, or it changes nothing a person would see. */
  isAutomatic?: boolean;
}

export const adapterOf = (entities: Entity[]): Adapter => ({
  ids: entities.map(({ id }) => id),
  entities: Object.fromEntries(entities.map((e) => [e.id, e])),
});

/**
 * An old command to archive a task brings the task as it was then. Done again later, it is
 * about the task as it is now.
 */
export const withoutOldContent = <A extends Action>(action: A, now: LiveState): A => {
  const { type, tasks } = action as A & { tasks?: (Entity & { subTasks?: Entity[] })[] };
  if (type !== TaskSharedActions.moveToArchive.type || !tasks) return action;
  const { entities } = now.task as unknown as Adapter;
  const current = <E extends Entity>(task: E): E => ({ ...task, ...entities[task.id] });
  return {
    ...action,
    tasks: tasks.map((task) => ({
      ...current(task),
      ...(task.subTasks ? { subTasks: task.subTasks.map(current) } : {}),
    })),
  };
};

const isOf = <T extends Action>(
  creator: { type: string } & ((...args: never[]) => T),
  action: Action,
): action is T => action.type === creator.type;

export const archivePartOf = (
  action: Action,
  before: LiveState,
): ArchivePart | undefined => {
  if (isOf(TaskSharedActions.moveToArchive, action)) {
    const tasks = flattenTasks(sanitizeTasksForArchiving(action.tasks, 'field sync'));
    const archived = mapTasksToArchiveFormat(tasks, Date.now(), 'field sync');
    return {
      needs: [],
      after: () => adapterOf(archived as unknown as Entity[]),
    };
  }
  if (isOf(TaskSharedActions.restoreTask, action))
    return {
      needs: [action.task.id, ...(action.task.subTaskIds ?? [])],
      after: () => adapterOf([]),
    };
  if (isOf(compressArchive, action))
    return {
      needs: 'all',
      after: (all) => all,
      whole: 'on disk',
      isAutomatic: true,
    };
  if (isOf(loadAllData, action))
    return {
      needs: 'all',
      after: (all) => all,
      whole: action.appDataComplete as unknown as Archives,
    };

  const { entities } = before.task as unknown as Adapter;
  const updates = isOf(TaskSharedActions.updateTask, action)
    ? [action.task]
    : isOf(TaskSharedActions.updateTasks, action)
      ? action.tasks
      : [];
  const changes = new Map(
    updates.filter(({ id }) => !entities[id]).map((u) => [u.id as string, u.changes]),
  );
  if (changes.size)
    return {
      needs: [...changes.keys()],
      after: ({ ids, entities: was }) =>
        adapterOf(ids.map((id) => ({ ...was[id]!, ...changes.get(id) }))),
    };
  const deleted = isOf(TaskSharedActions.deleteTasks, action)
    ? action.taskIds.filter((id) => !entities[id])
    : [];
  return deleted.length ? { needs: deleted, after: () => adapterOf([]) } : undefined;
};
