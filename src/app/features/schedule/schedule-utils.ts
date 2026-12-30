import { FH } from './schedule.const';

/**
 * The part of a schedule grid that shows the day. A block reaching past
 * midnight adds rows below it, and measuring the whole grid would stretch
 * every row by them: the block would then move back up, the grid shrink,
 * and the two take turns on every scroll.
 */
export const getDayRect = (gridContainer: HTMLElement): DOMRect => {
  const rect = gridContainer.getBoundingClientRect();
  const rowHeight = Number.parseFloat(getComputedStyle(gridContainer).gridTemplateRows);
  const dayHeight = rowHeight * 24 * FH;
  return Number.isFinite(dayHeight)
    ? new DOMRect(rect.x, rect.y, rect.width, dayHeight)
    : rect;
};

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
