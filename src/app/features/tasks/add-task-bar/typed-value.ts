import { ShortSyntaxConfig } from '../../config/global-config.model';
import { ShortSyntaxRange } from '../short-syntax';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getDiffInDays } from '../../../util/get-diff-in-days';

export type DateField = 'due' | 'deadline';
/** The fields whose value can be typed into the title after a symbol. */
export type TypedField = DateField | 'tags' | 'project' | 'section';

export const TYPED_FIELD_SYMBOL: Record<TypedField, string> = {
  due: '@',
  deadline: '!',
  tags: '#',
  project: '+',
  section: '/',
};

/** A value the user is typing, like the `@tom` of "Call Anna @tom". */
export interface TypedValue {
  field: TypedField;
  /** Position of the symbol. */
  start: number;
  /** The text between the symbol and the caret. */
  query: string;
}

const isFieldTypeable = (field: TypedField, cfg: ShortSyntaxConfig): boolean => {
  switch (field) {
    case 'due':
      return cfg.isEnableDue;
    case 'deadline':
      return !!cfg.isEnableDeadline;
    case 'tags':
      return cfg.isEnableTag;
    case 'project':
    // A section is part of the project syntax
    case 'section':
      return cfg.isEnableProject;
  }
};

/**
 * The value being typed at the caret, or null. A symbol counts only at the start
 * of a word ("max@example.com" and "C++" are plain text) and only while something
 * other than a space follows it ("5 + 3").
 */
export const getTypedValueAt = (
  text: string,
  caret: number,
  cfg: ShortSyntaxConfig,
): TypedValue | null => {
  const fields = (Object.keys(TYPED_FIELD_SYMBOL) as TypedField[]).filter((field) =>
    isFieldTypeable(field, cfg),
  );
  for (let start = caret - 1; start >= 0; start--) {
    const field = fields.find((f) => TYPED_FIELD_SYMBOL[f] === text[start]);
    if (field && (start === 0 || /\s/.test(text[start - 1]))) {
      const query = text.slice(start + 1, caret);
      return /^\s/.test(query) ? null : { field, start, query };
    }
  }
  return null;
};

/** How many characters of a typed date's query the parser has read as a date. */
export const getReadLength = (
  text: string,
  { field, start, query }: TypedValue,
  ranges: ShortSyntaxRange[],
): number => {
  const queryStart = start + 1;
  let end = start;
  for (const range of ranges) {
    if (range.type !== field || range.end <= end) {
      continue;
    }
    if (range.start > end && text.slice(end, range.start).trim()) {
      break;
    }
    end = range.end;
  }
  return Math.min(Math.max(end - queryStart, 0), query.length);
};

export interface TypedDate {
  /** Everything typed is read as a date, so Enter adds the task. */
  isComplete: boolean;
  /**
   * The typed day ("tomorrow", "every friday"), which stays when a time is picked.
   * Null when the text does not tell it apart from the time ("3pm tomorrow").
   */
  dayPart: string | null;
  /** The part that is not read as a date, or not yet ("tom", "3p"). */
  rest: string;
  /** The clock times a typed hour can stand for, the more likely one first. */
  times: string[];
}

const TRAILING_TIME_REG_EX = /(?:^|\s+)(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:[ap]m?)?$/i;
const HOUR_REG_EX = /^(?:at\s+)?(\d{1,2})(?::([0-5]\d))?\s?(?:([ap])m?)?$/i;

const toClockStr = (hours: number, minutes: string = '00'): string =>
  `${`${hours}`.padStart(2, '0')}:${minutes}`;

/** "3", "3p" or "3:30" as clock times; empty when the text says it all or is no hour. */
export const getTimesForHour = (typed: string, is24HourFormat: boolean): string[] => {
  const [, hourStr, minutes, meridiem] = HOUR_REG_EX.exec(typed) ?? [];
  const hour = +(hourStr ?? 0);
  // With minutes, a 24-hour clock is precise: "3:30" is at night
  if (hour < 1 || hour > 12 || (minutes && is24HourFormat && !meridiem)) {
    return [];
  }
  const am = toClockStr(hour % 12, minutes);
  const pm = toClockStr((hour % 12) + 12, minutes);
  if (meridiem) {
    return [meridiem.toLowerCase() === 'a' ? am : pm];
  }
  return hour >= 7 && hour < 12 ? [am, pm] : [pm, am];
};

/**
 * Takes a typed date apart. `readLength` and `time` are what the parser made of it.
 * The parser reads a bare "3" as 3 at night, so an hour like that stays open.
 */
export const readTypedDate = (
  query: string,
  readLength: number,
  time: string | null,
  is24HourFormat: boolean,
): TypedDate => {
  const read = query.slice(0, readLength).trim();
  const rest = query.slice(readLength).trim();
  const day = time ? read.replace(TRAILING_TIME_REG_EX, '') : read;
  const typedTime = read.slice(day.length).trim();
  let times: string[] = [];
  if (rest) {
    times = read && time ? [] : getTimesForHour(rest, is24HourFormat);
  } else if (!/[ap]m?$/i.test(typedTime)) {
    times = getTimesForHour(typedTime, is24HourFormat);
  }
  return {
    isComplete: !!read && !rest && !times.length,
    dayPart: read && time && !typedTime ? null : day,
    rest,
    times,
  };
};

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

/**
 * The text that the short syntax reads as `dayStr`. English, which it always reads.
 * It counts from the calendar day of `now`, not from a custom day start.
 */
export const getTypedDay = (dayStr: string, now: Date): string => {
  const day = dateStrToUtcDate(dayStr);
  const daysAhead = getDiffInDays(now, day);
  if (daysAhead === 0) {
    return 'today';
  }
  if (daysAhead === 1) {
    return 'tomorrow';
  }
  // today's own weekday would mean the one next week
  return daysAhead > 1 && daysAhead < 7 ? WEEKDAYS[day.getDay()] : dayStr;
};

/** The text that the short syntax reads as `time` ("15:00"). */
export const getTypedTime = (time: string, is24HourFormat: boolean): string => {
  if (is24HourFormat) {
    return time;
  }
  const [hours, minutes] = time.split(':').map(Number);
  const minutesStr = minutes ? `:${`${minutes}`.padStart(2, '0')}` : '';
  return `${hours % 12 || 12}${minutesStr}${hours < 12 ? 'am' : 'pm'}`;
};
