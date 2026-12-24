import { CdkDragMove, CdkDragRelease, CdkDragStart } from '@angular/cdk/drag-drop';
import { inject, Injectable, Signal, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { PlannerActions } from '../../planner/store/planner.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  FH,
  SCHEDULE_TASK_MIN_DURATION_IN_MS,
  SVEType,
  T_ID_PREFIX,
} from '../schedule.const';
import {
  millisecondsDiffToRemindOption,
  remindOptionToMilliseconds,
} from '../../tasks/util/remind-option-to-milliseconds';
import { TaskCopy, TaskReminderOptionId } from '../../tasks/task.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { calculateTimeFromYPosition } from '../schedule-utils';
import { isTouchActive } from '../../../util/input-intent';
import { getPointerPosition } from '../../../util/get-pointer-position';
import type { DragPreviewContext } from './schedule-week-drag.types';
import {
  isScheduleCalendarEvent,
  type ScheduleEvent,
  type ScheduleFromCalendarEvent,
} from '../schedule.model';
import { selectTodayTaskIds } from '../../work-context/store/work-context.selectors';
import { first } from 'rxjs/operators';
import { getTimeLeftForTask } from '../../../util/get-time-left-for-task';
import { CalendarEventActionsService } from '../../calendar-integration/calendar-event-actions.service';
import { DateService } from '../../../core/date/date.service';
import {
  getVisibleScrollAreaBottom,
  ScheduleEdgeAutoScrollService,
} from './schedule-edge-auto-scroll.service';

interface PointerPosition {
  x: number;
  y: number;
}

interface CalendarDropParams {
  calEv: ScheduleFromCalendarEvent;
  columnTarget: HTMLElement | null;
  dropPoint: PointerPosition | null;
  nativeEl: HTMLElement;
  ev: CdkDragRelease<ScheduleEvent>;
}

const DRAG_CLONE_CLASS = 'drag-clone';
const DRAG_OVER_CLASS = 'drag-over';
const TRAY_DAY_ATTR = 'data-tray-day';
// the week header's slot below the date row (the day panel's overdue list)
const HEADER_BELOW_ATTR = 'weekHeaderBelow';
const HOUR_IN_MS = 60 * 60 * 1000;

@Injectable()
export class ScheduleWeekDragService {
  // Central drag state handler so the component can remain mostly declarative.
  private readonly _store = inject(Store);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _calendarEventActions = inject(CalendarEventActionsService);
  private readonly _dateService = inject(DateService);
  private readonly _edgeAutoScroll = inject(ScheduleEdgeAutoScrollService);

  private readonly _isShiftMode = signal(false);
  readonly isShiftMode: Signal<boolean> = this._isShiftMode.asReadonly();

  private readonly _dragPreviewContext = signal<DragPreviewContext>(null);
  readonly dragPreviewContext: Signal<DragPreviewContext> =
    this._dragPreviewContext.asReadonly();

  private readonly _dragPreviewStyle = signal<string | null>(null);
  readonly dragPreviewStyle: Signal<string | null> = this._dragPreviewStyle.asReadonly();

  private readonly _currentDragEvent = signal<ScheduleEvent | null>(null);
  readonly currentDragEvent: Signal<ScheduleEvent | null> =
    this._currentDragEvent.asReadonly();

  private readonly _isDragging = signal(false);
  readonly isDragging: Signal<boolean> = this._isDragging.asReadonly();

  private readonly _showShiftKeyInfo = signal(false);
  readonly showShiftKeyInfo: Signal<boolean> = this._showShiftKeyInfo.asReadonly();

  // Track the task ID being hovered over for reorder preview
  private readonly _dragOverTaskId = signal<string | null>(null);
  readonly dragOverTaskId: Signal<string | null> = this._dragOverTaskId.asReadonly();

  // Tray mode: the day whose header or tray the pointer is over. A drop there
  // means "this day, no time".
  private readonly _dragOverTrayDay = signal<string | null>(null);
  readonly dragOverTrayDay: Signal<string | null> = this._dragOverTrayDay.asReadonly();

  private _prevDragOverEl: HTMLElement | null = null;
  private _dragCloneEl: HTMLElement | null = null;
  private _lastDropCol: HTMLElement | null = null;
  // The pointer is over the sticky header's tray or the content below it: the
  // grid goes on underneath, but what is on top is what the user sees.
  private _isGridCovered = false;
  private _lastDropScheduleEvent: HTMLElement | null = null;
  private _lastPointerPosition: PointerPosition | null = null;
  private _lastCalculatedTimestamp: number | null = null;
  // Rows, not rounded, between the top of a dragged block and the point it was
  // grabbed at.
  private _grabOffsetRows: number | null = null;
  // Top of a dragged grid block when the drag started, until the first move
  // event tells where the block was grabbed.
  private _dragStartBlockTop: number | null = null;
  private _pressPointer: PointerPosition | null = null;
  private _shiftInfoTimeoutId: number | undefined;
  // Use accessors instead of direct references to prevent holding stale DOM nodes
  // between Angular re-renders. This ensures we always query the current DOM state.
  private _gridContainerAccessor: (() => HTMLElement | null) | null = null;
  private _daysToShowAccessor: (() => readonly string[]) | null = null;

