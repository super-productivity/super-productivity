import { ShortSyntaxConfig } from '../../config/global-config.model';
import { ShortSyntaxRange } from '../short-syntax';
import {
  getReadLength,
  getTimesForHour,
  getTypedDay,
  getTypedTime,
  getTypedValueAt,
  readTypedDate,
  TypedDate,
} from './typed-value';

const ALL_ENABLED: ShortSyntaxConfig = {
  isEnableTag: true,
  isEnableDue: true,
  isEnableDeadline: true,
  isEnableProject: true,
};
const PARENT_ENABLED = { ...ALL_ENABLED, isEnableSubTask: true } as ShortSyntaxConfig;

describe('getTypedValueAt', () => {
  const getAtEnd = (
    text: string,
    cfg: ShortSyntaxConfig = ALL_ENABLED,
  ): ReturnType<typeof getTypedValueAt> => getTypedValueAt(text, text.length, cfg);

  it('finds the value at the end of the text', () => {
    expect(getAtEnd('@tom')).toEqual({ field: 'due', start: 0, query: 'tom' });
    expect(getAtEnd('Call #')).toEqual({ field: 'tags', start: 5, query: '' });
    expect(getAtEnd('Call +Open so')).toEqual({
      field: 'project',
      start: 5,
      query: 'Open so',
    });
    expect(getAtEnd('Call !fri')).toEqual({ field: 'deadline', start: 5, query: 'fri' });
    expect(
      getAtEnd('Call >Parent', PARENT_ENABLED) as unknown as {
        field: string;
        start: number;
        query: string;
      } | null,
    ).toEqual({
      field: 'parent',
      start: 5,
      query: 'Parent',
    });
  });

  it('finds the last of several values', () => {
    expect(getAtEnd('Call #calls @tomorrow 3')).toEqual({
      field: 'due',
      start: 12,
      query: 'tomorrow 3',
    });
  });

  it('reads up to the caret only', () => {
    expect(getTypedValueAt('Call @tom Anna', 9, ALL_ENABLED)?.query).toBe('tom');
    expect(getTypedValueAt('Call @tom Anna', 4, ALL_ENABLED)).toBeNull();
  });

  it('ignores symbols that are part of the title', () => {
    expect(getAtEnd('Mail max@example.com')).toBeNull();
    expect(getAtEnd('Learn C++')).toBeNull();
    expect(getAtEnd('Solve 5 + 3')).toBeNull();
    expect(getAtEnd('Meet @ work')).toBeNull();
  });

  it('ignores disabled syntax', () => {
    expect(getAtEnd('Call !fri', { ...ALL_ENABLED, isEnableDeadline: false })).toBeNull();
    expect(getAtEnd('Call @fri', { ...ALL_ENABLED, isEnableDue: false })).toBeNull();
    expect(getAtEnd('Call #a', { ...ALL_ENABLED, isEnableTag: false })).toBeNull();
    expect(getAtEnd('Call +a', { ...ALL_ENABLED, isEnableProject: false })).toBeNull();
    expect(getAtEnd('Call >Parent')).toBeNull();
    expect(
      getAtEnd('Call >Parent', {
        ...PARENT_ENABLED,
        isEnableSubTask: false,
      } as ShortSyntaxConfig),
    ).toBeNull();
  });
});

describe('getReadLength', () => {
  const text = 'Call @tomorrow 3pm';
  const typed = { field: 'due', start: 5, query: 'tomorrow 3pm' } as const;
  const range = (
    start: number,
    end: number,
    type: ShortSyntaxRange['type'] = 'due',
  ): ShortSyntaxRange => ({ start, end, type }) as ShortSyntaxRange;

  it('counts from the symbol', () => {
    expect(getReadLength(text, typed, [range(5, 14)])).toBe('tomorrow'.length);
    expect(getReadLength(text, typed, [range(5, 18)])).toBe('tomorrow 3pm'.length);
  });

  it('joins ranges with only space in between', () => {
    expect(getReadLength(text, typed, [range(5, 14), range(15, 18)])).toBe(12);
    expect(
      getReadLength('Call @tomorrow or 3pm', { ...typed, query: 'tomorrow or 3pm' }, [
        range(5, 14),
        range(18, 21),
      ]),
    ).toBe('tomorrow'.length);
  });

  it('is 0 for other values and unread text', () => {
    expect(getReadLength(text, typed, [])).toBe(0);
    expect(getReadLength(text, typed, [range(5, 14, 'tag')])).toBe(0);
  });
});

