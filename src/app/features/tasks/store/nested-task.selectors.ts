import { createSelector } from '@ngrx/store';
import { createNestIndexBuilder } from '../../../util/nested-task';
import { Task } from '../task.model';
import { selectTaskEntities } from './task.selectors';

/**
 * Display-only nesting of active tasks (see `util/nested-task.ts`). Rebuilt on
 * every task change; unchanged groups keep their identity, so rows outside the
 * changed group don't re-render.
 */
export const selectNestIndex = createSelector(
  selectTaskEntities,
  createNestIndexBuilder<Task>(),
);