  destroy(): void {
    this._edgeAutoScroll.stop();
    this._clearShiftInfoTimeout();
    this._resetDragRelatedVars();
    this._gridContainerAccessor = null;
    this._daysToShowAccessor = null;
  }

  // External preview control methods for schedule-day-panel integration
  showExternalPreview(event: ScheduleEvent, style: string, timestamp: number): void {
    this._isDragging.set(true);
    this._currentDragEvent.set(event);
    this._dragPreviewStyle.set(style);
    this._dragPreviewContext.set({ kind: 'time', timestamp });
  }

  updateExternalPreview(style: string, timestamp: number): void {
    if (!this._isDragging()) {
      return;
    }
    this._dragPreviewStyle.set(style);
    this._dragPreviewContext.set({ kind: 'time', timestamp });
  }

  hideExternalPreview(): void {
    this._isDragging.set(false);
    this._currentDragEvent.set(null);
    this._dragPreviewStyle.set(null);
    this._dragPreviewContext.set(null);
  }

  setGridContainer(accessor: () => HTMLElement | null): void {
    // Resolve the container lazily so we don't hold on to stale DOM nodes between renders.
    this._gridContainerAccessor = accessor;
  }

  setDaysToShowAccessor(accessor: () => readonly string[]): void {
    this._daysToShowAccessor = accessor;
  }

  setShiftMode(isShiftMode: boolean): void {
    if (this._isShiftMode() !== isShiftMode) {
      this._isShiftMode.set(isShiftMode);
    }
  }

  handleDragStarted(ev: CdkDragStart<ScheduleEvent>): void {
    this._isDragging.set(true);
    this._currentDragEvent.set(ev.source.data);
    this._dragPreviewContext.set(null);
    this._dragOverTaskId.set(null);
    this._lastDropCol = null;
    this._lastDropScheduleEvent = null;
    this._lastPointerPosition = null;
    this._lastCalculatedTimestamp = null;
    this._dragStartBlockTop = ev.source.data.isInTray
      ? null
      : ev.source.element.nativeElement.getBoundingClientRect().top;
    // CDK starts the drag on a move, which can already be at the edge: the drag
    // began where the block was pressed.
    const movePointer = getPointerPosition(ev.event);
    const pressPointer = this._pressPointer ?? movePointer;
    this._pressPointer = null;
    // The CDK starts a drag only once the pointer has moved a few pixels from
    // where it was pressed. Until the first move event says where that was,
    // measure from the press, or failing that from here, which keeps the block
    // on its own rows.
    this._grabOffsetRows = this._getGrabOffsetRows(pressPointer?.y);
    if (pressPointer) {
      this._edgeAutoScroll.follow(pressPointer, this._refreshPreviewAfterScroll);
    }

    // Show shift key tooltip on non-touch devices to educate users about the feature,
    // then auto-hide after 3 seconds to avoid cluttering the interface.
    if (!isTouchActive()) {
      this._showShiftKeyInfo.set(true);
      this._shiftInfoTimeoutId = window.setTimeout(() => {
        this._showShiftKeyInfo.set(false);
        this._shiftInfoTimeoutId = undefined;
      }, 3000);
    }

    const nativeEl = ev.source.element.nativeElement;

    // Hide the original drag-preview element so only our custom preview is visible.
    // A tray chip stays: outside the grid there is no preview to stand in for it.
    if (!ev.source.data.isInTray) {
      nativeEl.style.opacity = '0';
    }
    nativeEl.style.pointerEvents = 'none';

    const cloneEl = this._dragCloneEl;
    if (cloneEl) {
      cloneEl.remove();
      this._dragCloneEl = null;
    }

    // CDK reports no move for the event that started the drag.
    if (movePointer) {
      this._handlePointerMove(movePointer);
    }
  }

  /** Notes where a block or tray chip was pressed, before a drag may start. */
  handleDragPressed(ev: PointerEvent): void {
    this._pressPointer = { x: ev.clientX, y: ev.clientY };
  }

  handleDragMoved(ev: CdkDragMove<ScheduleEvent>): void {
    if (!this._isDragging()) {
      return;
    }

    // Disable pointer events on the dragged element so elementFromPoint
    // can detect what's underneath it, not the drag preview itself.
    ev.source.element.nativeElement.style.pointerEvents = 'none';
    if (this._dragStartBlockTop !== null) {
      // The CDK measures `distance` from where the pointer was pressed.
      this._grabOffsetRows = this._getGrabOffsetRows(
        ev.pointerPosition.y - ev.distance.y,
      );
      this._dragStartBlockTop = null;
    }
    this._handlePointerMove({
      x: ev.pointerPosition.x,
      y: ev.pointerPosition.y,
    });
  }

