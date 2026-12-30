import {
  calculateTimeFromYPosition,
  getScheduleSnapMinutes,
  getSnappedDragTopRow,
  getSnappedResizeEndMinutes,
} from './schedule-utils';
import { FH } from './schedule.const';

const at = (hours: number, minutes = 0): number => {
  const hourMinutes = hours * 60;
  return hourMinutes + minutes;
};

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

describe('getSnappedDragTopRow', () => {
  // 10px per 5-minute row; the pointer is 6 rows below the block's top
  const ROW_HEIGHT = 10;
  const rowsBefore = (hours: number, minutes: number): number => at(hours, minutes) / 5;
  const rowAt = (hours: number, minutes = 0): number => rowsBefore(hours, minutes) + 1;
  const pointerYForTopAt = (hours: number, minutes = 0): number =>
    (rowsBefore(hours, minutes) + 6) * ROW_HEIGHT;

  it('moves the top in quarter-hour steps', () => {
    expect(getSnappedDragTopRow(pointerYForTopAt(14, 5), ROW_HEIGHT, 6)).toBe(rowAt(14));
    expect(getSnappedDragTopRow(pointerYForTopAt(14, 10), ROW_HEIGHT, 6)).toBe(
      rowAt(14, 15),
    );
    expect(getSnappedDragTopRow(pointerYForTopAt(14, 15), ROW_HEIGHT, 6)).toBe(
      rowAt(14, 15),
    );
  });

  it('moves the top in 5-minute steps while Alt is held', () => {
    const fine = getScheduleSnapMinutes(true);
    expect(getSnappedDragTopRow(pointerYForTopAt(14, 5), ROW_HEIGHT, 6, fine)).toBe(
      rowAt(14, 5),
    );
    expect(getSnappedDragTopRow(pointerYForTopAt(14, 7), ROW_HEIGHT, 6, fine)).toBe(
      rowAt(14, 5),
    );
    expect(getSnappedDragTopRow(pointerYForTopAt(24, 30), ROW_HEIGHT, 6, fine)).toBe(
      rowAt(23, 55),
    );
  });

  it('stays within the day', () => {
    expect(getSnappedDragTopRow(0, ROW_HEIGHT, 6)).toBe(rowAt(0));
    expect(getSnappedDragTopRow(pointerYForTopAt(24, 30), ROW_HEIGHT, 6)).toBe(
      rowAt(23, 45),
    );
  });
});

describe('getSnappedResizeEndMinutes', () => {
  it('snaps the end to the nearest quarter hour', () => {
    expect(getSnappedResizeEndMinutes(at(10), at(11, 7))).toBe(at(11));
    expect(getSnappedResizeEndMinutes(at(10), at(11, 8))).toBe(at(11, 15));
  });

  it('snaps the end to the nearest 5 minutes while Alt is held', () => {
    const fine = getScheduleSnapMinutes(true);
    expect(getSnappedResizeEndMinutes(at(10), at(11, 7), fine)).toBe(at(11, 5));
    expect(getSnappedResizeEndMinutes(at(10), at(9), fine)).toBe(at(10, 5));
    expect(getSnappedResizeEndMinutes(at(10, 13), at(10), fine)).toBe(at(10, 20));
  });

  it('keeps the end on a quarter-hour line for a block starting off the grid', () => {
    expect(getSnappedResizeEndMinutes(at(10, 5), at(10, 50))).toBe(at(10, 45));
  });

  it('never ends before the first quarter hour at least 5 minutes after the start', () => {
    expect(getSnappedResizeEndMinutes(at(10), at(9))).toBe(at(10, 15));
    expect(getSnappedResizeEndMinutes(at(10, 5), at(10))).toBe(at(10, 15));
    expect(getSnappedResizeEndMinutes(at(10, 13), at(10))).toBe(at(10, 30));
  });

  it('ends a block starting in the last minutes of the day at midnight', () => {
    expect(getSnappedResizeEndMinutes(at(23, 56), at(23))).toBe(at(24));
  });

  it('snaps the length when the steps are counted from the start', () => {
    const snap = (end: number, step = 15): number =>
      getSnappedResizeEndMinutes(at(10, 7), end, step, at(10, 7));
    expect(snap(at(10, 49))).toBe(at(10, 52));
    expect(snap(at(10, 49), 5)).toBe(at(10, 47));
    expect(snap(at(9))).toBe(at(10, 22));
    expect(getSnappedResizeEndMinutes(at(23, 50), at(24, 30), 15, at(23, 50))).toBe(
      at(24),
    );
  });

  it('never ends after midnight', () => {
    expect(getSnappedResizeEndMinutes(at(23), at(25))).toBe(at(24));
  });
});
