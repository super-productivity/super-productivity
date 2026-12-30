import { FH } from '../schedule.const';

export interface PlaceholderInfo {
  style: string;
  time: string;
  date: string;
  /**
   * The duration the user dragged out, in ms; null for a plain click or hover,
   * where the block shows the default duration and an existing task keeps its
   * own estimate.
   */
  durationMs: number | null;
}

/** Placeholder starts and ends snap to this step. */
export const PLACEHOLDER_SNAP_MINUTES = 15;
/** Length of the block a hover or plain click shows. */
export const DEFAULT_PLACEHOLDER_DURATION_MINUTES = 30;

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_ROW = 60 / FH;

export type PlaceholderCalculationContext = {
  readonly event: MouseEvent;
  readonly gridElement: HTMLElement;
  readonly days: readonly string[];
};

/** The column a pointer is over and the minute of the day under it. */
export interface GridPointerPosition {
  readonly date: string;
  readonly gridColumn: number;
  readonly minutes: number;
}

/**
 * Where on the grid a pointer event over a day column points to, or null when
 * the event is not over a day column.
 */
export const getGridPointerPosition = (
  ctx: PlaceholderCalculationContext,
): GridPointerPosition | null => {
  const target = ctx.event.target;
  if (!(target instanceof HTMLElement) || !target.classList.contains('col')) {
    return null;
  }
  const gridColumn = Number.parseInt(target.style.gridColumnStart || '', 10);
  const date = ctx.days[gridColumn - 2];
  if (Number.isNaN(gridColumn) || !date) {
    return null;
  }
  const minutes = getMinutesAtClientY(ctx.event.clientY, ctx.gridElement);
  return minutes === null ? null : { date, gridColumn, minutes };
};

/** The minute of the day at a viewport y coordinate on the grid. */
export const getMinutesAtClientY = (
  clientY: number,
  gridElement: HTMLElement,
): number | null => {
  const rowHeightPx = Number.parseFloat(
    window.getComputedStyle(gridElement).gridTemplateRows,
  );
  if (!Number.isFinite(rowHeightPx) || rowHeightPx <= 0) {
    return null;
  }
  const offsetPx = clientY - gridElement.getBoundingClientRect().top;
  return clampMinutes((offsetPx / rowHeightPx) * MINUTES_PER_ROW);
};

/** The block a hover or plain click shows: the default duration, snapped. */
export const getClickRange = (
  minutes: number,
): { startMinutes: number; durationMinutes: number } => {
  const startMinutes = Math.min(
    floorToSnap(minutes),
    MINUTES_PER_DAY - DEFAULT_PLACEHOLDER_DURATION_MINUTES,
  );
  return { startMinutes, durationMinutes: DEFAULT_PLACEHOLDER_DURATION_MINUTES };
};

/**
 * The block between where a drag started and where the pointer is now. It
 * always covers the snapped slot the drag started in, so dragging up and down
 * both work, and it is never shorter than one snap step.
 */
export const getDragRange = (
  anchorMinutes: number,
  currentMinutes: number,
): { startMinutes: number; durationMinutes: number } => {
  const anchorStart = floorToSnap(anchorMinutes);
  const anchorEnd = Math.min(anchorStart + PLACEHOLDER_SNAP_MINUTES, MINUTES_PER_DAY);
  const startMinutes = Math.min(anchorStart, floorToSnap(currentMinutes));
  const endMinutes = Math.max(anchorEnd, ceilToSnap(currentMinutes));
  return { startMinutes, durationMinutes: endMinutes - startMinutes };
};

export const buildPlaceholder = (
  position: Pick<GridPointerPosition, 'date' | 'gridColumn'>,
  range: { startMinutes: number; durationMinutes: number },
  isDurationChosen: boolean,
): PlaceholderInfo => {
  const rowsBefore = range.startMinutes / MINUTES_PER_ROW;
  const startRow = rowsBefore + 1;
  const rowSpan = range.durationMinutes / MINUTES_PER_ROW;
  const hours = Math.floor(range.startMinutes / 60);
  const minutes = range.startMinutes % 60;
  return {
    style: `grid-row: ${startRow} / span ${rowSpan}; grid-column: ${position.gridColumn} / span 1`,
    time: `${hours}:${minutes.toString().padStart(2, '0')}`,
    date: position.date,
    durationMs: isDurationChosen ? range.durationMinutes * 60 * 1000 : null,
  };
};

export const calculatePlaceholderForGridMove = (
  ctx: PlaceholderCalculationContext,
): PlaceholderInfo | null => {
  const position = getGridPointerPosition(ctx);
  return position
    ? buildPlaceholder(position, getClickRange(position.minutes), false)
    : null;
};

const floorToSnap = (minutes: number): number =>
  Math.floor(minutes / PLACEHOLDER_SNAP_MINUTES) * PLACEHOLDER_SNAP_MINUTES;

const ceilToSnap = (minutes: number): number =>
  Math.min(
    Math.ceil(minutes / PLACEHOLDER_SNAP_MINUTES) * PLACEHOLDER_SNAP_MINUTES,
    MINUTES_PER_DAY,
  );

const clampMinutes = (minutes: number): number =>
  Math.min(Math.max(minutes, 0), MINUTES_PER_DAY - 1);
