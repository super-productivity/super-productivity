import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { SnackService } from '../../core/snack/snack.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { T } from '../../t.const';
import {
  canHoldNested,
  DisplayedMove,
  getDisplayedMove,
  getIndentTarget,
  IndentRefusal,
  isHiddenAsDone,
} from '../../util/nested-task';
import { selectNestIndex } from './store/nested-task.selectors';
import { moveSubTask } from './store/task.actions';
import { selectTaskEntities } from './store/task.selectors';
import { SubTaskVisibilityService } from './sub-task-visibility.service';
import { HideSubTasksMode, Task } from './task.model';
import { TaskService } from './task.service';
import { ViewTaskListRegistry } from './view-task-list-registry.service';
import { ViewTaskListHost } from './view-task-list.token';

const INDENT_REFUSAL_MSG: Record<IndentRefusal, string> = {
  FIRST: T.F.TASK.S.INDENT_FIRST,
  DEPTH: T.F.TASK.S.INDENT_DEPTH,
};

const toTaskId = (row: HTMLElement): string => row.id.replace('t-', '');

const isInSubTaskList = (row: HTMLElement | null): boolean =>
  !!row?.parentElement?.closest('.sub-tasks');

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
  private readonly _subTaskVisibility = inject(SubTaskVisibilityService);
  private readonly _snackService = inject(SnackService);
  private readonly _viewTaskListRegistry = inject(ViewTaskListRegistry);
  private readonly _index = toSignal(this._store.select(selectNestIndex), {
    requireSync: true,
  });
  private readonly _entities = this._store.selectSignal(selectTaskEntities);

  /** Nested children per middle task id, in display order. */
  readonly childrenById = computed(() => this._index().childrenById);
  /** Middle task id per nested child id. */
  readonly targetById = computed(() => this._index().targetById);

  /**
   * Whether an indent of `taskId` would nest it (menus show the item only then).
   * `origin` is the element the action comes from, here and below: the same task
   * can be listed in the main list and in the detail panel.
   */
  canIndent(taskId: string, origin: HTMLElement): boolean {
    const result = this._getIndentTarget(taskId, origin);
    return !!result && 'targetId' in result;
  }

  /** Whether a subtask may go under `taskId`. */
  canAddUnder(taskId: string): boolean {
    return canHoldNested(taskId, this._entities());
  }

  /** Like canAddUnder(), but says why if it may not. */
  checkCanAddUnder(taskId: string): boolean {
    if (this.canAddUnder(taskId)) {
      return true;
    }
    this._showInfo(INDENT_REFUSAL_MSG.DEPTH);
    return false;
  }

  /** Opens the group of a middle task, so a row that joins it is visible. */
  expandGroup(middleId: string): void {
    if (this._modeOf(this._entities()[middleId]) === HideSubTasksMode.HideAll) {
      this._taskService.showSubTasks(middleId);
    }
  }

  /** Nests `taskId` under the level-2 row above it, or says why it can't. */
  indent(taskId: string, origin: HTMLElement): void {
    const result = this._getIndentTarget(taskId, origin);
    if (!result) {
      return;
    }
    if ('refusal' in result) {
      this._showInfo(INDENT_REFUSAL_MSG[result.refusal]);
      return;
    }
    this._refocusRow(taskId, origin);
    this._dispatchLink(taskId, result.targetId);
    this.expandGroup(result.targetId);
  }

  /** Turns a nested child back into a level-2 row at its stored position. */
  outdent(taskId: string, origin: HTMLElement): void {
    if (!this.targetById()[taskId]) {
      this._showInfo(T.F.TASK.S.OUTDENT_NOT_NESTED);
      return;
    }
    this._refocusRow(taskId, origin);
    this._dispatchLink(taskId, null);
  }

  /**
   * Moves a subtask among its displayed neighbours. Null leaves the move to the
   * stored-order path. `view` is the view column the row is in, if any.
   * LEFT_SECTION: the family moved to another section, which focuses it.
   */
  moveInDisplay(
    taskId: string,
    direction: 'up' | 'down',
    where: { origin: HTMLElement; isBacklog: boolean; view: ViewTaskListHost | null },
  ): 'MOVED' | 'LEFT_SECTION' | null {
    const isUp = direction === 'up';
    const isHidden = (id: string): boolean => this._isHiddenInFamily(id);
    // A collapsed list shows only the tracked row. It moves the task it actually
    // sits under, which can be the main task even for a nested child.
    const holder = where.origin.parentElement?.closest<HTMLElement>('task');
    const holderId = holder && toTaskId(holder);
    const entities = this._entities();
    const move: DisplayedMove | null =
      holderId && this._modeOf(entities[holderId]) === HideSubTasksMode.HideAll
        ? { kind: 'moveShownUnder', shownUnderId: holderId }
        : getDisplayedMove(taskId, { isUp, isHidden }, entities);
    if (!move) {
      return null;
    }
    if (move.kind === 'moveShownUnder') {
      const id = move.shownUnderId;
      // A middle task shown on its own (Today without its parent) moves in that
      // list, not among its hidden siblings.
      const row = holder ?? document.getElementById('t-' + id);
      if (row && isInSubTaskList(row)) {
        return this.moveInDisplay(id, direction, { ...where, origin: row });
      }
      // In a view the work context is still the list that was open before.
      const view = where.view ?? this._viewTaskListRegistry.hostForRow(id);
      if (view) {
        return view.moveRow(id, direction) ? 'LEFT_SECTION' : 'MOVED';
      }
      const moveInList = isUp ? this._taskService.moveUp : this._taskService.moveDown;
      moveInList.call(this._taskService, id, undefined, where.isBacklog, row);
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
    return 'MOVED';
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

  private _getIndentTarget(
    taskId: string,
    origin: HTMLElement,
  ): ReturnType<typeof getIndentTarget> {
    const entities = this._entities();
    const task = entities[taskId];
    if (!task) {
      return null;
    }
    // Only what the list shows is "above": Today can list a subtask on its own or in
    // another order, and "hide done" can hide the one before it. A row it hides
    // stays in the DOM while it fades out.
    const row =
      origin.closest<HTMLElement>('task') ?? document.getElementById('t-' + taskId);
    const rows = Array.from(
      row?.closest('task-list')?.querySelectorAll<HTMLElement>('task') ?? [],
    );
    const idsAbove = (row ? rows.slice(0, rows.indexOf(row)) : [])
      .filter((el) => !isInSubTaskList(el) || !this._isHiddenInFamily(toTaskId(el)))
      .map(toTaskId);
    return getIndentTarget(task, entities, idsAbove);
  }

  /** Whether "hide done" leaves `taskId` out of the subtask list it belongs to. */
  private _isHiddenInFamily(taskId: string): boolean {
    const entities = this._entities();
    const task = entities[taskId];
    const holderId = this.targetById()[taskId] ?? task?.parentId;
    return (
      !!task &&
      !!holderId &&
      this._modeOf(entities[holderId]) === HideSubTasksMode.HideDone &&
      isHiddenAsDone(task, this.childrenById()[taskId])
    );
  }

  private _modeOf(task: Task | undefined): HideSubTasksMode | undefined {
    return task && this._subTaskVisibility.modeOf(task);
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
  private _refocusRow(taskId: string, origin: HTMLElement): void {
    const isInPanel = (el: HTMLElement): boolean => !!el.closest('task-detail-panel');
    const isFromPanel = isInPanel(origin);
    const getRows = (): HTMLElement[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>('#t-' + CSS.escape(taskId)),
      ).filter((el) => isInPanel(el) === isFromPanel);
    const before = getRows();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const rows = getRows();
        (rows.find((row) => !before.includes(row)) ?? rows[0])?.focus();
      }),
    );
  }
}
