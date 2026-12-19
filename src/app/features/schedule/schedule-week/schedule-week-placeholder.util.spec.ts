import { FH } from '../schedule.const';
import {
  calculatePlaceholderForGridMove,
  PlaceholderInfo,
} from './schedule-week-placeholder.util';

describe('calculatePlaceholderForGridMove', () => {
  const ROW_PX = 10;
  let grid: HTMLElement;
  let col: HTMLElement;

  beforeEach(() => {
    grid = document.createElement('div');
    grid.style.display = 'grid';
    grid.style.gridTemplateRows = `repeat(${24 * FH}, ${ROW_PX}px)`;
    col = document.createElement('div');
    col.className = 'col';
    col.style.gridColumn = '2';
    col.style.gridRow = `1 / span ${24 * FH}`;
    grid.appendChild(col);
    document.body.appendChild(grid);
  });

  afterEach(() => grid.remove());

  const placeholderAt = (
    rowIndex0: number,
    isTouchPrimary: boolean,
  ): PlaceholderInfo | null => {
    const rowTopPx = rowIndex0 * ROW_PX;
    return calculatePlaceholderForGridMove({
      event: { target: col, offsetY: rowTopPx + 2 } as unknown as MouseEvent,
      gridElement: grid,
      days: ['2026-12-19'],
      isTouchPrimary,
    });
  };

  for (const isTouchPrimary of [false, true]) {
    describe(isTouchPrimary ? 'touch' : 'mouse', () => {
      it('keeps the block at 00:00 in the first rows of the day', () => {
        for (const rowIndex0 of [0, 1]) {
          const placeholder = placeholderAt(rowIndex0, isTouchPrimary);
          expect(placeholder?.time).toBe('0:00');
          expect(placeholder?.style).toContain('grid-row: 1 / span 6');
          expect(placeholder?.date).toBe('2026-12-19');
        }
      });
    });
  }

  it('keeps placing the mouse block one row above the pointer mid-day', () => {
    // Row 145 (0-based 144) is 12:00; the block starts one row above it.
    expect(placeholderAt(144, false)?.time).toBe('11:55');
  });
});