  private _handlePointerMove(rawPointer: PointerPosition): void {
    this._edgeAutoScroll.follow(rawPointer, this._refreshPreviewAfterScroll);
    // Kept as it is: the visible bottom it is held at moves as the grid scrolls.
    this._lastPointerPosition = rawPointer;
    const pointer = this._clampToVisibleGrid(rawPointer);
    const targetEl = this._updatePointerCaches(pointer);
    if (!targetEl) {
      return;
    }

    const gridContainer = this._gridContainer();
    if (!gridContainer) {
      return;
    }

    const gridRect = gridContainer.getBoundingClientRect();
    const targetDay = this._getDayUnderPointer(pointer.x, pointer.y);
    const isWithinGrid = this._isWithinGrid(pointer, gridRect);
    if (this._isWithoutPreview(isWithinGrid)) {
      this._clearPreview();
      return;
    }

    const draggedCalendarEvent = this._pluckMovableCalendarEvent(
      this._currentDragEvent(),
    );
    if (this.isShiftMode() && !draggedCalendarEvent) {
      this._handleShiftDragMove(targetEl, pointer, gridRect, targetDay, isWithinGrid);
    } else {
      this._handleTimeDragMove(pointer, gridRect, targetDay, isWithinGrid);
    }
  }

  handleDragReleased(ev: CdkDragRelease): void {
    this._edgeAutoScroll.stop();
    const prevEl = this._prevDragOverEl;
    if (prevEl) {
      prevEl.classList.remove(DRAG_OVER_CLASS);
      this._prevDragOverEl = null;
    }

    const lastPointer = this._lastPointerPosition ?? this._extractDropPoint(ev.event);
    const dropPoint = lastPointer && this._clampToVisibleGrid(lastPointer);
    const cloneEl = this._dragCloneEl;
    if (cloneEl) {
      cloneEl.remove();
      this._dragCloneEl = null;
    }

    this._isDragging.set(false);
    const nativeEl = ev.source.element.nativeElement;
    const trayDay = this._dragOverTrayDay();
    const { columnTarget, scheduleEventTarget } = this._resolveDropTargets(ev, dropPoint);

    this._dragPreviewContext.set(null);
    this._dragPreviewStyle.set(null);
    this._dragOverTaskId.set(null);

    // make original element visible again and re-enable pointer events
    nativeEl.style.opacity = '';
    nativeEl.style.pointerEvents = '';

    const sourceEvent = ev.source.data;
    // CDK also releases when the system takes the touch over (a call, a gesture).
    const movedEvent = ev.event?.type === 'touchcancel' ? null : sourceEvent;
    const task = this._pluckTaskFromEvent(movedEvent);
    const calEv = this._pluckMovableCalendarEvent(movedEvent);
    const sourceTaskId = nativeEl.id.replace(T_ID_PREFIX, '');
    const targetTaskId = scheduleEventTarget
      ? scheduleEventTarget.id.replace(T_ID_PREFIX, '')
      : '';
    // A timed block has no day to move before it (moveBeforeTask would clear the
    // dragged task's time and give it no day), so only untimed blocks count.
    const canMoveBefore =
      !!scheduleEventTarget &&
      isReorderTarget(scheduleEventTarget) &&
      sourceTaskId.length > 0 &&
      targetTaskId.length > 0 &&
      sourceTaskId !== targetTaskId;

    // Plugin-backed calendar events can be moved directly via their provider.
    if (!task && calEv) {
      this._handleCalendarEventDrop({
        calEv,
        columnTarget,
        dropPoint,
        nativeEl,
        ev: ev as CdkDragRelease<ScheduleEvent>,
      });
    }

    // Guard: nothing to do without a task
    if (!task) {
      this._currentDragEvent.set(null);
      this._resetDragRelatedVars();
      if (!calEv) {
        nativeEl.style.transform = 'translate3d(0, 0, 0)';
        ev.source.reset();
      }
      return;
    }

    const dispatchMoveBefore = (): void => {
      this._store.dispatch(
        PlannerActions.moveBeforeTask({
          fromTask: task,
          toTaskId: targetTaskId,
        }),
      );
    };

    // Handle drop scenarios in priority order using if-else chain:
    if (trayDay) {
      // 0. Dropped on a tray or its day header → that day, without a time
      this._handleTrayDrop(task, trayDay);
    } else if (this.isShiftMode() && canMoveBefore) {
      // 1. Shift mode + hovering over another task → reorder
      dispatchMoveBefore();
    } else if (columnTarget) {
      // 2. Dropped on a column → schedule or plan for day
      const wasHandled = this._handleColumnDrop({ task, columnTarget, dropPoint });
      // 3. Column drop failed but hovering over task → reorder as fallback
      if (!wasHandled && canMoveBefore) {
        dispatchMoveBefore();
      }
    } else if (canMoveBefore) {
      // 4. No column but hovering over another task → reorder
      dispatchMoveBefore();
    } else if (
      dropPoint &&
      this._isOutsideGrid(dropPoint) &&
      !sourceEvent.isInTray &&
      !this._isGridCovered
    ) {
      // 5. Dropped outside grid → unschedule and remove from today.
      // A tray chip starts outside the grid, so for it this is a cancelled drag,
      // and so is a release on the header's content, which shows no label for it.
      this._handleUnschedule(task, sourceEvent);
    }

    // Clear timestamp and other drag-related vars AFTER drop is processed
    this._currentDragEvent.set(null);
    this._resetDragRelatedVars();
    // reset to original (now new) position
    nativeEl.style.transform = 'translate3d(0, 0, 0)';
    ev.source.reset();
  }

