import { isClosed, TaskLine } from './task-line';

/** The two ways to write a date: `📅 2026-12-30` and `[due:: 2026-12-30]`. */
export type DateFormat = 'emoji' | 'dataview';
export type DayField = 'scheduled' | 'due' | 'done' | 'cancelled';

const DAY = '\\d{4}-\\d{2}-\\d{2}';
const ID = '[a-zA-Z0-9-_]+';
/** `1h 30m`, and other ways that people and Dataview write it: `1.5h`, `90 min`. */
const TIME = '\\d+(?:[.,]\\d+)? *(?:hours?|hrs?|h|minutes?|mins?|m)';
const DURATION = `${TIME}(?:,? *${TIME})*`;
const TAG_CHAR = '[^\\s!@#$%^&*(),.?":{}|<>]';
/** Source of a pattern for one tag. A number alone (`#123`) is none, as in Obsidian. */
export const TAG = `#(?!\\d+(?!${TAG_CHAR}))${TAG_CHAR}+`;

const emojiField = (symbols: string, value: string): string =>
  `[${symbols}]\\uFE0F? *${value}`;
const inlineField = (key: string, value: string): string =>
  `(?:\\[ *${key}:: *${value} *\\]|\\( *${key}:: *${value} *\\)),?`;

const DAY_FIELDS: Record<DayField, { symbols: string; key: string }> = {
  scheduled: { symbols: '⏳⌛', key: 'scheduled' },
  due: { symbols: '📅📆🗓', key: 'due' },
  done: { symbols: '✅', key: 'completion' },
  cancelled: { symbols: '❌', key: 'cancelled' },
};
const INLINE_KEYS =
  '(?:due|scheduled|start|created|completion|cancelled|repeat|priority|onCompletion|id|dependsOn)';

/** Source of a pattern for every field that Obsidian Tasks knows. */
const KNOWN_FIELD = [
  emojiField('📅📆🗓⏳⌛🛫➕✅❌', DAY),
  emojiField('🔺⏫🔼🔽⏬', ''),
  emojiField('🔁', '[a-zA-Z0-9, !]+'),
  emojiField('🏁', '[a-zA-Z]+'),
  emojiField('🆔', ID),
  emojiField('⛔', `${ID}(?: *, *${ID})*`),
  inlineField(INLINE_KEYS, '[^\\])]*'),
].join('|');

const SPENT = new RegExp(inlineField('spent', DURATION), 'u');
const REPEAT = new RegExp(
  `${emojiField('🔁', '[a-zA-Z0-9]')}|${inlineField('repeat', '[^\\])]+')}`,
  'u',
);
const LAST_TAG_FIELD_OR_COMMENT = new RegExp(
  `(?:\\s*(?:${KNOWN_FIELD}|%%[^%]*%%)|(?:^|\\s+)${TAG})\\s*$`,
  'u',
);
/** The fields that are no part of the title. */
export const TITLE_FIELDS = new RegExp(`${KNOWN_FIELD}|${SPENT.source}`, 'gu');

const dayFieldSource = (field: DayField): string => {
  const { symbols, key } = DAY_FIELDS[field];
  return `${emojiField(symbols, DAY)}|${inlineField(key, `${DAY}[^\\])]*`)}`;
};

const isRealDay = (day: string): boolean => {
  const date = new Date(`${day}T00:00:00Z`);
  return !isNaN(date.getTime()) && date.toISOString().startsWith(day);
};

export const getDay = (line: TaskLine, field: DayField): string | null => {
  const found = new RegExp(dayFieldSource(field), 'u').exec(line.text)?.[0];
  const day = found?.match(DAY)?.[0];
  return day && isRealDay(day) ? day : null;
};

export const isRepeating = (line: TaskLine): boolean => REPEAT.test(line.text);

const withoutDay = (line: TaskLine, field: DayField): TaskLine => {
  const source = `\\s*(?:${dayFieldSource(field)})`;
  return { ...line, text: line.text.replace(new RegExp(source, 'u'), '').trimStart() };
};

/** Ticks or unticks the task. A line that is closed (or open) already stays as it is. */
export const withStatus = (
  line: TaskLine,
  isDone: boolean,
  { doneDay, format }: { doneDay: string | null; format: DateFormat },
): TaskLine => {
  if (isClosed(line) === isDone) {
    return line;
  }
  // Like Obsidian Tasks: an open line can still have the date of an earlier tick.
  const { text } = withoutDay(withoutDay(line, 'done'), 'cancelled');
  const day = format === 'emoji' ? ` ✅ ${doneDay}` : `  [completion:: ${doneDay}]`;
  return {
    ...line,
    status: isDone ? 'x' : ' ',
    text: isDone && doneDay ? text + day : text,
  };
};

/**
 * Adds text in front of the tags, fields and comments at the end: Obsidian Tasks reads
 * from the end of the line and stops at the first thing it doesn't know.
 */
export const insertBeforeFields = (line: TaskLine, added: string): TaskLine => {
  const { text } = line;
  let start = text.length;
  let last = LAST_TAG_FIELD_OR_COMMENT.exec(text);
  while (last) {
    start = last.index;
    last = LAST_TAG_FIELD_OR_COMMENT.exec(text.slice(0, start));
  }
  return {
    ...line,
    text: start
      ? `${text.slice(0, start)} ${added}${text.slice(start)}`
      : `${added} ${text}`,
  };
};

const formatMinutes = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && `${hours}h`, rest && `${rest}m`].filter(Boolean).join(' ');
};

/** Writes the time spent. Less than a minute changes nothing. */
export const withSpent = (line: TaskLine, ms: number): TaskLine => {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return line;
  }
  const spent = formatMinutes(minutes);
  if (!SPENT.test(line.text)) {
    return insertBeforeFields(line, `[spent:: ${spent}]`);
  }
  const text = line.text.replace(SPENT, (old) =>
    old.replace(new RegExp(DURATION), spent),
  );
  return { ...line, text };
};
