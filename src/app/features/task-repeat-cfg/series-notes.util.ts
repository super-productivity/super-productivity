import { setAllChecklistItemsChecked } from '../markdown-checklist/checklist-operations';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { Task } from '../tasks/task.model';
import { TaskRepeatCfg } from './task-repeat-cfg.model';

type Notes = string | null | undefined;

// What the checklist button adds, before anything is typed.
const EMPTY_CHECKLIST_ITEM_RE = /^\s*- \[[ xX]?\]\s*$/;

/** Notes as a series keeps them: a new copy starts with nothing ticked. */
export const toSeriesNotes = (notes: Notes): string =>
  setAllChecklistItemsChecked(notes ?? '', false)
    .split('\n')
    .filter((line) => !EMPTY_CHECKLIST_ITEM_RE.test(line))
    .join('\n')
    .trim();

/**
 * Brings the open copies of a series along when its notes change. A copy whose
 * notes were edited or ticked keeps them, and so do completed copies.
 */
export const getNotesUpdatesForOpenCopies = (
  cfg: Pick<TaskRepeatCfg, 'id' | 'notes'>,
  tasks: readonly (Task | undefined)[],
  newNotes: Notes,
): ReturnType<typeof TaskSharedActions.updateTask>[] => {
  const before = (cfg.notes ?? '').trim();
  const notes = newNotes ?? '';
  return tasks
    .filter(
      (task): task is Task =>
        !!task &&
        task.repeatCfgId === cfg.id &&
        !task.parentId &&
        !task.isDone &&
        (task.notes ?? '').trim() === before &&
        (task.notes ?? '') !== notes,
    )
    .map((task) =>
      TaskSharedActions.updateTask({ task: { id: task.id, changes: { notes } } }),
    );
};
