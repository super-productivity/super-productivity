import { FH, SCHEDULE_SNAP_MINUTES } from './schedule.const';

/** A resized block is at least this long, like the estimate it saves. */
export const SCHEDULE_MIN_RESIZE_MINUTES = 5;

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_ROW = 60 / FH;
const SNAP_ROWS = SCHEDULE_SNAP_MINUTES / MINUTES_PER_ROW;
const ROWS_PER_DAY = 24 * FH;

/**
 * Calculates a timestamp from a Y position relative to the schedule grid
 * @param clientY - The Y position (from mouse/touch event)
 * @param gridRect - The bounding rectangle of the grid container
 * @param targetDay - The target day in YYYY-MM-DD format (optional, defaults to today)
 * @returns Timestamp in milliseconds or null if calculation fails
 */
export const calculateTimeFromYPosition = (
  clientY: number,
  gridRect: DOMRect,
  targetDay?: string,
): number | null => {
  const relativeY = clientY - gridRect.top;

  // Calculate which row/time this corresponds to
  const totalRows = 24 * FH; // Total rows = 24 hours * FH rows per hour
  const rowHeight = gridRect.height / totalRows;

  // Calculate row index (grid rows start at 1, not 0)
  const rowIndex = Math.round(relativeY / rowHeight) + 1;

  // Convert row to time
  // The row needs to be adjusted by -1 because CSS grid rows are 1-indexed
  const hours = Math.floor((rowIndex - 1) / FH);
  const minutes = Math.floor(((rowIndex - 1) % FH) * (60 / FH));

  // Clamp to valid time range (0-23 hours, 0-59 minutes)
  const clampedHours = Math.max(0, Math.min(23, hours));
  const clampedMinutes = Math.max(0, Math.min(59, minutes));

  // Create date with the calculated time
  let targetDate: Date;

  if (targetDay) {
    // Parse the target day if provided
    const [year, month, day] = targetDay.split('-').map(Number);
    targetDate = new Date(year, month - 1, day, clampedHours, clampedMinutes);
  } else {
    // Use today if no target day specified
    const today = new Date();
    targetDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      clampedHours,
      clampedMinutes,
    );
  }

  return targetDate.getTime();
};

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