  private _handleCalendarEventDrop({
    calEv,
    columnTarget,
    dropPoint,
    nativeEl,
    ev,
  }: CalendarDropParams): void {
    nativeEl.style.pointerEvents = 'none';

    const resetDrag = (): void => {
      nativeEl.style.transform = 'translate3d(0, 0, 0)';
      nativeEl.style.pointerEvents = '';
      ev.source.reset();
    };

    if (!columnTarget) {
      resetDrag();
      return;
    }

    const targetDay =
      columnTarget.getAttribute('data-day') ||
      (dropPoint ? this._getDayUnderPointer(dropPoint.x, dropPoint.y) : null);
    const scheduleTime =
      this._lastCalculatedTimestamp ??
      (dropPoint && targetDay ? this._calculateTimeFromDrop(dropPoint, targetDay) : null);

    if (scheduleTime == null) {
      resetDrag();
      return;
    }

    void this._calendarEventActions.moveToStartTime(calEv, scheduleTime).then(resetDrag);
  }

  // The grid scrolls under the held block, at the edge or by the wheel.
  private readonly _refreshPreviewAfterScroll = (): void => {
    this.refreshPreviewForCurrentPointer();
  };

  refreshPreviewForCurrentPointer(): void {
    if (!this._isDragging()) {
      return;
    }
    const lastPointer = this._lastPointerPosition;
    if (!lastPointer) {
      return;
    }
    const gridContainer = this._gridContainer();
    if (!gridContainer) {
      return;
    }
    const pointer = this._clampToVisibleGrid(lastPointer);
    const gridRect = gridContainer.getBoundingClientRect();
    const targetDay = this._getDayUnderPointer(pointer.x, pointer.y);
    const targetEl =
      this._updatePointerCaches(pointer) ??
      this._lastDropCol ??
      this._lastDropScheduleEvent;
    const isWithinGrid = this._isWithinGrid(pointer, gridRect);
    if (this._isWithoutPreview(isWithinGrid)) {
      this._clearPreview();
      return;
    }

    const draggedCalendarEvent = this._pluckMovableCalendarEvent(
      this._currentDragEvent(),
    );
    if (this.isShiftMode() && !draggedCalendarEvent) {
      if (targetEl) {
        this._handleShiftDragMove(targetEl, pointer, gridRect, targetDay, isWithinGrid);
      } else {
        this._dragPreviewContext.set(null);
      }
    } else {
      this._handleTimeDragMove(pointer, gridRect, targetDay, isWithinGrid);
    }
  }

  // Below the part of the grid that shows (below the window, over a phone's
  // bottom navigation, past the end of the day) the edge scroll runs, and the
  // block stays at the grid's visible bottom, in its column and with a time.
  private _clampToVisibleGrid(pointer: PointerPosition): PointerPosition {
    const gridContainer = this._gridContainer();
    if (!gridContainer) {
      return pointer;
    }
    // The day ends with the grid's last row: a block reaching past midnight
    // adds rows below it, which no column covers.
    const dayBottom = getDayRect(gridContainer).bottom;
    const bottom = Math.min(dayBottom, getVisibleScrollAreaBottom(gridContainer)) - 1;
    return pointer.y > bottom ? { x: pointer.x, y: bottom } : pointer;
  }

  // Over the sticky header there is no time to preview, and a tray chip outside
  // the grid is simply on its way back: no "unschedule" label for it.
  private _isWithoutPreview(isWithinGrid: boolean): boolean {
    return this._isGridCovered || (!isWithinGrid && !!this._currentDragEvent()?.isInTray);
  }

  private _clearPreview(): void {
    this._dragPreviewStyle.set(null);
    this._dragPreviewContext.set(null);
    this._dragOverTaskId.set(null);
    this._lastCalculatedTimestamp = null;
    this._prevDragOverEl?.classList.remove(DRAG_OVER_CLASS);
    this._prevDragOverEl = null;
  }

  private _gridContainer(): HTMLElement | null {
    if (!this._gridContainerAccessor) {
      return null;
    }
    try {
      return this._gridContainerAccessor();
    } catch {
      return null;
    }
  }

  private _daysToShow(): readonly string[] {
    if (!this._daysToShowAccessor) {
      return [];
    }
    try {
      // `daysToShow` is an Angular signal; invoking the accessor keeps us in sync.
      return this._daysToShowAccessor() ?? [];
    } catch {
      return [];
    }
  }

  private _clearShiftInfoTimeout(): void {
    if (this._shiftInfoTimeoutId) {
      window.clearTimeout(this._shiftInfoTimeoutId);
      this._shiftInfoTimeoutId = undefined;
    }
  }

  private _resetDragRelatedVars(): void {
    this._lastDropCol = null;
    this._lastDropScheduleEvent = null;
    this._lastPointerPosition = null;
    this._lastCalculatedTimestamp = null;
    this._prevDragOverEl = null;
    this._dragCloneEl = null;
    this._dragOverTrayDay.set(null);
    this._isGridCovered = false;
    this._grabOffsetRows = null;
    this._dragStartBlockTop = null;
  }

