import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { SnackService } from '../../core/snack/snack.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { T } from '../../t.const';
import { getDisplayedMove, getIndentTarget, IndentRefusal } from '../../util/nested-task';
import { selectNestIndex } from './store/nested-task.selectors';
import { moveSubTask } from './store/task.actions';
import { selectTaskEntities } from './store/task.selectors';
import { HideSubTasksMode } from './task.model';
import { TaskService } from './task.service';

const INDENT_REFUSAL_MSG: Record<IndentRefusal, string> = {
  TOP_LEVEL: T.F.TASK.S.INDENT_TOP_LEVEL,
  FIRST: T.F.TASK.S.INDENT_FIRST,
  DEPTH: T.F.TASK.S.INDENT_DEPTH,
};

/**
 * Display-only third task level: one shared subscription to the nest index,
 * so task rows and lists read signals instead of each subscribing to the
 * store (hot path), plus the user actions that write the nest link. Each
 * action is one existing op on one task, so released clients apply it as-is.
 */
@Injectable({ providedIn: 'root' })
export class NestedTaskService {
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _snackService = inject(SnackService);
  private readonly _index = toSignal(this._store.select(selectNestIndex), {
    requireSync: true,
  });
  private readonly _entities = this._store.selectSignal(selectTaskEntities);

  /** Nested children per middle task id, in display order. */
  readonly childrenById = computed(() => this._index().childrenById);
  /** Middle task id per nested child id. */
  readonly targetById = computed(() => this._index().targetById);

  /** Stored subtask order of `parentId`, read on demand (e.g. on drop). */
  getStoredSubTaskIds(parentId: string): readonly string[] {
    return this._entities()[parentId]?.subTaskIds ?? [];
  }

  /** Whether an indent of `taskId` would nest it (menus show the item only then). */
  canIndent(taskId: string): boolean {
    const entities = this._entities();
    const task = entities[taskId];
    return !!task && 'targetId' in getIndentTarget(task, entities);
  }

  /** Nests `taskId` under the level-2 row above it, or says why it can't. */
  indent(taskId: string): boolean {
    const entities = this._entities();
    const task = entities[taskId];
    if (!task) {
      return false;
    }
    const result = getIndentTarget(task, entities);
    if ('refusal' in result) {
      this._snackService.open({
        type: 'CUSTOM',
        ico: 'info',
        msg: INDENT_REFUSAL_MSG[result.refusal],
      });
      return false;
    }
    this._dispatchLink(taskId, result.targetId);
    // Keep the indented task visible: it now renders inside the target's group.
    if (entities[result.targetId]?._hideSubTasksMode === HideSubTasksMode.HideAll) {
      this._taskService.showSubTasks(result.targetId);
    }
    return true;
  }

  /** Turns a nested child back into a level-2 row at its stored position. */
  outdent(taskId: string): boolean {
    if (!this.targetById()[taskId]) {
      this._snackService.open({
        type: 'CUSTOM',
        ico: 'info',
        msg: T.F.TASK.S.OUTDENT_NOT_NESTED,
      });
      return false;
    }
    this._dispatchLink(taskId, null);
    return true;
  }

  /**
   * Moves a subtask among its displayed neighbours. False leaves the move to
   * the stored-order path, which families without nesting keep using.
   */
  moveInDisplay(taskId: string, isUp: boolean, isBacklog: boolean): boolean {
    const move = getDisplayedMove(taskId, isUp, this._entities());
    if (!move) {
      return false;
    }
    if (move.kind === 'moveParent') {
      const moveParent = isUp ? this._taskService.moveUp : this._taskService.moveDown;
      moveParent.call(this._taskService, move.parentId, undefined, isBacklog);
    } else {
      this._store.dispatch(
        moveSubTask({
          taskId: move.taskId,
          srcTaskId: move.parentId,
          targetTaskId: move.parentId,
          afterTaskId: move.afterTaskId,
        }),
      );
    }
    return true;
  }

  private _dispatchLink(taskId: string, nestedUnderId: string | null): void {
    this._store.dispatch(
      TaskSharedActions.updateTask({ task: { id: taskId, changes: { nestedUnderId } } }),
    );
  }
}
