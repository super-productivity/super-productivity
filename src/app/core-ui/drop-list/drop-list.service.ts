import { Injectable, signal } from '@angular/core';
import { CdkDropList } from '@angular/cdk/drag-drop';
import { BehaviorSubject, merge, of, Subject, timer } from 'rxjs';
import { map, startWith, switchMap } from 'rxjs/operators';
import { applyListPositionPatch } from './list-position-patch';
import { applyMidpointSortPatch } from './midpoint-sort-patch';

export interface DragPointer {
  x: number;
  y: number;
}

export interface FirstSubtaskDragSession {
  sourceId: string;
  startX: number;
}

export interface FirstSubtaskHover {
  row: HTMLElement;
  parentId: string;
  parentTitle: string;
  x: number;
  y: number;
  rowX: number;
  rowY: number;
  rowWidth: number;
  rowHeight: number;
  targetListId: string;
}

/** The subtask list under the drag pointer. */
export interface PointerSubTaskList {
  listModelId: string;
  /** Over a row (or the pad above the first one), not the pad below the last. */
  isOverRow: boolean;
  isEmpty?: boolean;
  /** For a nested list: the stored subtask list whose row contains it. */
  enclosingListModelId?: string;
}

@Injectable({
  providedIn: 'root',
})
export class DropListService {
  // Coalesce burst register/unregister calls (e.g. dozens of sections
  // mounting in one CD pass) into a single downstream emission via a
  // microtask flush. `cdkDropListConnectedTo` rebuilds its sibling
  // graph per emission, so without this every list mount would be
  // O(L²) total.
  readonly dropLists = new BehaviorSubject<CdkDropList[]>([]);

  readonly firstSubtaskDrag = signal<FirstSubtaskDragSession | null>(null);
  readonly firstSubtaskHover = signal<FirstSubtaskHover | null>(null);
  firstSubtaskHit: {
    session: FirstSubtaskDragSession;
    event: MouseEvent | TouchEvent;
    parentId: string;
  } | null = null;

  blockAniTrigger$ = new Subject<void>();
  isBlockAniAfterDrop$ = this.blockAniTrigger$.pipe(
    switchMap(() => merge(of(true), timer(1200).pipe(map(() => false)))),
    startWith(false),
  );

  private _list: CdkDropList[] = [];
  private _flushScheduled = false;
  private _activeDragPointer: DragPointer | null = null;
  private _isMarkingDropTargets = false;
  private _pointerHit: {
    x: number;
    y: number;
    result: PointerSubTaskList | null;
  } | null = null;

  activeDragPointer(): DragPointer | null {
    return this._activeDragPointer;
  }

  setActiveDragPointer(pointer: DragPointer | null): void {
    this._activeDragPointer = pointer;
    if (!pointer) {
      this._pointerHit = null;
    }
  }

  /**
   * Memoises a sub-task-list hit-test for one pointer position. During a drag
   * CDK consults several connected lists' `enterPredicate`s per pointer move,
   * each running the same `document.elementFromPoint` for the identical coords.
   * The single-entry cache is keyed by coords (a moved pointer simply misses) and
   * collapses those to a single hit-test. It is cleared before each of CDK's
   * lookups, as auto-scroll moves the lists under a stationary pointer
   * (`registerDropList()`), and when the drag ends (`setActiveDragPointer(null)`).
   */
  hitTestPointerSubTaskList(
    x: number,
    y: number,
    compute: () => PointerSubTaskList | null,
  ): PointerSubTaskList | null {
    if (this._pointerHit && this._pointerHit.x === x && this._pointerHit.y === y) {
      return this._pointerHit.result;
    }
    const result = compute();
    this._pointerHit = { x, y, result };
    return result;
  }

  /**
   * True only for the microtask in which CDK marks the drop targets of a drag.
   *
   * CDK marks a connected drop-list as receiving (our dashed outline) only when
   * its `enterPredicate` passes at drag start or right after the item changed
   * lists (`_startReceiving`). The top-level DONE/UNDONE lists and the subtask
   * lists accept a subtask only where the pointer is (so in-list sorting keeps
   * working), and at both moments it is over a single list.
   *
   * This flag opens a one-microtask window at those moments during which all these
   * lists accept the drag, so they show as drop targets; the pointer guard then
   * resumes until the next one.
   */
  isMarkingDropTargets(): boolean {
    return this._isMarkingDropTargets;
  }

  startMarkingDropTargets(): void {
    this._isMarkingDropTargets = true;
    // Clear after CDK's synchronous `_startReceiving` pass (which runs right after
    // the `cdkDragStarted` and `cdkDropListExited` outputs) but before the next
    // pointer move.
    queueMicrotask(() => {
      this._isMarkingDropTargets = false;
    });
  }

  registerDropList(dropList: CdkDropList, isSubTaskList = false): void {
    // Opt this list into the midpoint-crossing sort hit-test. CDK recreates the
    // strategy per drag, so the patch lives on the shared prototype but applies
    // only to registered task-list containers. See midpoint-sort-patch header.
    applyMidpointSortPatch(dropList);
    applyListPositionPatch(dropList, () => {
      this._pointerHit = null;
    });
    if (isSubTaskList) {
      this._list.unshift(dropList);
    } else {
      this._list.push(dropList);
    }
    this._scheduleFlush();
  }

  unregisterDropList(dropList: CdkDropList): void {
    const idx = this._list.indexOf(dropList);
    if (idx === -1) return;
    this._list.splice(idx, 1);
    this._scheduleFlush();
  }

  private _scheduleFlush(): void {
    if (this._flushScheduled) return;
    this._flushScheduled = true;
    queueMicrotask(() => {
      this._flushScheduled = false;
      this.dropLists.next(this._list.slice());
    });
  }
}