  /**
   * How many rows below its top a block on the grid was grabbed, so that point
   * stays under the pointer and a small drag doesn't make the block jump. Null
   * for a tray chip, which has no time to keep and is centred on the pointer.
   */
  private _getGrabOffsetRows(grabY: number | undefined): number | null {
    const gridContainer = this._gridContainer();
    const blockTop = this._dragStartBlockTop;
    if (blockTop === null || !gridContainer || grabY === undefined) {
      return null;
    }
    const rowHeight = gridContainer.getBoundingClientRect().height / (24 * FH);
    // Not rounded: the block's top, not the grab point, snaps to a row.
    return (grabY - blockTop) / rowHeight;
  }

  // Prevent treating drag preview elements as valid drop targets,
  // since they're just visual indicators and not actual schedule slots.
  private _isPreviewElement(element: Element | null): boolean {
    if (!(element instanceof HTMLElement)) {
      return false;
    }
    return (
      element.classList.contains(DRAG_CLONE_CLASS) ||
      element.classList.contains('custom-drag-preview') ||
      element.classList.contains('cdk-drag-preview') ||
      !!element.closest('.cdk-drag-preview')
    );
  }

  private _sanitizeScheduleEventTarget(target: HTMLElement | null): HTMLElement | null {
    if (!target || this._isPreviewElement(target)) {
      return null;
    }
    return target;
  }

  private _updatePointerCaches(pointer: PointerPosition): HTMLElement | null {
    // Cache drop targets during drag moves so we can reuse them on release
    // without expensive re-querying, especially when pointer hasn't moved.
    const elementsAtPoint = document.elementsFromPoint(pointer.x, pointer.y);
    const interactiveElements = elementsAtPoint.filter(
      (el): el is HTMLElement => el instanceof HTMLElement && !this._isPreviewElement(el),
    );

    const trayDay =
      interactiveElements
        .find((el) => el.hasAttribute(TRAY_DAY_ATTR))
        ?.getAttribute(TRAY_DAY_ATTR) ?? null;
    // Only a task can go to a day without a time: a calendar event over the
    // tray gets no drop highlight, since its release there changes nothing.
    this._dragOverTrayDay.set(
      trayDay && this._pluckTaskFromEvent(this._currentDragEvent()) ? trayDay : null,
    );
    // Content below the date row is no target at all: released there, a task
    // stays where it was instead of getting the hidden time underneath.
    const isGridCovered =
      !!trayDay || interactiveElements.some((el) => el.hasAttribute(HEADER_BELOW_ATTR));
    this._isGridCovered = isGridCovered;

    if (interactiveElements.length) {
      // The sticky header overlaps the scrolled grid, so a column and its events
      // are under the pointer as well.
      this._lastDropCol = isGridCovered
        ? null
        : interactiveElements.find((el) => el.classList.contains('col')) || null;
      const scheduleEventCandidate = isGridCovered
        ? null
        : interactiveElements.find(
            (el) => el.tagName.toLowerCase() === 'schedule-event',
          ) || null;
      const sanitizedScheduleEvent =
        this._sanitizeScheduleEventTarget(scheduleEventCandidate);
      this._lastDropScheduleEvent = sanitizedScheduleEvent;
      const targetEl = sanitizedScheduleEvent ?? interactiveElements[0];
      return this._isPreviewElement(targetEl) ? null : targetEl;
    }

    const fallback = document.elementFromPoint(
      pointer.x,
      pointer.y,
    ) as HTMLElement | null;
    if (fallback && !this._isPreviewElement(fallback)) {
      return fallback;
    }
    return null;
  }

  private _handleShiftDragMove(
    targetEl: HTMLElement,
    pointer: PointerPosition,
    gridRect: DOMRect,
    targetDay: string,
    isWithinGrid: boolean,
  ): void {
    this._lastCalculatedTimestamp = null;

    if (!isWithinGrid) {
      this._dragPreviewStyle.set(null);
      this._dragPreviewContext.set(null);
      this._dragOverTaskId.set(null);
      const prevEl = this._prevDragOverEl;
      if (prevEl) {
        prevEl.classList.remove(DRAG_OVER_CLASS);
        this._prevDragOverEl = null;
      }
      return;
    }

    // Create preview (we don't use the timestamp in shift mode, but still create the visual)
    this._createDragPreview(targetDay, pointer.y, gridRect);

    if (targetEl.classList.contains('col')) {
      this._dragPreviewContext.set({
        kind: 'shift-column',
        day: targetDay,
        isEndOfDay: targetEl.classList.contains('end-of-day'),
      });
      this._dragOverTaskId.set(null);
    } else {
      this._dragPreviewContext.set(null);
      // Extract task ID from hovered schedule event element
      if (isReorderTarget(targetEl) && targetEl.id.startsWith(T_ID_PREFIX)) {
        const taskId = targetEl.id.replace(T_ID_PREFIX, '');
        this._dragOverTaskId.set(taskId);
        this._dragPreviewContext.set({ kind: 'shift-task', taskId });
      } else {
        this._dragOverTaskId.set(null);
      }
    }

    const prevEl = this._prevDragOverEl;
    if (prevEl && prevEl !== targetEl) {
      prevEl.classList.remove(DRAG_OVER_CLASS);
    }
    if (prevEl !== targetEl) {
      this._prevDragOverEl = targetEl;
      if (isReorderTarget(targetEl) || targetEl.classList.contains('col')) {
        targetEl.classList.add(DRAG_OVER_CLASS);
      }
    }
  }

