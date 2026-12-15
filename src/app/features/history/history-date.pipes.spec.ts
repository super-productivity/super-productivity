import { HistoryDayLabelPipe, HistoryWeekRangePipe } from './history-date.pipes';

// Intl separates range parts with a thin or normal space depending on the ICU
// version; compare with plain spaces.
const normalizeSpaces = (s: string): string => s.replace(/[   ]/g, ' ');

describe('HistoryDayLabelPipe', () => {
  const pipe = new HistoryDayLabelPipe();

  it('names weekday, month and day', () => {
    expect(pipe.transform('2026-05-06', 'en-US')).toBe('Wed, May 6');
  });

  it('follows the text locale', () => {
    expect(pipe.transform('2026-05-06', 'de-DE')).toBe('Mi., 6. Mai');
  });
});

describe('HistoryWeekRangePipe', () => {
  const pipe = new HistoryWeekRangePipe();

  it('names the month once for a week within one month', () => {
    expect(
      normalizeSpaces(
        pipe.transform({ startDateStr: '2026-05-04', endDateStr: '2026-05-10' }, 'en-US'),
      ),
    ).toBe('May 4 – 10');
  });

  it('names both months for a week crossing a month boundary (#9950)', () => {
    expect(
      normalizeSpaces(
        pipe.transform({ startDateStr: '2026-04-27', endDateStr: '2026-05-03' }, 'en-US'),
      ),
    ).toBe('Apr 27 – May 3');
  });
});
