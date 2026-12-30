import {
  booleanAttribute,
  DestroyRef,
  Directive,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { DragDropRegistry } from '@angular/cdk/drag-drop';
import { getPointerPosition } from '../../../util/get-pointer-position';
import { getTimeLeftForTask } from '../../../util/get-time-left-for-task';
import { TaskWithSubTasks } from '../../tasks/task.model';
import { SVEType } from '../schedule.const';
import { ScheduleEvent } from '../schedule.model';
import { ScheduleExternalDragService } from './schedule-external-drag.service';
import { ScheduleWeekDragService } from './schedule-week-drag.service';

// Like a task dropped on the schedule day panel without an estimate.
const DEFAULT_DURATION_IN_HOURS = 0.25;
const HOUR_IN_MS = 60 * 60 * 1000;

/**
 * Lets a task dragged from a list beside the schedule (the Schedule page's
 * task panel) be dropped on a day and time of this schedule, with the same
 * preview and drop targets as a dragged schedule event.
 *
 * The pointer is followed on the whole document for as long as a list drag is
 * active, as in the schedule day panel: touch input stays captured by the
 * element the drag started on, so the grid never sees its moves.
 */
@Directive({
  selector: 'schedule-week[scheduleExternalDrop]',
  standalone: true,
})
export class ScheduleExternalDropDirective {
  private readonly _weekDragService = inject(ScheduleWeekDragService);
  private readonly _externalDragService = inject(ScheduleExternalDragService);
  private readonly _dragDropRegistry = inject(DragDropRegistry);

  readonly isEnabled = input(true, {
    alias: 'scheduleExternalDrop',
    transform: booleanAttribute,
  });

  private _isTracking = false;
  private _dragEvent: ScheduleEvent | null = null;
  private readonly _listenerOptions = { passive: true, capture: true };

  constructor() {
    effect(() => {
      const isActive = this.isEnabled() && !!this._externalDragService.activeTask();
      untracked(() => this._toggleTracking(isActive && this._isFromTaskPanel()));
    });
    // Fires before the source list ends its drag, while the task is still known.
    const pointerUpSub = this._dragDropRegistry.pointerUp.subscribe((ev) =>
      this._onPointerUp(ev),
    );
    inject(DestroyRef).onDestroy(() => {
      pointerUpSub.unsubscribe();
      this._toggleTracking(false);
    });
  }

  // Only the task panel's drags are for this schedule. A drag in the phone's
  // bottom sheet, say, has the sheet's own schedule to drop on; this one lies
  // hidden under it. The dragged card itself is moved out to the body while
  // dragged, so its placeholder tells where it came from.
  private _isFromTaskPanel(): boolean {
    return !!this._externalDragService
      .activeDragRef()
      ?.getPlaceholderElement()
      ?.closest('schedule-task-panel');
  }

  private _toggleTracking(isEnable: boolean): void {
    if (isEnable === this._isTracking) {
      return;
    }
    this._isTracking = isEnable;
    if (isEnable) {
      document.addEventListener('mousemove', this._onMove, this._listenerOptions);
      document.addEventListener('touchmove', this._onMove, this._listenerOptions);
      return;
    }
    document.removeEventListener('mousemove', this._onMove, { capture: true });
    document.removeEventListener('touchmove', this._onMove, { capture: true });
    this._dragEvent = null;
    this._setListPreviewHidden(false);
    // The drag ended without a release over this schedule.
    this._weekDragService.cancelExternalDrag();
  }

  private _onMove = (ev: MouseEvent | TouchEvent): void => {
    const task = this._externalDragService.activeTask();
    const pointer = getPointerPosition(ev);
    if (!task || !pointer) {
      return;
    }
    if (this._dragEvent?.data !== task) {
      this._dragEvent = toScheduleEvent(task);
    }
    this._weekDragService.handleExternalDragMove(this._dragEvent, pointer);
    // Over the schedule its own preview shows where the task goes.
    this._setListPreviewHidden(this._weekDragService.isExternalDragOverTarget());
  };

  private _onPointerUp(ev: MouseEvent | TouchEvent): void {
    if (!this._isTracking) {
      return;
    }
    if (ev.type === 'touchcancel') {
      // The system took the touch over (a call, a gesture): nothing was dropped.
      this._weekDragService.cancelExternalDrag();
      this._setListPreviewHidden(false);
      return;
    }
    const isHandled = this._weekDragService.handleExternalDrop();
    if (!isHandled) {
      this._setListPreviewHidden(false);
      return;
    }
    // No snap-back animation to the list for a task that was placed.
    document.querySelector('.cdk-drag-preview')?.remove();
    // The source list's own drop fires next; it must not move the task again.
    this._externalDragService.setCancelNextDrop(true);
  }

  private _setListPreviewHidden(isHidden: boolean): void {
    const preview = document.querySelector<HTMLElement>('.cdk-drag-preview');
    if (preview) {
      preview.style.opacity = isHidden ? '0' : '';
    }
  }
}

// As long as the block the task gets on the schedule (getScheduledTaskInterval).
export const toScheduleEvent = (task: TaskWithSubTasks): ScheduleEvent => ({
  id: task.id,
  type: SVEType.Task,
  style: '',
  startHours: 0,
  timeLeftInHours: getTimeLeftForTask(task) / HOUR_IN_MS || DEFAULT_DURATION_IN_HOURS,
  data: task,
});