  private _handleTimeDragMove(
    pointer: PointerPosition,
    gridRect: DOMRect,
    targetDay: string,
    isWithinGrid: boolean,
  ): void {
    const prevEl = this._prevDragOverEl;
    if (prevEl) {
      prevEl.classList.remove(DRAG_OVER_CLASS);
      this._prevDragOverEl = null;
    }

    // Clear drag-over task ID in time mode
    this._dragOverTaskId.set(null);

    if (isWithinGrid) {
      // Create preview and get the adjusted timestamp that accounts for cursor centering
      const adjustedTimestamp = this._createDragPreview(targetDay, pointer.y, gridRect);

      // Cache adjusted timestamp for drop operations
      this._lastCalculatedTimestamp = adjustedTimestamp;

      if (adjustedTimestamp) {
        this._dragPreviewContext.set({ kind: 'time', timestamp: adjustedTimestamp });
      } else {
        this._dragPreviewContext.set(null);
      }
    } else {
      if (this._pluckMovableCalendarEvent(this._currentDragEvent())) {
        this._dragPreviewContext.set(null);
        this._lastCalculatedTimestamp = null;
        return;
      }
      // Show different label based on whether task has scheduled time
      const task = this._pluckTaskFromEvent(this._currentDragEvent());
      const label = task?.dueWithTime ? '✖ Unschedule Time' : '✖ Unschedule from Today';
      this._dragPreviewContext.set({ kind: 'unschedule', label });
      this._lastCalculatedTimestamp = null;
    }
  }

  private _isWithinGrid(pointer: PointerPosition, gridRect: DOMRect): boolean {
    return (
      pointer.y >= gridRect.top &&
      pointer.y <= gridRect.bottom &&
      pointer.x >= gridRect.left &&
      pointer.x <= gridRect.right
    );
  }

  private _createDragPreview(
    targetDay: string,
    pointerY: number,
    gridRect: DOMRect,
  ): number | null {
    const gridContainer = this._gridContainer();
    const dayRect = gridContainer ? getDayRect(gridContainer) : gridRect;
    const relativeY = pointerY - dayRect.top;
    const totalRows = 24 * FH;
    const rowHeight = dayRect.height / totalRows;
    const rowSpan = this._calculateRowSpan(this._currentDragEvent());

    // A block keeps the point it was grabbed at under the cursor; anything
    // else is centred on it rather than hanging from its top edge.
    const rowOffset = this._grabOffsetRows ?? Math.floor(rowSpan / 2);
    const pointerRows = relativeY / rowHeight;
    // A block starts in the day's last row at the latest, not at midnight.
    const row = Math.min(totalRows, Math.max(1, Math.round(pointerRows - rowOffset) + 1));

    const dayIndex = this._daysToShow().findIndex((day) => day === targetDay);
    const col = dayIndex + 2;

    const gridStyle = [
      `grid-row: ${row} / span ${rowSpan}`,
      `grid-column: ${col} / span 1`,
    ].join('; ');

    this._dragPreviewStyle.set(gridStyle);

    // Calculate the adjusted timestamp based on where the preview's top edge is positioned,
    // not where the cursor is. This ensures the time badge and drop time match the visual.
    const offsetRows = row - 1;
    const offsetY = offsetRows * rowHeight;
    const adjustedY = dayRect.top + offsetY;
    return calculateTimeFromYPosition(adjustedY, dayRect, targetDay);
  }

  // Calculate preview height based on task duration so users can see
  // how much space the task will occupy before dropping it.
  private _calculateRowSpan(event: ScheduleEvent | null): number {
    if (!event) {
      return 6;
    }
    return Math.max(Math.round(getDragPreviewHours(event) * FH), 1);
  }

  private _getDayUnderPointer(x: number, y: number): string {
    const elementsAtPoint = document.elementsFromPoint(x, y) as HTMLElement[];
    const colEl = elementsAtPoint.find(
      (el) => el?.classList?.contains('col') && el.hasAttribute('data-day'),
    ) as HTMLElement | undefined;
    if (colEl) {
      const day = colEl.getAttribute('data-day');
      if (day) {
        return day;
      }
    }

    const days = this._daysToShow();
    return days.length ? days[0] : '';
  }

  private _resolveDropTargets(
    ev: CdkDragRelease,
    dropPoint: PointerPosition | null,
  ): {
    columnTarget: HTMLElement | null;
    scheduleEventTarget: HTMLElement | null;
  } {
    if (this._isGridCovered) {
      // nothing below the sticky header is a target (see _updatePointerCaches)
      return { columnTarget: null, scheduleEventTarget: null };
    }
    let columnTarget = this._lastDropCol;
    let scheduleEventTarget = this._lastDropScheduleEvent;

    if ((!columnTarget || !scheduleEventTarget) && dropPoint) {
      const interactiveElements = document
        .elementsFromPoint(dropPoint.x, dropPoint.y)
        .filter(
          (el): el is HTMLElement =>
            el instanceof HTMLElement && !this._isPreviewElement(el),
        );

      if (!columnTarget) {
        columnTarget =
          interactiveElements.find((el) => el.classList.contains('col')) || null;
      }
      if (!scheduleEventTarget) {
        scheduleEventTarget =
          interactiveElements
            .map((el) => el.closest('schedule-event'))
            .find((el): el is HTMLElement => el instanceof HTMLElement) || null;
      }
    }

    if (
      (!columnTarget || !scheduleEventTarget) &&
      ev.event.target instanceof HTMLElement
    ) {
      const fallback = ev.event.target as HTMLElement;
      if (!columnTarget) {
        columnTarget = fallback.closest('.col') as HTMLElement | null;
      }
      if (!scheduleEventTarget) {
        scheduleEventTarget = fallback.closest('schedule-event') as HTMLElement | null;
      }
    }

    scheduleEventTarget = this._sanitizeScheduleEventTarget(scheduleEventTarget);

    return { columnTarget, scheduleEventTarget };
  }

