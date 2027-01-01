import { MsTodoImportModel, MsTodoList, MsTodoTask } from './normalized-model';
import { describeRecurrence, mapRecurrence, RawRecurrence } from './map-recurrence';

/** Microsoft Graph `todoTaskList` (fields used). */
export interface RawList {
  id?: string;
  displayName?: string;
  wellknownListName?: string;
}

interface RawChecklistItem {
  id?: string;
  displayName?: string;
  isChecked?: boolean;
  createdDateTime?: string;
  checkedDateTime?: string;
}

/** Microsoft Graph `taskFileAttachment` (fields used). */
export interface RawAttachment {
  name?: string;
}

/** Microsoft Graph `todoTask` (fields used). */
export interface RawTask {
  id?: string;
  title?: string;
  status?: string;
  importance?: string;
  createdDateTime?: string;
  body?: { content?: string; contentType?: string } | null;
  dueDateTime?: { dateTime?: string; timeZone?: string } | null;
  completedDateTime?: { dateTime?: string; timeZone?: string } | null;
  recurrence?: RawRecurrence | null;
  categories?: string[];
  checklistItems?: RawChecklistItem[];
  isReminderOn?: boolean;
  reminderDateTime?: { dateTime?: string; timeZone?: string } | null;
  hasAttachments?: boolean;
  /** loaded separately, only for tasks with attachments */
  attachments?: RawAttachment[];
}

export interface RawGraphData {
  lists: RawList[];
  tasksByListId: Record<string, RawTask[]>;
  /** delta was refused: the lists come from the plain endpoint, which can stop early */
  isMaybeMissingLists?: boolean;
}

// Everything below lands in synced state that every client must replay —
// clamp remote-controlled sizes and reject nonsense dates instead of
// trusting the payload (shared-list members control much of it).
const MAX_TITLE_LEN = 1000;
const MAX_CATEGORY_LEN = 200;
const MAX_NOTES_LEN = 50_000;

export interface ParseStrings {
  untitledList: string;
  untitledTask: string;
  repeats: (rule: string) => string;
}

const DEFAULT_PARSE_STRINGS: ParseStrings = {
  untitledList: 'Untitled list',
  untitledTask: 'Untitled task',
  repeats: (rule) => `Repeats: ${rule}`,
};

const asStr = (v: unknown): string => (typeof v === 'string' ? v : '');

interface Clamped {
  value: string;
  truncated: number;
}

const clamp = (s: string, maxLen: number): Clamped =>
  s.length > maxLen
    ? { value: `${s.slice(0, maxLen)}…`, truncated: 1 }
    : { value: s, truncated: 0 };

const pad = (n: number): string => String(n).padStart(2, '0');

const localDayStr = (ts: number): string => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Shape AND calendar validity (rejects e.g. 2026-99-99). */
const isValidDayStr = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return false;
  }
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * To Do due dates are whole days. Graph returns them either as local midnight
 * in a named zone, or as that midnight converted to UTC (e.g. 23:00 the day
 * before for Berlin). A midnight value is the day itself; any other UTC
 * value is converted to the device's local day.
 */
export const parseDueDay = (due: RawTask['dueDateTime']): string | null => {
  const dateTime = asStr(due?.dateTime);
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(dateTime);
  if (!match || !isValidDayStr(match[1])) {
    return null;
  }
  const isMidnight = match[2] === '00' && match[3] === '00';
  if (isMidnight || asStr(due?.timeZone).toUpperCase() !== 'UTC') {
    return match[1];
  }
  return localDayStr(Date.parse(`${match[1]}T${match[2]}:${match[3]}:00Z`));
};

/**
 * The reminder as a timestamp, or null when Super Productivity cannot carry
 * it. A task reminder there is a scheduled time on one day, so:
 * - a reminder on another day than the due date would move the task off its
 *   due day — it is left out (and reported) instead;
 * - repeating tasks are left out: a repeat config created from the plugin API
 *   carries no time, so only the first copy would remind;
 * - past reminders are left out: To Do already showed them, and importing
 *   them would pop up a burst of overdue reminders at once.
 * Graph returns reminder times in UTC unless asked otherwise; any other zone
 * is not converted (Windows zone names would need a lookup table).
 */
