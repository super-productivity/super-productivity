import { FH, SCHEDULE_FINE_SNAP_MINUTES, SCHEDULE_SNAP_MINUTES } from './schedule.const';

/** A resized block is at least this long, like the estimate it saves. */
export const SCHEDULE_MIN_RESIZE_MINUTES = 5;

export const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_ROW = 60 / FH;
const ROWS_PER_DAY = 24 * FH;

/** Snap the top of a dragged block to a single grid slot for preview and drop. */
export const getScheduleGridPosition = (
  clientY: number,
  gridRect: DOMRect,
  targetDay?: string,
  offsetRows = 0,
): { row: number; timestamp: number } => {
  const totalRows = 24 * FH;
  const rowHeight = gridRect.height / totalRows;
  const pointerRows = (clientY - gridRect.top) / rowHeight;
  // Rounding near the bottom can otherwise wrap the minutes back to 23:00.
  const slot = Math.min(totalRows - 1, Math.max(0, Math.round(pointerRows - offsetRows)));
  const hours = Math.floor(slot / FH);
  const minutes = Math.floor((slot % FH) * (60 / FH));

  let date: Date;
  if (targetDay) {
    const [year, month, day] = targetDay.split('-').map(Number);
    date = new Date(year, month - 1, day, hours, minutes);
  } else {
    date = new Date();
    date.setHours(hours, minutes, 0, 0);
  }
  return { row: slot + 1, timestamp: date.getTime() };
};

export const calculateTimeFromYPosition = (
  clientY: number,
  gridRect: DOMRect,
  targetDay?: string,
): number => getScheduleGridPosition(clientY, gridRect, targetDay).timestamp;

/**
 * Calculates time from a drag event on the schedule grid
 * @param event - Mouse or touch event
 * @param gridElement - The grid container element
 * @param targetDay - The target day in YYYY-MM-DD format (optional)
 * @returns Timestamp in milliseconds or null if calculation fails
 */
export const calculateDropTimeFromEvent = (
  event: MouseEvent | TouchEvent,
  gridElement: HTMLElement | null,
  targetDay?: string,
): number | null => {
  if (!gridElement) {
    return null;
  }

  // Get mouse/touch position
  const clientY = 'touches' in event ? event.touches[0].clientY : event.clientY;

  // Get the grid's bounding rectangle
  const gridRect = gridElement.getBoundingClientRect();

  return calculateTimeFromYPosition(clientY, gridRect, targetDay);
};

/**
 * The step a block moves or resizes in: quarter hours, or the 5-minute rows
 * while Alt is held.
 */
export const getScheduleSnapMinutes = (isFineSnap: boolean): number =>
  isFineSnap ? SCHEDULE_FINE_SNAP_MINUTES : SCHEDULE_SNAP_MINUTES;

/**
 * The 1-based grid row the top of a block lands on while it is dragged: the
 * pointer stays `rowOffset` rows below the block's top, and the top snaps to
 * `snapMinutes`, so by default a block moves in quarter-hour steps.
 * @param relativeY - Pointer Y relative to the grid's top edge, in px
 * @param rowHeight - Height of one 5-minute grid row, in px
 * @param rowOffset - Rows between the block's top and the pointer
 * @param snapMinutes - Step the top snaps to, a multiple of the 5-minute rows
 */
export const getSnappedDragTopRow = (
  relativeY: number,
  rowHeight: number,
  rowOffset: number,
  snapMinutes: number = SCHEDULE_SNAP_MINUTES,
): number => {
  const snapRows = snapMinutes / MINUTES_PER_ROW;
  const pointerRow = relativeY / rowHeight;
  const topRow = pointerRow - rowOffset;
  const snappedTopRow = Math.round(topRow / snapRows) * snapRows;
  return Math.min(Math.max(snappedTopRow, 0), ROWS_PER_DAY - snapRows) + 1;
};

/**
 * Where a block's end lands while its bottom edge is dragged: on a
 * `snapMinutes` line (by default a quarter hour), at least the first one that
 * leaves the block SCHEDULE_MIN_RESIZE_MINUTES long, and at most midnight. A
 * block starting in the last minutes of the day can end no earlier than
 * midnight, where its first segment already ends.
 * @param startMinutes - Minute of the day the block starts at
 * @param draggedEndMinutes - Minute of the day under the dragged edge
 * @param snapMinutes - Step the end snaps to
 * @param isFixedStart - False for a block the app places by itself, such as the
 * first one of today, which starts now: its length snaps instead of its end
 */
export const getSnappedResizeEndMinutes = (
  startMinutes: number,
  draggedEndMinutes: number,
  snapMinutes: number = SCHEDULE_SNAP_MINUTES,
  isFixedStart: boolean = true,
): number => {
  const origin = isFixedStart ? 0 : startMinutes;
  const toStep = (minutes: number, round: (steps: number) => number): number => {
    const snappedLength = round((minutes - origin) / snapMinutes) * snapMinutes;
    return origin + snappedLength;
  };
  const snappedEnd = toStep(draggedEndMinutes, Math.round);
  const minEnd = toStep(startMinutes + SCHEDULE_MIN_RESIZE_MINUTES, Math.ceil);
  return Math.min(Math.max(snappedEnd, minEnd), MINUTES_PER_DAY);
};