  private _calculateTimeFromDrop(
    dropPoint: PointerPosition,
    targetDay: string,
  ): number | null {
    const gridContainer = this._gridContainer();
    if (!gridContainer) {
      return null;
    }
    const gridRect = getDayRect(gridContainer);

    // Apply the same offset adjustment as in _createDragPreview to ensure
    // the drop time matches where the preview was visually positioned.
    const relativeY = dropPoint.y - gridRect.top;
    const totalRows = 24 * FH;
    const rowHeight = gridRect.height / totalRows;
    const rowSpan = this._calculateRowSpan(this._currentDragEvent());
    const rowOffset = this._grabOffsetRows ?? Math.floor(rowSpan / 2);
    const pointerRows = relativeY / rowHeight;
    // A block starts in the day's last row at the latest, not at midnight.
    const row = Math.min(totalRows, Math.max(1, Math.round(pointerRows - rowOffset) + 1));

    const offsetRows = row - 1;
    const offsetY = offsetRows * rowHeight;
    const adjustedY = gridRect.top + offsetY;

    return calculateTimeFromYPosition(adjustedY, gridRect, targetDay);
  }

  private _isOutsideGrid(dropPoint: PointerPosition): boolean {
    const gridContainer = this._gridContainer();
    if (!gridContainer) {
      return false;
    }
    const gridRect = gridContainer.getBoundingClientRect();
    return (
      dropPoint.y < gridRect.top ||
      dropPoint.y > gridRect.bottom ||
      dropPoint.x < gridRect.left ||
      dropPoint.x > gridRect.right
    );
  }

  private _scheduleTask(task: TaskCopy, scheduleTime: number): void {
    const hasExistingSchedule = !!task?.dueWithTime;
    const hasReminder = !!(task?.remindAt ?? task?.reminderId);
    const defaultReminderOption = this._getDefaultReminderOption();
    // Smart reminder logic: if task is brand new to scheduling, add a reminder based on user's default setting.
    // If it already has a reminder, move it along, keeping its option (e.g. 30 minutes before) like the planner.
    // Otherwise, leave reminders unchanged.
    const remindAt =
      !hasExistingSchedule && !hasReminder
        ? remindOptionToMilliseconds(scheduleTime, defaultReminderOption)
        : hasReminder
          ? task.dueWithTime && typeof task.remindAt === 'number'
            ? remindOptionToMilliseconds(
                scheduleTime,
                millisecondsDiffToRemindOption(task.dueWithTime, task.remindAt),
              )
            : scheduleTime
          : undefined;

    const payload = {
      task,
      dueWithTime: scheduleTime,
      ...(typeof remindAt === 'number' ? { remindAt } : {}),
      isMoveToBacklog: false,
    };

    this._store.dispatch(
      hasExistingSchedule
        ? TaskSharedActions.reScheduleTaskWithTime(payload)
        : TaskSharedActions.scheduleTaskWithTime(payload),
    );

    // Ensure task has a minimum duration so it's visible on the schedule.
    // Without this, zero-duration tasks would be invisible or hard to interact with.
    if (!task.timeEstimate || task.timeEstimate <= 0) {
      const fallbackDuration = Math.max(SCHEDULE_TASK_MIN_DURATION_IN_MS, 15 * 60 * 1000);
      this._store.dispatch(
        TaskSharedActions.updateTask({
          task: {
            id: task.id,
            changes: { timeEstimate: fallbackDuration },
          },
        }),
      );
    }
  }

  private _getDefaultReminderOption(): TaskReminderOptionId {
    return (
      (this._globalConfigService.cfg()?.reminder
        ?.defaultTaskRemindOption as TaskReminderOptionId) ??
      DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!
    );
  }

  private _extractDropPoint(
    event: MouseEvent | TouchEvent | PointerEvent,
  ): PointerPosition | null {
    if ('clientX' in event) {
      return { x: event.clientX, y: event.clientY };
    }
    if ('changedTouches' in event && event.changedTouches?.length) {
      const touch = event.changedTouches[0];
      return { x: touch.clientX, y: touch.clientY };
    }
    if ('touches' in event && event.touches?.length) {
      const touch = event.touches[0];
      return { x: touch.clientX, y: touch.clientY };
    }
    return null;
  }

  private _pluckTaskFromEvent(event: ScheduleEvent | null): TaskCopy | null {
    if (!event || !event.data) {
      return null;
    }

    switch (event.type) {
      case SVEType.Task:
      case SVEType.ScheduledTask:
      case SVEType.SplitTask:
      case SVEType.TaskPlannedForDay:
      case SVEType.SplitTaskPlannedForDay:
        return event.data as TaskCopy;
      default:
        return null;
    }
  }

