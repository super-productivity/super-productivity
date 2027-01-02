import { Injectable, OnDestroy } from '@angular/core';

interface Point {
  readonly x: number;
  readonly y: number;
}

interface ScrollArea {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

// How far from the top or bottom of the schedule's visible area a drag starts
// to scroll it, and how fast it scrolls at that edge or beyond it.
const EDGE_ZONE_PX = 48;
const MAX_SPEED_PX_PER_S = 480;
// How far the pointer has to move towards an edge to scroll there from a drag
// that started in that edge's zone.
const INTENT_PX = 4;
// A long frame, as on a busy main thread, must not make the schedule jump.
const MAX_FRAME_MS = 50;
const FALLBACK_FRAME_MS = 16;
// The events that end every drag on the schedule: CDK's and the resize handle's.
const DRAG_END_EVENTS = ['mouseup', 'touchend', 'touchcancel'] as const;

/**
 * Scrolls the schedule while a drag holds the pointer near the top or bottom
 * of its visible area, faster the closer to the edge. Each drag on the week
 * (drawing a new block, moving or resizing one, dropping a task from a list
 * beside it) passes its pointer to `follow` on every move, and redraws itself
 * in `onScroll`, which runs for any scroll during the drag, the wheel's too.
 * Releasing the pointer ends it.
 *
 * An edge zone a drag starts in scrolls only once the pointer has moved
 * towards that edge or left the zone, so a press just below the header
 * followed by a drag down doesn't scroll up.
 */
@Injectable()
export class ScheduleEdgeAutoScrollService implements OnDestroy {
  private _getElements: (() => { grid: HTMLElement; header: HTMLElement }) | null = null;
  private _scroller: HTMLElement | null = null;
  private _header: HTMLElement | null = null;
  private _onScroll: (() => void) | null = null;
  private _pointer: Point | null = null;
  private _startY = 0;
  private _isTopZoneArmed = false;
  private _isBottomZoneArmed = false;
  private _frameId: number | null = null;
  private _lastFrameTime: number | null = null;
  // Scrolling moves whole pixels; the fractions of slow frames add up here.
  private _carryPx = 0;

  setElements(getElements: () => { grid: HTMLElement; header: HTMLElement }): void {
    this._getElements = getElements;
  }

  follow(pointer: Point, onScroll: () => void): void {
    if (!this._scroller && !this._start(pointer)) {
      return;
    }
    this._onScroll = onScroll;
    this._pointer = pointer;
    const area = this._getArea();
    if (pointer.y > area.top + EDGE_ZONE_PX || pointer.y < this._startY - INTENT_PX) {
      this._isTopZoneArmed = true;
    }
    if (pointer.y < area.bottom - EDGE_ZONE_PX || pointer.y > this._startY + INTENT_PX) {
      this._isBottomZoneArmed = true;
    }
    if (this._frameId === null && this._getSpeed(area) !== 0) {
      this._lastFrameTime = null;
      this._frameId = requestAnimationFrame(this._step);
    }
  }

  stop(): void {
    if (this._frameId !== null) {
      cancelAnimationFrame(this._frameId);
      this._frameId = null;
    }
    this._scroller?.removeEventListener('scroll', this._handleScroll);
    for (const type of DRAG_END_EVENTS) {
      document.removeEventListener(type, this._handleDragEnd, { capture: true });
    }
    this._scroller = null;
    this._header = null;
    this._onScroll = null;
    this._pointer = null;
    this._carryPx = 0;
  }

  ngOnDestroy(): void {
    this.stop();
  }

  private _start(pointer: Point): boolean {
    const elements = this._getElements?.();
    const scroller = elements ? getScrollParent(elements.grid) : null;
    if (!elements || !scroller) {
      return false;
    }
    this._scroller = scroller;
    this._header = elements.header;
    this._startY = pointer.y;
    this._isTopZoneArmed = false;
    this._isBottomZoneArmed = false;
    scroller.addEventListener('scroll', this._handleScroll, { passive: true });
    for (const type of DRAG_END_EVENTS) {
      document.addEventListener(type, this._handleDragEnd, {
        capture: true,
        passive: true,
      });
    }
    return true;
  }

  private readonly _handleScroll = (): void => {
    this._onScroll?.();
  };

  private readonly _handleDragEnd = (): void => {
    this.stop();
  };

  private readonly _step = (time: number): void => {
    this._frameId = null;
    const scroller = this._scroller;
    const speed = scroller ? this._getSpeed(this._getArea()) : 0;
    if (!scroller || speed === 0) {
      this._carryPx = 0;
      return;
    }
    const elapsedMs =
      this._lastFrameTime === null
        ? FALLBACK_FRAME_MS
        : Math.min(MAX_FRAME_MS, time - this._lastFrameTime);
    this._lastFrameTime = time;
    this._carryPx += (speed * elapsedMs) / 1000;
    const stepPx = Math.trunc(this._carryPx);
    if (stepPx !== 0) {
      this._carryPx -= stepPx;
      // At the start or end of the day this doesn't move. The loop still runs
      // while the pointer is held there: a block the drag redraws past
      // midnight after the last scroll makes the grid taller.
      scroller.scrollTop += stepPx;
    }
    this._frameId = requestAnimationFrame(this._step);
  };

  /**
   * Pixels per second, negative upwards; zero outside the edge zones and over
   * the header, whose tray takes drops of its own.
   */
  private _getSpeed(area: ScrollArea): number {
    const pointer = this._pointer;
    if (
      !pointer ||
      pointer.x < area.left ||
      pointer.x > area.right ||
      pointer.y < area.top
    ) {
      return 0;
    }
    const depthIntoTopPx = area.top + EDGE_ZONE_PX - pointer.y;
    if (this._isTopZoneArmed && depthIntoTopPx > 0) {
      return -getSpeedAtDepth(depthIntoTopPx);
    }
    const depthIntoBottomPx = pointer.y - (area.bottom - EDGE_ZONE_PX);
    if (this._isBottomZoneArmed && depthIntoBottomPx > 0) {
      return getSpeedAtDepth(depthIntoBottomPx);
    }
    return 0;
  }

  /** The part of the scroll area the grid shows in, below the sticky header. */
  private _getArea(): ScrollArea {
    const rect = this._scroller!.getBoundingClientRect();
    const headerBottom = this._header?.getBoundingClientRect().bottom ?? rect.top;
    return {
      top: Math.max(rect.top, headerBottom),
      bottom: getScrollAreaBottom(this._scroller!),
      left: rect.left,
      right: rect.right,
    };
  }
}

// Slow where the zone begins, for a time just past the visible ones; fast at
// the edge, for hours away.
const getSpeedAtDepth = (depthPx: number): number => {
  const share = Math.min(1, depthPx / EDGE_ZONE_PX);
  return MAX_SPEED_PX_PER_S * share * share;
};

/**
 * Viewport y of the bottom of the part of the area a schedule grid scrolls in
 * that shows: above the window's bottom edge and the area's horizontal
 * scrollbar.
 */
export const getVisibleScrollAreaBottom = (grid: HTMLElement): number => {
  const scroller = getScrollParent(grid);
  return scroller ? getScrollAreaBottom(scroller) : window.innerHeight;
};

const getScrollAreaBottom = (scroller: HTMLElement): number =>
  Math.min(
    scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight,
    window.innerHeight,
  );

const getScrollParent = (element: HTMLElement): HTMLElement | null => {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    const isScrollable = overflowY === 'auto' || overflowY === 'scroll';
    if (isScrollable && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
};