describe('getTimesForHour', () => {
  it('offers both halves of the day, the likelier one first', () => {
    expect(getTimesForHour('3', false)).toEqual(['15:00', '03:00']);
    expect(getTimesForHour('at 9', false)).toEqual(['09:00', '21:00']);
    expect(getTimesForHour('12', false)).toEqual(['12:00', '00:00']);
    expect(getTimesForHour('3:30', false)).toEqual(['15:30', '03:30']);
  });

  it('completes a started am or pm', () => {
    expect(getTimesForHour('3p', false)).toEqual(['15:00']);
    expect(getTimesForHour('12 a', true)).toEqual(['00:00']);
  });

  it('leaves precise times and other text alone', () => {
    expect(getTimesForHour('3:30', true)).toEqual([]);
    expect(getTimesForHour('15', true)).toEqual([]);
    expect(getTimesForHour('0', true)).toEqual([]);
    expect(getTimesForHour('3m', true)).toEqual([]);
    expect(getTimesForHour('tom', true)).toEqual([]);
  });
});

describe('readTypedDate', () => {
  const read = (query: string, readPart: string, time: string | null = null): TypedDate =>
    readTypedDate(query, readPart.length, time, false);

  it('is complete once all is read', () => {
    expect(read('tomorrow', 'tomorrow')).toEqual({
      isComplete: true,
      dayPart: 'tomorrow',
      rest: '',
      times: [],
    });
    expect(read('tomorrow 3pm', 'tomorrow 3pm', '15:00')).toEqual({
      isComplete: true,
      dayPart: 'tomorrow',
      rest: '',
      times: [],
    });
  });

  it('is not complete while a part is unread', () => {
    expect(read('tom', '')).toEqual({
      isComplete: false,
      dayPart: '',
      rest: 'tom',
      times: [],
    });
    expect(read('tomorrow 3', 'tomorrow')).toEqual({
      isComplete: false,
      dayPart: 'tomorrow',
      rest: '3',
      times: ['15:00', '03:00'],
    });
  });

  it('keeps a bare hour open, which the parser reads as one at night', () => {
    expect(read('3', '3', '03:00')).toEqual({
      isComplete: false,
      dayPart: '',
      rest: '',
      times: ['15:00', '03:00'],
    });
    expect(read('tomorrow at 3', 'tomorrow at 3', '03:00').times).toEqual([
      '15:00',
      '03:00',
    ]);
    expect(read('tomorrow 15', 'tomorrow 15', '15:00').isComplete).toBeTrue();
  });

  it('knows no day part when the time comes first', () => {
    expect(read('3pm tomorrow', '3pm tomorrow', '15:00')).toEqual({
      isComplete: true,
      dayPart: null,
      rest: '',
      times: [],
    });
  });
});

describe('getTypedDay', () => {
  // A Friday
  const NOW = new Date(2026, 9, 2, 10, 0, 0);

  it('names the next days and dates others', () => {
    expect(getTypedDay('2026-10-02', NOW)).toBe('today');
    expect(getTypedDay('2026-10-03', NOW)).toBe('tomorrow');
    expect(getTypedDay('2026-10-04', NOW)).toBe('sunday');
    expect(getTypedDay('2026-10-08', NOW)).toBe('thursday');
    expect(getTypedDay('2026-10-09', NOW)).toBe('2026-10-09');
    expect(getTypedDay('2026-10-01', NOW)).toBe('2026-10-01');
  });
});

describe('getTypedTime', () => {
  it('follows the clock of the app', () => {
    expect(getTypedTime('15:00', true)).toBe('15:00');
    expect(getTypedTime('15:00', false)).toBe('3pm');
    expect(getTypedTime('00:05', false)).toBe('12:05am');
    expect(getTypedTime('12:30', false)).toBe('12:30pm');
  });
});