  private _pluckMovableCalendarEvent(
    event: ScheduleEvent | null,
  ): ScheduleFromCalendarEvent | null {
    if (
      !isScheduleCalendarEvent(event) ||
      !this._calendarEventActions.canMoveEvent(event.data)
    ) {
      return null;
    }
    return event.data;
  }

  private _handleColumnDrop({
    task,
    columnTarget,
    dropPoint,
  }: {
    task: TaskCopy;
    columnTarget: HTMLElement;
    dropPoint: PointerPosition | null;
  }): boolean {
    const isMoveToEndOfDay = columnTarget.classList.contains('end-of-day');
    const targetDay =
      columnTarget.getAttribute('data-day') ||
      (dropPoint ? this._getDayUnderPointer(dropPoint.x, dropPoint.y) : null);

    if (!targetDay) {
      return false;
    }

    if (this.isShiftMode()) {
      this._store.dispatch(
        PlannerActions.planTaskForDay({
          task,
          day: targetDay,
          isAddToTop: !isMoveToEndOfDay,
        }),
      );
      return true;
    }

    // Reuse cached timestamp if available to avoid recalculating from pointer position.
    const scheduleTime =
      this._lastCalculatedTimestamp ??
      (dropPoint ? this._calculateTimeFromDrop(dropPoint, targetDay) : null);

    if (scheduleTime != null) {
      this._scheduleTask(task, scheduleTime);
      return true;
    }

    this._store.dispatch(
      PlannerActions.planTaskForDay({
        task,
        day: targetDay,
        isAddToTop: !isMoveToEndOfDay,
      }),
    );
    return true;
  }

  private _handleTrayDrop(task: TaskCopy, day: string): void {
    // a chip dropped back on its own tray changes nothing
    if (!task.dueWithTime && task.dueDay === day) {
      return;
    }
    // one op: the reducer sets the day and clears time and reminder
    this._store.dispatch(PlannerActions.planTaskForDay({ task, day, isAddToTop: false }));
  }

  private _handleUnschedule(task: TaskCopy, sourceEvent: ScheduleEvent): void {
    // Check if task has scheduled time - unschedule it
    // This also removes from planner days (but not from today tag)
    if (task.dueWithTime) {
      this._store.dispatch(
        TaskSharedActions.unscheduleTask({
          id: task.id,
          isLeaveInToday: true,
          today: this._dateService.todayStr(),
          // the reducer sets today, which the user didn't pick
          isIndirectDateChange: true,
        }),
      );
    }
    // apparently our today list is put together by tasks with a dueDay and by tasks inside TODAY_TAG.taskIds
    else if (task.dueDay) {
      this._store.dispatch(
        TaskSharedActions.unscheduleTask({
          id: task.id,
        }),
      );
    } else {
      this._store
        .select(selectTodayTaskIds)
        .pipe(first())
        .subscribe((todayTaskIds) => {
          if (todayTaskIds.includes(task.id)) {
            this._store.dispatch(
              TaskSharedActions.removeTasksFromTodayTag({
                taskIds: [task.id],
              }),
            );
          }
        });
    }
  }
}

// The schedule events a Shift drop can move a task before: tasks without a time.
const isReorderTarget = (el: HTMLElement): boolean =>
  el.classList.contains(SVEType.Task) ||
  el.classList.contains(SVEType.SplitTask) ||
  el.classList.contains(SVEType.SplitTaskPlannedForDay) ||
  el.classList.contains(SVEType.TaskPlannedForDay);

/**
 * Length of what a drop moves. A calendar event crossing midnight is rendered as
 * one entry per day, but dropping any part moves the whole event.
 */
export const getDraggedEventHours = (event: ScheduleEvent): number =>
  isScheduleCalendarEvent(event)
    ? event.data.duration / HOUR_IN_MS
    : event.timeLeftInHours;

const getDragPreviewHours = (event: ScheduleEvent): number => {
  const data = event.data;
  if (
    event.isBeyondBudget &&
    data &&
    typeof (data as Partial<TaskCopy>).timeEstimate === 'number' &&
    typeof (data as Partial<TaskCopy>).timeSpent === 'number' &&
    Array.isArray((data as Partial<TaskCopy>).subTaskIds)
  ) {
    return Math.max(
      event.timeLeftInHours,
      getTimeLeftForTask(data as TaskCopy) / HOUR_IN_MS,
    );
  }

  return getDraggedEventHours(event);
};

/**
 * The part of a schedule grid that shows the day. A block reaching past
 * midnight adds rows below it, and measuring the whole grid would stretch
 * every row by them: the block would then move back up, the grid shrink,
 * and the two take turns on every scroll.
 */
const getDayRect = (gridContainer: HTMLElement): DOMRect => {
  const rect = gridContainer.getBoundingClientRect();
  const rowHeight = Number.parseFloat(getComputedStyle(gridContainer).gridTemplateRows);
  const dayHeight = rowHeight * 24 * FH;
  return Number.isFinite(dayHeight)
    ? new DOMRect(rect.x, rect.y, rect.width, dayHeight)
    : rect;
};
