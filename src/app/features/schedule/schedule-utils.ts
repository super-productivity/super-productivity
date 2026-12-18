import { FH, SCHEDULE_SNAP_MINUTES } from './schedule.const';

/** A resized block is at least this long, like the estimate it saves. */
export const SCHEDULE_MIN_RESIZE_MINUTES = 5;

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_ROW = 60 / FH;
const SNAP_ROWS = SCHEDULE_SNAP_MINUTES / MINUTES_PER_ROW;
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
 * The 1-based grid row the top of a block lands on while it is dragged: the
 * pointer stays `rowOffset` rows below the block's top, and the top snaps to
 * SCHEDULE_SNAP_MINUTES, so a block moves in quarter-hour steps.
 * @param relativeY - Pointer Y relative to the grid's top edge, in px
 * @param rowHeight - Height of one 5-minute grid row, in px
 * @param rowOffset - Rows between the block's top and the pointer
 */
export const getSnappedDragTopRow = (
  relativeY: number,
  rowHeight: number,
  rowOffset: number,
): number => {
  const pointerRow = relativeY / rowHeight;
  const topRow = pointerRow - rowOffset;
  const snappedTopRow = Math.round(topRow / SNAP_ROWS) * SNAP_ROWS;
  return Math.min(Math.max(snappedTopRow, 0), ROWS_PER_DAY - SNAP_ROWS) + 1;
};

/**
 * Where a block's end lands while its bottom edge is dragged: on a
 * quarter-hour line, at most midnight, and at least the first line that leaves
 * the block SCHEDULE_MIN_RESIZE_MINUTES long. Just before midnight, where no
 * such line is left, the block keeps that length.
 * @param startMinutes - Minute of the day the block starts at
 * @param draggedEndMinutes - Minute of the day under the dragged edge
 */
export const getSnappedResizeEndMinutes = (
  startMinutes: number,
  draggedEndMinutes: number,
): number => {
  const snappedEnd =
    Math.round(draggedEndMinutes / SCHEDULE_SNAP_MINUTES) * SCHEDULE_SNAP_MINUTES;
  const shortestEnd = startMinutes + SCHEDULE_MIN_RESIZE_MINUTES;
  const firstLineAfterShortestEnd =
    Math.ceil(shortestEnd / SCHEDULE_SNAP_MINUTES) * SCHEDULE_SNAP_MINUTES;
  const minEnd = Math.min(
    firstLineAfterShortestEnd,
    Math.max(MINUTES_PER_DAY, shortestEnd),
  );
  return Math.min(Math.max(snappedEnd, minEnd), Math.max(MINUTES_PER_DAY, minEnd));
};
