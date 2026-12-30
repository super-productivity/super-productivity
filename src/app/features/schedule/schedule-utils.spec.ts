import { calculateTimeFromYPosition } from './schedule-utils';
import { FH } from './schedule.const';

describe('calculateTimeFromYPosition', () => {
  it('keeps the day panel on the final slot through the bottom edge', () => {
    const grid = new DOMRect(0, -1682, 312, 24 * FH * 9);
    for (const y of [grid.bottom - 9, grid.bottom - 2, grid.bottom]) {
      expect(calculateTimeFromYPosition(y, grid, '2026-01-05')).toBe(
        new Date(2026, 0, 5, 23, 55).getTime(),
      );
    }
  });
});
