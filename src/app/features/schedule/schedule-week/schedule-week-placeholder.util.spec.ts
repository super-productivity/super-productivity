import { FH } from '../schedule.const';
import {
  calculatePlaceholderForGridMove,
  PlaceholderInfo,
} from './schedule-week-placeholder.util';

describe('calculatePlaceholderForGridMove', () => {
  const ROW_PX = 10;
  const TOTAL_ROWS = 24 * FH;
  const DAYS = ['2026-12-18', '2026-12-19'];
  // As in the template, each day column is split into two segments: today's at
  // the current time (12:00 is row 144), other days' at the work start (09:00
  // is row 109). The two split rows differ modulo 3.
  const SPLIT_ROWS = [144, 109];
  // Row 151 is 12:30, below both splits.
  const ROW_12_30 = 151;

  let grid: HTMLElement;
  let segments: { dayIndex: number; startRow: number; endRow: number; el: HTMLElement }[];

  beforeEach(() => {
    grid = document.createElement('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateRows = `repeat(${TOTAL_ROWS}, ${ROW_PX}px)`;
    segments = [];
    SPLIT_ROWS.forEach((splitRow, dayIndex) => {
      for (const [startRow, endRow] of [
        [1, splitRow],
        [splitRow, TOTAL_ROWS + 1],
      ]) {
        const el = document.createElement('div');
        el.className = 'col';
        el.style.gridColumn = `${dayIndex + 2}`;
        el.style.gridRow = `${startRow} / span ${endRow - startRow}`;
        grid.appendChild(el);
        segments.push({ dayIndex, startRow, endRow, el });
      }
    });
    document.body.appendChild(grid);
  });

  afterEach(() => grid.remove());

  /** The placeholder for a pointer in the given grid row of a day's column. */
  const placeholderAt = (
    dayIndex: number,
    gridRow: number,
    isTouchPrimary: boolean,
  ): PlaceholderInfo | null => {
    const segment = segments.find(
      (s) => s.dayIndex === dayIndex && s.startRow <= gridRow && gridRow < s.endRow,
    )!;
    return calculatePlaceholderForGridMove({
      event: {
        target: segment.el,
        offsetY: (gridRow - segment.startRow + 0.5) * ROW_PX,
      } as unknown as MouseEvent,
      gridElement: grid,
      days: DAYS,
      isTouchPrimary,
    });
  };

  it('snaps a touch to the same time in today’s column as in another day’s', () => {
    expect(placeholderAt(0, ROW_12_30, true)).toEqual(
      jasmine.objectContaining({ time: '12:15', date: DAYS[0] }),
    );
    expect(placeholderAt(1, ROW_12_30, true)).toEqual(
      jasmine.objectContaining({ time: '12:15', date: DAYS[1] }),
    );
  });

  it('snaps a touch to quarter hours above and below the split in every column', () => {
    // Rows 1 and 2 are left out: their touch rows lie above the grid (#12557).
    for (let gridRow = 3; gridRow <= TOTAL_ROWS; gridRow++) {
      const today = placeholderAt(0, gridRow, true)!.time;
      const tomorrow = placeholderAt(1, gridRow, true)!.time;
      expect(today).withContext(`row ${gridRow}`).toBe(tomorrow);
      expect(Number(today.split(':')[1]) % 15)
        .withContext(`row ${gridRow}`)
        .toBe(0);
    }
  });

  it('keeps the mouse block one row above the pointer in every column', () => {
    expect(placeholderAt(0, ROW_12_30, false)?.time).toBe('12:25');
    expect(placeholderAt(1, ROW_12_30, false)?.time).toBe('12:25');
  });
});
