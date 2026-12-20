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

  /** Whether an indent of `taskId` would nest it (menus show the item only then). */
  canIndent(taskId: string): boolean {
    const result = this._getIndentTarget(taskId);
    return !!result && 'targetId' in result;
  }

  /** Whether a subtask may go under `taskId`. Says why if it may not. */
  checkCanAddUnder(taskId: string): boolean {
    if (!this.targetById()[taskId]) {
      return true;
    }
    this._showInfo(INDENT_REFUSAL_MSG.DEPTH);
    return false;
  }

  /** Nests `taskId` under the level-2 row above it, or says why it can't. */
  indent(taskId: string, isInDetailPanel: boolean): void {
    const result = this._getIndentTarget(taskId);
    if (!result) {
      return;
    }
    if ('refusal' in result) {
      this._showInfo(INDENT_REFUSAL_MSG[result.refusal]);
      return;
    }
    this._refocusRow(taskId, isInDetailPanel);
    this._dispatchLink(taskId, result.targetId);
    // Keep the indented task visible: it now renders inside the target's group.
    if (
      this._entities()[result.targetId]?._hideSubTasksMode === HideSubTasksMode.HideAll
    ) {
      this._taskService.showSubTasks(result.targetId);
    }
  }

  /** Turns a nested child back into a level-2 row at its stored position. */
  outdent(taskId: string, isInDetailPanel: boolean): void {
    if (!this.targetById()[taskId]) {
      this._showInfo(T.F.TASK.S.OUTDENT_NOT_NESTED);
      return;
    }
    this._refocusRow(taskId, isInDetailPanel);
    this._dispatchLink(taskId, null);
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
    if (move.kind === 'moveShownUnder') {
      const id = move.shownUnderId;
      // A middle task shown on its own (Today without its parent) moves in that
      // list, not among its hidden siblings.
      if (this._isShownInSubTaskList(id)) {
        return this.moveInDisplay(id, isUp, isBacklog);
      }
      const moveInList = isUp ? this._taskService.moveUp : this._taskService.moveDown;
      moveInList.call(this._taskService, id, undefined, isBacklog);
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

  /** Whether the stored parent lists `ids` in this order already. */
  isStoredOrder(parentId: string, ids: readonly string[]): boolean {
    const listed = new Set(ids);
    const stored = this._entities()[parentId]?.subTaskIds.filter((id) => listed.has(id));
    return !!stored && stored.join() === ids.join();
  }

  /**
   * Shows `taskId` under `nestedUnderId`, or flat for null. Compares with the stored
   * link, not with where the task shows: a move to another parent leaves the link
   * inert, and it would count again once its middle task follows there.
   */
  setNestTarget(taskId: string, nestedUnderId: string | null): void {
    if ((this._entities()[taskId]?.nestedUnderId ?? null) !== nestedUnderId) {
      this._dispatchLink(taskId, nestedUnderId);
    }
  }

  private _getIndentTarget(taskId: string): ReturnType<typeof getIndentTarget> {
    const entities = this._entities();
    const task = entities[taskId];
    const parent = task?.parentId ? entities[task.parentId] : undefined;
    // A collapsed family shows only its tracked subtask, so no row to nest under.
    if (parent?._hideSubTasksMode === HideSubTasksMode.HideAll) {
      return { refusal: 'FIRST' };
    }
    const isHideDone = parent?._hideSubTasksMode === HideSubTasksMode.HideDone;
    return task ? getIndentTarget(task, entities, isHideDone) : null;
  }

  private _isShownInSubTaskList(taskId: string): boolean {
    return !!document.getElementById('t-' + taskId)?.parentElement?.closest('.sub-tasks');
  }

  private _showInfo(msg: string): void {
    this._snackService.open({ type: 'CUSTOM', ico: 'info', msg });
  }

  private _dispatchLink(taskId: string, nestedUnderId: string | null): void {
    this._store.dispatch(
      TaskSharedActions.updateTask({ task: { id: taskId, changes: { nestedUnderId } } }),
    );
  }

  /**
   * An indent or outdent re-renders the row in another list (a new component),
   * so focus the new one, in the same container (main list or detail panel).
   * The old row has the same id and stays in the DOM while it animates out.
   */
  private _refocusRow(taskId: string, isInDetailPanel: boolean): void {
    const getRows = (): HTMLElement[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>('#t-' + CSS.escape(taskId)),
      ).filter((el) => !!el.closest('task-detail-panel') === isInDetailPanel);
    const before = getRows();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const rows = getRows();
        (rows.find((row) => !before.includes(row)) ?? rows[0])?.focus();
      }),
    );
  }
}
