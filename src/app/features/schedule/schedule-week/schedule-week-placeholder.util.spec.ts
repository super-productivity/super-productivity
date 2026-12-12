import {
  buildPlaceholder,
  getClickRange,
  getDragRange,
  getGridPointerPosition,
} from './schedule-week-placeholder.util';

const at = (hours: number, minutes = 0): number => {
  const hourMinutes = hours * 60;
  return hourMinutes + minutes;
};

describe('schedule-week-placeholder.util', () => {
  describe('getClickRange', () => {
    it('snaps the start down to 15 minutes and uses the 30-minute default', () => {
      expect(getClickRange(at(9, 14))).toEqual({
        startMinutes: at(9),
        durationMinutes: 30,
      });
    });

    it('keeps the block inside the day', () => {
      expect(getClickRange(at(23, 50))).toEqual({
        startMinutes: at(23, 30),
        durationMinutes: 30,
      });
    });
  });

  describe('getDragRange', () => {
    it('extends down to the next 15-minute step below the pointer', () => {
      expect(getDragRange(at(9, 5), at(10, 20))).toEqual({
        startMinutes: at(9),
        durationMinutes: 90,
      });
    });

    it('keeps the slot the drag started in when dragging up', () => {
      expect(getDragRange(at(10, 5), at(9, 20))).toEqual({
        startMinutes: at(9, 15),
        durationMinutes: 60,
      });
    });

    it('is at least one step long', () => {
      expect(getDragRange(at(9, 5), at(9, 6))).toEqual({
        startMinutes: at(9),
        durationMinutes: 15,
      });
    });

    it('ends at midnight at the latest', () => {
      expect(getDragRange(at(23), at(24) - 1)).toEqual({
        startMinutes: at(23),
        durationMinutes: 60,
      });
    });
  });

  describe('buildPlaceholder', () => {
    it('maps minutes to 5-minute grid rows', () => {
      expect(
        buildPlaceholder(
          { date: '2026-12-10', gridColumn: 3 },
          { startMinutes: at(9, 15), durationMinutes: 90 },
          true,
        ),
      ).toEqual({
        style: 'grid-row: 112 / span 18; grid-column: 3 / span 1',
        time: '9:15',
        date: '2026-12-10',
        durationMs: 90 * 60 * 1000,
      });
    });

    it('leaves the duration unset when the user did not choose it', () => {
      expect(
        buildPlaceholder(
          { date: '2026-12-10', gridColumn: 2 },
          { startMinutes: 0, durationMinutes: 30 },
          false,
        ).durationMs,
      ).toBeNull();
    });
  });

  describe('getGridPointerPosition', () => {
    let grid: HTMLElement;
    let col: HTMLElement;

    beforeEach(() => {
      grid = document.createElement('div');
      grid.style.display = 'grid';
      grid.style.gridTemplateRows = 'repeat(288, 10px)';
      grid.style.position = 'fixed';
      grid.style.top = '0';
      col = document.createElement('div');
      col.className = 'col';
      col.style.gridColumn = '3';
      grid.appendChild(col);
      document.body.appendChild(grid);
    });

    afterEach(() => grid.remove());

    const eventAt = (target: HTMLElement, clientY: number): MouseEvent => {
      const event = new MouseEvent('mousemove', { clientY });
      Object.defineProperty(event, 'target', { value: target });
      return event;
    };

    it('reads the day from the column and the minute from the pointer height', () => {
      // 12 rows of 10px per hour: 9:30 is 114 rows down
      const position = getGridPointerPosition({
        event: eventAt(col, 1140),
        gridElement: grid,
        days: ['2026-12-09', '2026-12-10'],
      });
      expect(position).toEqual({ date: '2026-12-10', gridColumn: 3, minutes: 570 });
    });

    it('ignores pointers that are not over a day column', () => {
      expect(
        getGridPointerPosition({
          event: eventAt(grid, 100),
          gridElement: grid,
          days: ['2026-12-09', '2026-12-10'],
        }),
      ).toBeNull();
    });
  });
});