export const parseReminder = (
  raw: RawTask,
  dueDay: string | null,
  now: number,
): number | null => {
  if (!raw.isReminderOn || raw.recurrence) {
    return null;
  }
  const reminder = raw.reminderDateTime;
  if (asStr(reminder?.timeZone).toUpperCase() !== 'UTC') {
    return null;
  }
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(
    asStr(reminder?.dateTime),
  );
  if (!match || !isValidDayStr(match[1]) || +match[2] > 23 || +match[3] > 59) {
    return null;
  }
  const ts = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4] ?? '00'}Z`);
  if (Number.isNaN(ts) || ts <= now) {
    return null;
  }
  if (dueDay && localDayStr(ts) !== dueDay) {
    return null;
  }
  return ts;
};

/**
 * When a completed task was completed, as a timestamp. Graph returns UTC
 * unless asked otherwise; any other zone is not converted (see reminders).
 * A midnight value is a bare day, as with due days: it is that local day,
 * not UTC midnight, which west of UTC falls on the evening before.
 */
export const parseDoneOn = (raw: RawTask): number | null => {
  const done = raw.completedDateTime;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(
    asStr(done?.dateTime),
  );
  if (
    asStr(done?.timeZone).toUpperCase() !== 'UTC' ||
    !match ||
    !isValidDayStr(`${match[1]}-${match[2]}-${match[3]}`)
  ) {
    return null;
  }
  const [, y, mo, d, h, mi, s = '00'] = match;
  if (h === '00' && mi === '00' && s === '00') {
    return new Date(+y, +mo - 1, +d).getTime();
  }
  const ts = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  return Number.isNaN(ts) ? null : ts;
};

/**
 * A Graph DateTimeOffset (`2020-08-18T19:18:42.4565657Z`) as a timestamp.
 * Parsed by hand: `Date.parse` only reliably reads three fraction digits.
 */
export const parseOffsetDateTime = (value: unknown): number | null => {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|[+-]\d{2}:\d{2})$/.exec(
      asStr(value),
    );
  if (!match || !isValidDayStr(match[1])) {
    return null;
  }
  const [, day, h, m, s = '00', ms = '0', zone] = match;
  const ts = Date.parse(`${day}T${h}:${m}:${s}.${ms.padEnd(3, '0')}${zone}`);
  return Number.isNaN(ts) ? null : ts;
};

/** To Do notes are usually plain text; HTML bodies are reduced to their text. */
const bodyToText = (body: RawTask['body']): string => {
  const content = asStr(body?.content);
  if (asStr(body?.contentType).toLowerCase() !== 'html') {
    return content.trim();
  }
  const withBreaks = content.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n');
  const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
};

/** `{ [key]: ts }`, or nothing when there is no timestamp */
const optionalTs = <K extends string>(
  key: K,
  ts: number | null,
): Partial<Record<K, number>> => (ts ? ({ [key]: ts } as Record<K, number>) : {});

// The same words the app reads as tags in a typed title (SHORT_SYNTAX_TAGS_REG_EX
// in the host), except pure numbers: "#5" is rather an issue or a house number.
const HASHTAG_REG_EX = /(?<!\S)#(?!\d+(?!\S))([^()+|#@!\\\s]+)\s*/g;

/**
 * To Do keeps hashtags as plain words in the title. They become tags and leave
 * the title, as when typing a task in the app. A title of only hashtags stays.
 */
const splitHashtags = (rawTitle: string): { title: string; hashtags: string[] } => {
  const hashtags = [...rawTitle.matchAll(HASHTAG_REG_EX)].map((match) => match[1]);
  const title = rawTitle.replace(HASHTAG_REG_EX, '').trim();
  return { title: title || rawTitle, hashtags };
};

const parseList = (raw: RawList, strings: ParseStrings): MsTodoList => {
  const title = clamp(
    asStr(raw.displayName).trim() || strings.untitledList,
    MAX_TITLE_LEN,
  );
  return {
    extId: asStr(raw.id),
    title: title.value,
    isDefault: raw.wellknownListName === 'defaultList',
    isFlaggedEmails: raw.wellknownListName === 'flaggedEmails',
    ...(title.truncated ? { truncatedFieldCount: title.truncated } : {}),
  };
};

const parseRepeat = (
  raw: RawTask,
  dueDay: string | null,
  description: string,
  strings: ParseStrings,
): { repeat: MsTodoTask['repeat']; ruleNote: string | null } => {
  if (!raw.recurrence) {
    return { repeat: null, ruleNote: null };
  }
  const ruleNote = strings.repeats(describeRecurrence(raw.recurrence));
  const schedule = dueDay ? mapRecurrence(raw.recurrence, dueDay) : null;
  if (!schedule) {
    return { repeat: null, ruleNote };
  }
  const notesWithRule = clamp(
    [description, ruleNote].filter(Boolean).join('\n\n'),
    MAX_NOTES_LEN,
  ).value;
  return { repeat: { schedule, notesWithRule }, ruleNote: null };
};

const parseTask = (
  rawTask: RawTask,
  listId: string,
  strings: ParseStrings,
  now: number,
): MsTodoTask => {
  const isCompleted = rawTask.status === 'completed';
  // a completed task neither reminds nor repeats: To Do already created the
  // next open copy of a repeating task when this one was completed
  const raw: RawTask = isCompleted
    ? { ...rawTask, recurrence: null, isReminderOn: false }
    : rawTask;
  const doneOn = isCompleted ? parseDoneOn(raw) : null;
  const { title: titleText, hashtags } = splitHashtags(asStr(raw.title).trim());
  const title = clamp(titleText || strings.untitledTask, MAX_TITLE_LEN);
  const dueDay = parseDueDay(raw.dueDateTime);
  const description = bodyToText(raw.body);
  const { repeat, ruleNote } = parseRepeat(raw, dueDay, description, strings);
  const notes = clamp(
    [description, ruleNote].filter(Boolean).join('\n\n'),
    MAX_NOTES_LEN,
  );
  const categories = [...(raw.categories ?? []).map((c) => asStr(c).trim()), ...hashtags]
    .filter(Boolean)
    .map((c) => clamp(c, MAX_CATEGORY_LEN));
  const truncated =
    title.truncated + notes.truncated + categories.reduce((n, c) => n + c.truncated, 0);
  return {
    extId: asStr(raw.id),
    projectExtId: listId,
    parentExtId: null,
    title: title.value,
    notes: notes.value,
    isDone: isCompleted,
    ...(doneOn ? { doneOn } : {}),
    ...optionalTs('createdOn', parseOffsetDateTime(raw.createdDateTime)),
    categories: categories.map((c) => c.value),
    isImportant: raw.importance === 'high',
    dueDay,
    isRecurring: !!raw.recurrence,
    repeat,
    hasReminder: !!raw.isReminderOn,
    remindAt: parseReminder(raw, dueDay, now),
    hasAttachments: !!raw.hasAttachments,
    ...(raw.attachments
      ? {
          attachmentNames: raw.attachments
            .map((a) => clamp(asStr(a.name).trim(), MAX_TITLE_LEN).value)
            .filter(Boolean),
        }
      : {}),
    ...(truncated ? { truncatedFieldCount: truncated } : {}),
  };
};

const parseStep = (
  raw: RawChecklistItem,
  parent: MsTodoTask,
  strings: ParseStrings,
): MsTodoTask => {
  const title = clamp(
    asStr(raw.displayName).trim() || strings.untitledTask,
    MAX_TITLE_LEN,
  );
  return {
    extId: `${parent.extId}-step-${asStr(raw.id)}`,
    projectExtId: parent.projectExtId,
    parentExtId: parent.extId,
    title: title.value,
    notes: '',
    isDone: !!raw.isChecked,
    ...optionalTs(
      'doneOn',
      raw.isChecked ? parseOffsetDateTime(raw.checkedDateTime) : null,
    ),
    ...optionalTs('createdOn', parseOffsetDateTime(raw.createdDateTime)),
    categories: [],
    isImportant: false,
    dueDay: null,
    isRecurring: false,
    repeat: null,
    hasReminder: false,
    remindAt: null,
    hasAttachments: false,
    ...(title.truncated ? { truncatedFieldCount: title.truncated } : {}),
  };
};

/**
 * Graph payload → normalized model. Pure; safe to unit-test with fixtures.
 *
 * - completed tasks are skipped (the request filters them too), unless
 *   `isIncludeCompleted`: then they are kept as done tasks,
 * - steps become sub-tasks right after their task; checked steps stay done,
 * - lists without open tasks are kept, so the preview can show them as empty,
 * - reminders count as future relative to `now`.
 */
export const parseGraphData = (
  raw: RawGraphData,
  strings: ParseStrings = DEFAULT_PARSE_STRINGS,
  now: number = Date.now(),
  isIncludeCompleted = false,
): MsTodoImportModel => {
  const projects = raw.lists.filter((l) => asStr(l.id)).map((l) => parseList(l, strings));
  const tasks: MsTodoTask[] = [];
  for (const project of projects) {
    for (const rawTask of raw.tasksByListId[project.extId] ?? []) {
      if (!asStr(rawTask.id) || (rawTask.status === 'completed' && !isIncludeCompleted)) {
        continue;
      }
      const task = parseTask(rawTask, project.extId, strings, now);
      tasks.push(task);
      for (const item of rawTask.checklistItems ?? []) {
        if (asStr(item.id)) {
          tasks.push(parseStep(item, task, strings));
        }
      }
    }
  }
  return {
    projects,
    tasks,
    ...(isIncludeCompleted ? { isIncludeCompleted } : {}),
    ...(raw.isMaybeMissingLists ? { isMaybeMissingLists: true } : {}),
  };
};
