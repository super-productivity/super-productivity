import { FH, SCHEDULE_FINE_SNAP_MINUTES, SCHEDULE_SNAP_MINUTES } from './schedule.const';

/** A resized block is at least this long, like the estimate it saves. */
export const SCHEDULE_MIN_RESIZE_MINUTES = 5;

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_ROW = 60 / FH;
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
 */
export const getSnappedResizeEndMinutes = (
  startMinutes: number,
  draggedEndMinutes: number,
  snapMinutes: number = SCHEDULE_SNAP_MINUTES,
): number => {
  const snappedEnd = Math.round(draggedEndMinutes / snapMinutes) * snapMinutes;
  const shortestEnd = startMinutes + SCHEDULE_MIN_RESIZE_MINUTES;
  const minEnd = Math.ceil(shortestEnd / snapMinutes) * snapMinutes;
  return Math.min(Math.max(snappedEnd, minEnd), MINUTES_PER_DAY);
};
