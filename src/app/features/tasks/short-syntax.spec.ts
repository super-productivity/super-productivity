import { TaskCopy } from './task.model';
import {
  shortSyntax as shortSyntaxForDay,
  parseTimeSpentChanges,
  ShortSyntaxRange,
  ShortSyntaxTokenType,
} from './short-syntax';
import { getDbDateStr } from '../../util/get-db-date-str';
import {
  MONTH_SHORT_NAMES,
  oneDayInMilliseconds,
} from '../../util/month-time-conversion';
import { Tag } from '../tag/tag.model';
import { DEFAULT_TAG } from '../tag/tag.const';
import { Project } from '../project/project.model';
import { Section } from '../section/section.model';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { INBOX_PROJECT } from '../project/project.const';
import { ShortSyntaxConfig } from '../config/global-config.model';
import { RepeatQuickSetting } from '../task-repeat-cfg/task-repeat-cfg.model';
import { findSpringForwardSunday } from './dst.test-helper';
import {
  DEFAULT_DATE_INPUT_LOCALE,
  DateInputLocale,
} from '../../core/date-time-format/date-input-locale';

// Most cases don't type time spent, so they don't care which day it is booked on.
type ShortSyntaxArgs = Parameters<typeof shortSyntaxForDay>;
const shortSyntax = (
  task: ShortSyntaxArgs[0],
  config: ShortSyntaxArgs[1],
  allTags?: ShortSyntaxArgs[2],
  allProjects?: ShortSyntaxArgs[3],
  now?: ShortSyntaxArgs[4],
  mode?: ShortSyntaxArgs[5],
  isParseRepeat?: ShortSyntaxArgs[6],
  dateLocale?: ShortSyntaxArgs[7],
  allSections?: ShortSyntaxArgs[9],
  contextProjectId?: ShortSyntaxArgs[10],
): ReturnType<typeof shortSyntaxForDay> =>
  shortSyntaxForDay(
    task,
    config,
    allTags,
    allProjects,
    now,
    mode,
    isParseRepeat,
    dateLocale,
    getDbDateStr(),
    allSections,
    contextProjectId,
  );

const TASK: TaskCopy = {
  id: 'id',
  projectId: INBOX_PROJECT.id,
  subTaskIds: [],
  timeSpentOnDay: {},
  timeSpent: 0,
  timeEstimate: 0,
  isDone: false,
  doneOn: undefined,
  title: '',
  notes: '',
  tagIds: [],
  parentId: undefined,
  created: Date.now(),
  repeatCfgId: undefined,
  dueWithTime: undefined,

  attachments: [],

  issueId: undefined,
  issueProviderId: undefined,
  issuePoints: undefined,
  issueType: undefined,
  issueAttachmentNr: undefined,
  issueLastUpdated: undefined,
  issueWasUpdated: undefined,
  issueTimeTracked: undefined,
};
const ALL_TAGS: Tag[] = [
  { ...DEFAULT_TAG, id: 'blu_id', title: 'blu' },
  { ...DEFAULT_TAG, id: 'bla_id', title: 'bla' },
  { ...DEFAULT_TAG, id: 'hihi_id', title: 'hihi' },
  { ...DEFAULT_TAG, id: '1_id', title: '1' },
  { ...DEFAULT_TAG, id: 'A_id', title: 'A' },
  { ...DEFAULT_TAG, id: 'multi_word_id', title: 'Multi Word Tag' },
];
const CONFIG = DEFAULT_GLOBAL_CONFIG.shortSyntax;
const DEADLINE_CONFIG = { ...CONFIG, isEnableDeadline: true };

// Builds the expected parsedRanges for inputs where each consumed substring
// occurs unambiguously; cases exercising ambiguous inputs (token text also
// present inside a tag/URL/word) assert literal positions instead.
const expectedRanges = (
  title: string,
  tokens: [type: ShortSyntaxTokenType, text: string][],
): ShortSyntaxRange[] => {
  const ranges: ShortSyntaxRange[] = [];
  for (const [type, text] of tokens) {
    let start = title.indexOf(text);
    while (
      start !== -1 &&
      ranges.some((r) => start < r.end && start + text.length > r.start)
    ) {
      start = title.indexOf(text, start + 1);
    }
    if (start === -1) {
      throw new Error(`spec error: '${text}' not found in '${title}'`);
    }
    ranges.push({ type, start, end: start + text.length });
  }
  return ranges.sort((a, b) => a.start - b.start);
};

const getPlannedDateTimestampFromShortSyntaxReturnValue = async (
  taskInput: TaskCopy,
  now: Date = new Date(),
): Promise<number> => {
  const r = await shortSyntax(taskInput, CONFIG, undefined, undefined, now);
  const parsedDateInMilliseconds = r?.taskChanges?.dueWithTime as number;
  return parsedDateInMilliseconds;
};

const checkSameDay = (date1: Date, date2: Date): boolean => {
  expect(date1.getFullYear()).toBe(date2.getFullYear());
  expect(date1.getMonth()).toBe(date2.getMonth());
  expect(date1.getDate()).toBe(date2.getDate());

  return (
    date1.getFullYear() === date2.getFullYear() &&
    date1.getMonth() === date2.getMonth() &&
    date1.getDate() === date2.getDate()
  );
};

const checkIfDateHasCorrectTime = (date: Date, hour: number, minute: number): boolean => {
  expect(date.getHours()).toBe(hour);
  expect(date.getMinutes()).toBe(minute);
  return date.getHours() === hour && date.getMinutes() === minute;
};

const formatDateToISO = (dateObj: Date): string => {
  const year = dateObj.getFullYear();
  const month = dateObj.getMonth() + 1;
  const monthString = month < 10 ? `0${month}` : `${month}`;
  const date = dateObj.getDate();
  const dateString = date < 10 ? `0${date}` : `${date}`;
  return `${year}-${monthString}-${dateString}`;
};

const dayToNumberMap = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

const checkIfCorrectDateAndTime = (
  timestamp: number,
  day: string,
  hour: number,
  minute: number,
): boolean => {
  const date = new Date(timestamp);
  const isDayCorrect = date.getDay() === dayToNumberMap[day.toLowerCase()];
  const isHourCorrect = date.getHours() === hour;
  const isMinuteCorrect = date.getMinutes() === minute;
  return isDayCorrect && isHourCorrect && isMinuteCorrect;
};

const checkIfCorrectDateMonthAndYear = (
  timestamp: number,
  givenDate: number,
  givenMonth: number,
  givenYear: number,
  hour?: number,
  minute?: number,
): boolean => {
  const date = new Date(timestamp);
  const correctDateMonthYear =
    date.getDate() === givenDate &&
    date.getMonth() + 1 === givenMonth &&
    date.getFullYear() === givenYear;
  if (!hour) {
    return correctDateMonthYear;
  }
  if (!minute) {
    return correctDateMonthYear && date.getHours() === hour;
  }
  return correctDateMonthYear && date.getHours() === hour && date.getMinutes() === minute;
};

describe('shortSyntax', () => {
  it('should ignore for no short syntax', async () => {
    const r = await shortSyntax(TASK, CONFIG);
    expect(r).toEqual(undefined);
  });

  it('should ignore if the changes cause no further changes', async () => {
    const r = await shortSyntax(
      {
        ...TASK,
        title: 'So what shall I do',
      },
      CONFIG,
    );
    expect(r).toEqual(undefined);
  });

  describe('should work for time short syntax', () => {
    it('should book time spent on the given day, not on the calendar day', async () => {
      const r = await shortSyntaxForDay(
        { ...TASK, title: 'Fun title 10m/1h' },
        CONFIG,
        [],
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        '2026-03-14',
      );
      expect(r?.taskChanges.timeSpentOnDay).toEqual({ ['2026-03-14']: 600000 });
    });

    it('', async () => {
      const t = {
        ...TASK,
        title: 'Fun title 10m/1h',
      };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '10m/1h']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
        },
      });
    });

    it('', async () => {
      const t = {
        ...TASK,
        title: 'Fun title whatever 1h/120m',
      };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '1h/120m']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title whatever',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 3600000,
          },
          timeEstimate: 7200000,
        },
      });
    });

    it('', async () => {
      const t = {
        ...TASK,
        title: 'Fun title whatever 1.5h',
      };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '1.5h']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title whatever',
          timeEstimate: 5400000,
        },
      });
    });

    it('', async () => {
      const t = {
        ...TASK,
        title: 'Fun title whatever 1.5h/2.5h',
      };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '1.5h/2.5h']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title whatever',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 5400000,
          },
          timeEstimate: 9000000,
        },
      });
    });

    it('should ignore time short syntax when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title whatever 1h/120m',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableDue: false });
      expect(r).toEqual(undefined);
    });

    it('with time spent only', async () => {
      const t = {
        ...TASK,
        title: 'Task description 30m/',
      };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '30m/']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Task description',
          timeSpentOnDay: {
            [getDbDateStr()]: 1800000,
          },
        },
      });
    });
  });

  describe('should recognize short syntax for date', () => {
    it('should correctly parse schedule syntax with time only', async () => {
      const t = {
        ...TASK,
        title: 'Test @4pm',
      };
      // Use fixed date at 10am to avoid race conditions with real system time
      // and ensure we're safely before 4pm for same-day scheduling
      const now = new Date(2024, 0, 15, 10, 0, 0, 0); // Jan 15, 2024 at 10:00 AM
      const parsedDateInMilliseconds =
        await getPlannedDateTimestampFromShortSyntaxReturnValue(t, now);
      const parsedDate = new Date(parsedDateInMilliseconds);
      const isSetToSameDay = checkSameDay(parsedDate, now);
      expect(isSetToSameDay).toBeTrue();
      const isTimeSetCorrectly = checkIfDateHasCorrectTime(parsedDate, 16, 0);
      expect(isTimeSetCorrectly).toBeTrue();
    });

    it('should ignore schedule syntax with time only when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Test @4pm',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableDue: false });
      expect(r).toEqual(undefined);
    });

    it('should ignore day of the week when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Test @Friday',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableDue: false });
      expect(r).toEqual(undefined);
    });

    it('should correctly parse day of the week', async () => {
      const t = {
        ...TASK,
        title: 'Test @Friday',
      };
      const now = new Date('Fri Feb 09 2024 11:31:29 ');
      const parsedDateInMilliseconds =
        await getPlannedDateTimestampFromShortSyntaxReturnValue(t, now);
      const parsedDate = new Date(parsedDateInMilliseconds);
      expect(parsedDate.getDay()).toEqual(5);
      const dayIncrement = 0;
      // If today happens to be Friday, the parsed date will be the next Friday,
      // 7 days from today only when after 12
      const nextFriday = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + dayIncrement,
      );
      const isDateSetCorrectly = checkSameDay(parsedDate, nextFriday);
      expect(isDateSetCorrectly).toBeTrue();
    });

    it('should properly remove date syntax when there is a space after @', async () => {
      const t = {
        ...TASK,
        title: 'Test @ tomorrow 19:00',
      };
      // set a fixed date to avoid test flakiness
      const now = new Date('2025-12-05T10:00:00');
      const r = await shortSyntax(t, CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('Test');
      expect(r?.taskChanges.dueDay).toBeNull();
    });

    it('should properly remove date syntax when there is a space after @ for simple number', async () => {
      const t = {
        ...TASK,
        title: 'Test @ 4',
      };
      const r = await shortSyntax(t, CONFIG);
      expect(r?.taskChanges.title).toBe('Test');
      expect(r?.taskChanges.dueDay).toBeNull();
    });

    it('should properly remove date syntax with date format like 12/20/25', async () => {
      const t = {
        ...TASK,
        title: 'Test @ 12/20/25 19:00',
      };
      const now = new Date('2025-12-05T10:00:00');
      const r = await shortSyntax(t, CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('Test');
      expect(r?.taskChanges.dueDay).toBeNull();
      expect(r?.taskChanges.dueWithTime).toBeDefined();
      // Verify it's scheduled for the future (Dec 20, 2025 at 19:00)
      const scheduledDate = new Date(r?.taskChanges.dueWithTime as number);
      expect(scheduledDate.getMonth()).toBe(11); // December (0-indexed)
      expect(scheduledDate.getDate()).toBe(20);
      expect(scheduledDate.getHours()).toBe(19);
    });

    it('should schedule overdue task to future when using inline @ syntax', async () => {
      const t = {
        ...TASK,
        title: 'Overdue task @tomorrow 14:00',
        dueDay: '2025-12-01', // Simulating an overdue task
      };
      const now = new Date('2025-12-05T10:00:00');
      const r = await shortSyntax(t, CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('Overdue task');
      expect(r?.taskChanges.dueDay).toBeNull(); // Should clear the old dueDay
      expect(r?.taskChanges.dueWithTime).toBeDefined();
      // Verify it's scheduled for tomorrow (Dec 6, 2025 at 14:00)
      const scheduledDate = new Date(r?.taskChanges.dueWithTime as number);
      expect(scheduledDate.getFullYear()).toBe(2025);
      expect(scheduledDate.getMonth()).toBe(11); // December
      expect(scheduledDate.getDate()).toBe(6); // Tomorrow
      expect(scheduledDate.getHours()).toBe(14);
    });

    it('should correctly parse combined schedule and deadline together without corrupting title', async () => {
      const t = {
        ...TASK,
        title: 'Pay rent @monday !friday',
      };
      const now = new Date('2026-06-01T10:00:00'); // Mon Jun 1 2026
      const r = await shortSyntax(t, DEADLINE_CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('Pay rent');
      expect(r?.taskChanges.dueWithTime).toBeDefined();
      expect(r?.taskChanges.deadlineWithTime).toBeDefined();

      const dueDate = new Date(r?.taskChanges.dueWithTime as number);
      const deadlineDate = new Date(r?.taskChanges.deadlineWithTime as number);

      expect(dueDate.getDay()).toBe(1); // Monday
      expect(deadlineDate.getDay()).toBe(5); // Friday
    });

    it('should ignore deadline syntax by default', async () => {
      const t = {
        ...TASK,
        title: 'Pay rent !friday',
      };
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(t, CONFIG, undefined, undefined, now);

      expect(r).toBeUndefined();
    });

    it('should still parse schedule syntax when there is no preceding space (e.g. lunch@12)', async () => {
      const t = {
        ...TASK,
        title: 'lunch@12',
      };
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(t, CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('lunch');
      expect(r?.taskChanges.dueWithTime).toBeDefined();
    });

    it('should not read a number later in the title as an hour (e.g. "Ping @anna re issue 7")', async () => {
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(
        { ...TASK, title: 'Ping @anna re issue 7' },
        CONFIG,
        undefined,
        undefined,
        now,
      );

      expect(r).toBeUndefined();
    });

    it('should not read a number later in the title as a deadline hour', async () => {
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(
        { ...TASK, title: 'Fix !important step 2' },
        DEADLINE_CONFIG,
        undefined,
        undefined,
        now,
      );

      expect(r).toBeUndefined();
    });

    it('should not read an ordinal day as an hour (e.g. "Pay rent @15th")', async () => {
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(
        { ...TASK, title: 'Pay rent @15th' },
        CONFIG,
        undefined,
        undefined,
        now,
      );

      expect(r).toBeUndefined();
    });

    it('should not parse deadline syntax when there is no preceding space (e.g. Done!)', async () => {
      const t = {
        ...TASK,
        title: 'Done!',
      };
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(t, DEADLINE_CONFIG, undefined, undefined, now);

      expect(r).toBeUndefined();
    });

    // #10217: an earlier "!" that is not a deadline trigger must not hide a later one
    it('should parse a later deadline token after an earlier "!" in the title', async () => {
      const t = {
        ...TASK,
        title: 'wow! !tomorrow',
      };
      const now = new Date('2026-06-01T10:00:00'); // Mon Jun 1 2026
      const r = await shortSyntax(t, DEADLINE_CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('wow!');
      expect(r?.taskChanges.deadlineWithTime).toBeDefined();
      const deadlineDate = new Date(r?.taskChanges.deadlineWithTime as number);
      expect(deadlineDate.getFullYear()).toBe(2026);
      expect(deadlineDate.getMonth()).toBe(5); // June
      expect(deadlineDate.getDate()).toBe(2);
    });

    it('should strip the matched deadline token, not an earlier identical one', async () => {
      const t = {
        ...TASK,
        title: 'Call!5 !5',
      };
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(t, DEADLINE_CONFIG, undefined, undefined, now);

      expect(r?.taskChanges.title).toBe('Call!5');
      expect(r?.taskChanges.deadlineWithTime).toBeDefined();
      const deadlineDate = new Date(r?.taskChanges.deadlineWithTime as number);
      expect(deadlineDate.getDate()).toBe(2); // 05:00 has passed today -> tomorrow
      expect(deadlineDate.getHours()).toBe(5);
    });

    it('should not parse deadline syntax for issue tasks', async () => {
      const t = {
        ...TASK,
        issueId: '42',
        title: 'Crash on save !3',
      };
      const now = new Date('2026-06-01T10:00:00');
      const r = await shortSyntax(t, DEADLINE_CONFIG, undefined, undefined, now);

      expect(r).toBeUndefined();
    });
  });

  describe('tags', () => {
    it('should not trigger for tasks with starting # (e.g. github issues)', async () => {
      const t = {
        ...TASK,
        title: '#134 Fun title',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should not trigger for tasks with starting # (e.g. github issues) when disabled', async () => {
      const t = {
        ...TASK,
        title: '#134 Fun title',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should not parse numeric tag when it is the first word in the title', async () => {
      const t = {
        ...TASK,
        title: '#123 Task description',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should not parse issue references (e.g. "fixes #1234") as tags for issue tasks', async () => {
      const t = {
        ...TASK,
        issueId: '42',
        title: '#42 Fix regression from #1234',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    // #12126: on a title edit, #words that are not parsed as tags must not clear the tags
    it('should keep the tags in replace mode when the title starts with a numeric #', async () => {
      const t = {
        ...TASK,
        title: '#5401 Example task edited',
        tagIds: ['blu_id'],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS, undefined, undefined, 'replace');

      expect(r).toEqual(undefined);
    });

    it('should keep the tags in replace mode for the issue references of an issue task', async () => {
      const t = {
        ...TASK,
        issueId: '42',
        title: '#42 Fix regression from #1234',
        tagIds: ['blu_id', 'bla_id'],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS, undefined, undefined, 'replace');

      expect(r).toEqual(undefined);
    });

    it('should keep the tags in replace mode when a # is glued to a word', async () => {
      const t = {
        ...TASK,
        title: 'Fun title#blu',
        tagIds: ['bla_id'],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS, undefined, undefined, 'replace');

      expect(r).toEqual(undefined);
    });

    it('should still replace the tags in replace mode when a real tag follows a numeric #', async () => {
      const t = {
        ...TASK,
        title: '#5401 Example task #blu',
        tagIds: ['bla_id'],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS, undefined, undefined, 'replace');

      expect(r?.taskChanges).toEqual({
        title: '#5401 Example task',
        tagIds: ['blu_id'],
      });
    });

    it('should still parse non-numeric existing #tags in issue task titles', async () => {
      const t = {
        ...TASK,
        issueId: '42',
        title: '#42 Some title #blu',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#blu']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: '#42 Some title',
          tagIds: ['blu_id'],
        },
      });
    });

    it('should not trigger for tasks with starting # (e.g. github issues) when adding tags', async () => {
      const t = {
        ...TASK,
        title: '#134 Fun title #blu',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#blu']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: '#134 Fun title',
          tagIds: ['blu_id'],
        },
      });
    });

    it('should not trigger for multiple tasks when disabled', async () => {
      const t = {
        ...TASK,
        title: '#134 Fun title #blu',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should add tag when it is the first word in the title', async () => {
      const t = {
        ...TASK,
        title: '#blu Fun title',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#blu']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          tagIds: ['blu_id'],
        },
      });
    });

    it('should add multiple tags even if the first tag is at the beginning', async () => {
      const t = {
        ...TASK,
        title: '#blu #hihi Fun title',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#blu'],
          ['tag', '#hihi'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          tagIds: ['blu_id', 'hihi_id'],
        },
      });
    });

    it('should work with tags', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #A',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#blu'],
          ['tag', '#A'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          tagIds: ['blu_id', 'A_id'],
        },
      });
    });

    it("shouldn't work with tags when disabled", async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #A',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should not trigger for # without space before', async () => {
      const t = {
        ...TASK,
        title: 'Fun title#blu',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should not trigger for # without space before but parse other tags', async () => {
      const t = {
        ...TASK,
        title: 'Fun title#blu #bla',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#bla']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title#blu',
          tagIds: ['bla_id'],
        },
      });
    });

    it('only consumes a standalone tag when the same text also occurs inside a word', async () => {
      for (const [title, start] of [
        ['Fix ref#blu #blu', 12],
        ['#blu Fix ref#blu', 0],
      ] as const) {
        const result = await shortSyntax({ ...TASK, title }, CONFIG, ALL_TAGS);
        expect(result?.taskChanges).toEqual({ title: 'Fix ref#blu', tagIds: ['blu_id'] });
        expect(result?.parsedRanges).toEqual([{ type: 'tag', start, end: start + 4 }]);
      }
    });

    it('should name a tag only once when it is typed repeatedly', async () => {
      const known = await shortSyntax(
        { ...TASK, title: 'Fun title #blu #Blu' },
        CONFIG,
        ALL_TAGS,
      );
      expect(known?.taskChanges).toEqual({ title: 'Fun title', tagIds: ['blu_id'] });

      const added = await shortSyntax(
        { ...TASK, title: 'Fun title #foo #Foo' },
        CONFIG,
        ALL_TAGS,
      );
      expect(added?.taskChanges.title).toBe('Fun title');
      expect(added?.newTagTitles).toEqual(['foo']);
    });

    describe('multi word tags (#10735)', () => {
      const DEEP_TAGS: Tag[] = [
        ...ALL_TAGS,
        { ...DEFAULT_TAG, id: 'deep_id', title: 'Deep' },
        { ...DEFAULT_TAG, id: 'deep_work_id', title: 'Deep Work' },
      ];

      it('should parse an existing multi word tag as inserted by the autocomplete', async () => {
        const t = { ...TASK, title: 'Write report #Multi Word Tag ' };
        const r = await shortSyntax(t, CONFIG, ALL_TAGS);

        expect(r).toEqual({
          newTagTitles: [],
          remindAt: null,
          repeat: null,
          parsedRanges: expectedRanges(t.title, [['tag', '#Multi Word Tag']]),
          projectId: undefined,
          attachments: [],
          taskChanges: { title: 'Write report', tagIds: ['multi_word_id'] },
        });
      });

      it('should prefer the longest matching tag title', async () => {
        const t = { ...TASK, title: 'Write report #Deep Work' };
        const r = await shortSyntax(t, CONFIG, DEEP_TAGS);

        expect(r?.newTagTitles).toEqual([]);
        expect(r?.parsedRanges).toEqual(expectedRanges(t.title, [['tag', '#Deep Work']]));
        expect(r?.taskChanges).toEqual({
          title: 'Write report',
          tagIds: ['deep_work_id'],
        });
      });

      it('should still match the shorter tag when followed by other words', async () => {
        const t = { ...TASK, title: 'Write report #deep Workshop' };
        const r = await shortSyntax(t, CONFIG, DEEP_TAGS);

        expect(r?.newTagTitles).toEqual([]);
        expect(r?.taskChanges).toEqual({
          title: 'Write report  Workshop',
          tagIds: ['deep_id'],
        });
      });

      it('should parse a multi word tag case-insensitively next to other tags', async () => {
        const t = { ...TASK, title: 'Write report #deep work #blu' };
        const r = await shortSyntax(t, CONFIG, DEEP_TAGS);

        expect(r?.newTagTitles).toEqual([]);
        expect(r?.parsedRanges).toEqual(
          expectedRanges(t.title, [
            ['tag', '#deep work'],
            ['tag', '#blu'],
          ]),
        );
        expect(r?.taskChanges).toEqual({
          title: 'Write report',
          tagIds: ['deep_work_id', 'blu_id'],
        });
      });

      it('should keep words after a single word tag when no multi word tag matches', async () => {
        const t = { ...TASK, title: '#work meeting notes' };
        const tags: Tag[] = [{ ...DEFAULT_TAG, id: 'work_id', title: 'work' }];
        const r = await shortSyntax(t, CONFIG, tags);

        expect(r?.newTagTitles).toEqual([]);
        expect(r?.taskChanges).toEqual({
          title: 'meeting notes',
          tagIds: ['work_id'],
        });
      });

      it('should not change behavior for unknown multi word text', async () => {
        const t = { ...TASK, title: 'Write report #Shallow Work' };
        const r = await shortSyntax(t, CONFIG, DEEP_TAGS);

        expect(r?.newTagTitles).toEqual(['Shallow']);
        expect(r?.taskChanges).toEqual({ title: 'Write report  Work' });
      });

      it('should not parse a multi word tag glued to a preceding word', async () => {
        const t = { ...TASK, title: 'Write report#Deep Work' };
        const r = await shortSyntax(t, CONFIG, DEEP_TAGS);

        expect(r).toBeUndefined();
      });

      it('should leave project syntax alone', async () => {
        const projects = [
          { title: 'Deep Work', id: 'deep_work_project_id' },
          { title: 'Some Project Title', id: 'some_project_id' },
        ] as Project[];

        const plusOnly = await shortSyntax(
          { ...TASK, title: 'Write report +Deep Work' },
          CONFIG,
          DEEP_TAGS,
          projects,
        );
        expect(plusOnly?.projectId).toBe('deep_work_project_id');
        expect(plusOnly?.taskChanges).toEqual({ title: 'Write report' });

        const t = { ...TASK, title: 'Write report +Some Project Title #Deep Work' };
        const both = await shortSyntax(t, CONFIG, DEEP_TAGS, projects);
        expect(both?.projectId).toBe('some_project_id');
        expect(both?.parsedRanges).toEqual(
          expectedRanges(t.title, [
            ['project', '+Some Project Title'],
            ['tag', '#Deep Work'],
          ]),
        );
        expect(both?.taskChanges).toEqual({
          title: 'Write report',
          tagIds: ['deep_work_id'],
        });
      });

      it('should replace tags with a multi word tag in replace mode', async () => {
        const t = { ...TASK, title: 'Write report #Deep Work', tagIds: ['blu_id'] };
        const r = await shortSyntax(
          t,
          CONFIG,
          DEEP_TAGS,
          undefined,
          undefined,
          'replace',
        );

        expect(r?.taskChanges).toEqual({
          title: 'Write report',
          tagIds: ['deep_work_id'],
        });
      });
    });

    it('should not overwrite existing tags', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #hihi',
        tagIds: ['blu_id', 'A', 'multi_word_id'],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#blu'],
          ['tag', '#hihi'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          tagIds: ['blu_id', 'A', 'multi_word_id', 'hihi_id'],
        },
      });
    });

    it('should not overwrite existing tags when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #hihi',
        tagIds: ['blu_id', 'A', 'multi_word_id'],
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should add new tag names', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #idontexist',
        tagIds: [],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: ['idontexist'],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#blu'],
          ['tag', '#idontexist'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          tagIds: ['blu_id'],
        },
      });
    });

    it('should not add new tag names when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #idontexist',
        tagIds: [],
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should remove tags not existing on title', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #bla',
        tagIds: ['blu_id', 'bla_id', 'hihi_id'],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS, undefined, undefined, 'replace');

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#blu'],
          ['tag', '#bla'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          tagIds: ['blu_id', 'bla_id'],
        },
      });
    });

    it('should not remove tags not existing on title when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu #bla',
        tagIds: ['blu_id', 'bla_id', 'hihi_id'],
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should add new "asd #asd" tag', async () => {
      const t = {
        ...TASK,
        title: 'asd #asd',
        tagIds: [],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: ['asd'],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#asd']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'asd',
        },
      });
    });

    it('should work for edge case #3728', async () => {
      const t = {
        ...TASK,
        title: 'Test tag error #testing #someNewTag3',
        tagIds: [],
      };
      const r = await shortSyntax(t, CONFIG, [
        ...ALL_TAGS,
        { ...DEFAULT_TAG, id: 'testing_id', title: 'testing' },
      ]);

      expect(r).toEqual({
        newTagTitles: ['someNewTag3'],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#testing'],
          ['tag', '#someNewTag3'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Test tag error',
          tagIds: ['testing_id'],
        },
      });
    });

    it('should not add new "asd #asd" tag when disabled', async () => {
      const t = {
        ...TASK,
        title: 'asd #asd',
        tagIds: [],
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should add tags for sub tasks', async () => {
      const t = {
        ...TASK,
        parentId: 'SOMEPARENT',
        title: 'Fun title #blu #idontexist',
        tagIds: [],
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);

      expect(r).toEqual({
        newTagTitles: ['idontexist'],
        projectId: undefined,
        attachments: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#blu'],
          ['tag', '#idontexist'],
        ]),
        taskChanges: { tagIds: ['blu_id'], title: 'Fun title' },
      });
    });

    it('should not add tags for sub tasks when disabled', async () => {
      const t = {
        ...TASK,
        parentId: 'SOMEPARENT',
        title: 'Fun title #blu #idontexist',
        tagIds: [],
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });

    it('should remove tag from title if task already has tag', async () => {
      const t = {
        ...TASK,
        title: 'Test tag #testing',
        tagIds: ['testing_id'],
      };
      const r = await shortSyntax(t, CONFIG, [
        ...ALL_TAGS,
        { ...DEFAULT_TAG, id: 'testing_id', title: 'testing' },
      ]);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#testing']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Test tag',
        },
      });
    });

    it('should create new tag and remove both from title if task already has one given tag', async () => {
      const t = {
        ...TASK,
        title: 'Test tag #testing #blu',
        tagIds: ['blu_id'],
      };
      const r = await shortSyntax(t, CONFIG, [
        ...ALL_TAGS,
        { ...DEFAULT_TAG, id: 'blu_id', title: 'blu' },
      ]);

      expect(r).toEqual({
        newTagTitles: ['testing'],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#testing'],
          ['tag', '#blu'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Test tag',
        },
      });
    });

    it('should add existing tag and remove both from title if task already has one given tag', async () => {
      const t = {
        ...TASK,
        title: 'Test tag #testing #blu',
        tagIds: ['blu_id'],
      };
      const r = await shortSyntax(t, CONFIG, [
        ...ALL_TAGS,
        { ...DEFAULT_TAG, id: 'blu_id', title: 'blu' },
        { ...DEFAULT_TAG, id: 'testing_id', title: 'testing' },
      ]);

      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['tag', '#testing'],
          ['tag', '#blu'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Test tag',
          tagIds: ['blu_id', 'testing_id'],
        },
      });
    });

    it('should not remove tag from title if task already has tag when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Test tag #testing',
        tagIds: ['testing_id'],
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);

      expect(r).toEqual(undefined);
    });
  });
  describe('should work with tags and time estimates combined', () => {
    it('tag before time estimate', async () => {
      const t = {
        ...TASK,
        title: 'Fun title #blu 10m/1h',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['estimate', '10m/1h'],
          ['tag', '#blu'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
          tagIds: ['blu_id'],
        },
      });
    });

    it('time estimate before tag', async () => {
      const t = {
        ...TASK,
        title: 'Fun title 10m/1h #blu',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['estimate', '10m/1h'],
          ['tag', '#blu'],
        ]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
          tagIds: ['blu_id'],
        },
      });
    });

    it('time estimate disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title 10m/1h #blu',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableDue: false }, ALL_TAGS);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['tag', '#blu']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title 10m/1h',
          tagIds: ['blu_id'],
        },
      });
    });

    it('tags disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title 10m/1h #blu',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableTag: false }, ALL_TAGS);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '10m/1h']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title #blu',
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
        },
      });
    });
  });

  describe('projects', () => {
    let projects: Project[];
    beforeEach(() => {
      projects = [
        {
          title: 'ProjectEasyShort',
          id: 'ProjectEasyShortID',
        },
        {
          title: 'Some Project Title',
          id: 'SomeProjectID',
        },
      ] as any;
    });

    it('should work', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +ProjectEasyShort',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+ProjectEasyShort']]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'Fun title',
        },
      });
    });

    // isHiddenFromMenu only hides from the sidebar; +project must still assign it (#11190)
    it('should work for a project hidden from the menu but not an archived one', async () => {
      const ps = [
        { title: 'HiddenProj', id: 'HiddenID', isHiddenFromMenu: true },
        { title: 'ArchivedProj', id: 'ArchivedID', isArchived: true },
      ] as Project[];
      const hidden = await shortSyntax(
        { ...TASK, title: 'Fun title +HiddenProj' },
        CONFIG,
        [],
        ps,
      );
      const archived = await shortSyntax(
        { ...TASK, title: 'Fun title +ArchivedProj' },
        CONFIG,
        [],
        ps,
      );
      expect(hidden?.projectId).toBe('HiddenID');
      expect(archived?.projectId).toBeUndefined();
    });

    it("shouldn't work when disabled", async () => {
      const t = {
        ...TASK,
        title: 'Fun title +ProjectEasyShort',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableProject: false }, [], projects);
      expect(r).toEqual(undefined);
    });

    it('should not parse a project inside a word even when more text follows', async () => {
      for (const title of ['Fun title+ProjectEasyShort', 'Fix sum+Project issue']) {
        expect(
          await shortSyntax({ ...TASK, title }, CONFIG, [], projects),
        ).toBeUndefined();
      }
    });

    it('only consumes the standalone project token after an embedded plus', async () => {
      for (const prefix of ['Use C++', 'Fix sum+Project']) {
        const title = prefix + ' +Project';
        const result = await shortSyntax({ ...TASK, title }, CONFIG, [], projects);
        expect(result?.taskChanges.title).toBe(prefix);
        expect(result?.projectId).toBe('ProjectEasyShortID');
        expect(result?.parsedRanges).toEqual([
          { type: 'project', start: prefix.length + 1, end: title.length },
        ]);
      }
    });

    it('should work together with time estimates', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +ProjectEasyShort 10m/1h',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['estimate', '10m/1h'],
          ['project', '+ProjectEasyShort'],
        ]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
        },
      });
    });

    it('should work together with time estimates when disabled', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +ProjectEasyShort 10m/1h',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableProject: false }, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '10m/1h']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title +ProjectEasyShort',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
        },
      });
    });

    it('should work together with disabled time estimates', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +ProjectEasyShort 10m/1h',
      };
      const r = await shortSyntax(t, { ...CONFIG, isEnableDue: false }, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+ProjectEasyShort']]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'Fun title 10m/1h',
        },
      });
    });

    it('should work with only the beginning of a project title if it is at least 3 chars long', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +Project',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Project']]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'Fun title',
        },
      });
    });

    it('should work with multi word project titles', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +Some Project Title',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Some Project Title']]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'Fun title',
        },
      });
    });

    it('should work with multi word project titles partial', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +Some Pro',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Some Pro']]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'Fun title',
        },
      });
    });

    it('should work with multi word project titles partial written without white space', async () => {
      const t = {
        ...TASK,
        title: 'Other fun title +SomePro',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+SomePro']]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'Other fun title',
        },
      });
    });

    it('should keep task content typed after a multi word project title', async () => {
      const t = {
        ...TASK,
        title: '+Some Project Title do the thing',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Some Project Title']]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'do the thing',
        },
      });
    });

    it('should keep task content typed after a partial multi word project title', async () => {
      const t = {
        ...TASK,
        title: '+Some Pro do the thing',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Some Pro']]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'do the thing',
        },
      });
    });

    it('should keep task content typed after a single word project title', async () => {
      const t = {
        ...TASK,
        title: '+ProjectEasyShort do the thing',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+ProjectEasyShort']]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'do the thing',
        },
      });
    });

    it('should keep task content surrounding a multi word project title', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +Some Project Title and more',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Some Project Title']]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'Fun title and more',
        },
      });
    });

    it('should prefer a fully typed title over a longer partially matching one', async () => {
      const overlappingProjects = [
        { title: 'Work', id: 'WorkID' },
        { title: 'Work Inbox', id: 'WorkInboxID' },
      ] as Project[];
      const t = {
        ...TASK,
        title: 'Task +Work in progress',
      };
      const r = await shortSyntax(t, CONFIG, [], overlappingProjects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Work']]),
        projectId: 'WorkID',
        attachments: [],
        taskChanges: {
          title: 'Task in progress',
        },
      });
    });

    it('should still consume the longer title when it is typed in full', async () => {
      const overlappingProjects = [
        { title: 'Work', id: 'WorkID' },
        { title: 'Work Inbox', id: 'WorkInboxID' },
      ] as Project[];
      const t = {
        ...TASK,
        title: 'Task +Work Inbox stuff',
      };
      const r = await shortSyntax(t, CONFIG, [], overlappingProjects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Work Inbox']]),
        projectId: 'WorkInboxID',
        attachments: [],
        taskChanges: {
          title: 'Task stuff',
        },
      });
    });

    it('should not join task words into a project title written without white space', async () => {
      const concatenatedProjects = [
        { title: 'Home', id: 'HomeID' },
        { title: 'Homework', id: 'HomeworkID' },
      ] as Project[];
      const t = {
        ...TASK,
        title: '+Home work on taxes',
      };
      const r = await shortSyntax(t, CONFIG, [], concatenatedProjects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Home']]),
        projectId: 'HomeID',
        attachments: [],
        taskChanges: {
          title: 'work on taxes',
        },
      });
    });

    it('should parse a tag and an estimate typed after a multi word project title', async () => {
      const t = {
        ...TASK,
        title: '+Some Project Title do the thing 30m #blu',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS, projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['project', '+Some Project Title'],
          ['estimate', '30m'],
          ['tag', '#blu'],
        ]),
        projectId: 'SomeProjectID',
        attachments: [],
        taskChanges: {
          title: 'do the thing',
          tagIds: ['blu_id'],
          timeEstimate: 1800000,
        },
      });
    });

    it('should keep a fully typed title even when only part of a longer one is typed', async () => {
      const overlappingProjects = [
        { title: 'Work', id: 'WorkID' },
        { title: 'Work Inbox', id: 'WorkInboxID' },
      ] as Project[];
      const t = {
        ...TASK,
        title: 'Task +Work Inb stuff',
      };
      const r = await shortSyntax(t, CONFIG, [], overlappingProjects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+Work']]),
        projectId: 'WorkID',
        attachments: [],
        taskChanges: {
          title: 'Task Inb stuff',
        },
      });
    });

    it('should ignore non existing', async () => {
      const t = {
        ...TASK,
        title: 'Other fun title +Non existing project',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual(undefined);
    });

    it('should not parse when there is a space after +', async () => {
      const t = {
        ...TASK,
        title: 'Fun title + ProjectEasyShort',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual(undefined);
    });

    it('should not parse when there is a space after + with other syntax', async () => {
      const t = {
        ...TASK,
        title: 'Fun title + ProjectEasyShort 10m',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '10m']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'Fun title + ProjectEasyShort',
          timeEstimate: 600000,
        },
      });
    });

    it('should not parse when + is followed by multiple spaces', async () => {
      const t = {
        ...TASK,
        title: 'Fun title +  ProjectEasyShort',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual(undefined);
    });

    it('should prefer shortest prefix full project title match', async () => {
      const t = {
        ...TASK,
        title: 'Task +print',
      };
      projects = ['printer', 'imprints', 'print', 'printable'].map(
        (title) => ({ id: title, title }) as Project,
      );
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['project', '+print']]),
        projectId: 'print',
        attachments: [],
        taskChanges: {
          title: 'Task',
        },
      });
    });
  });

  describe('combined', () => {
    it('should work when time comes first', async () => {
      const projects = [
        {
          title: 'ProjectEasyShort',
          id: 'ProjectEasyShortID',
        },
      ] as any;
      const t = {
        ...TASK,
        title: 'Fun title 10m/1h +ProjectEasyShort',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['estimate', '10m/1h'],
          ['project', '+ProjectEasyShort'],
        ]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'Fun title',
          // timeSpent: 7200000,
          timeSpentOnDay: {
            [getDbDateStr()]: 600000,
          },
          timeEstimate: 3600000,
        },
      });
    });

    it('should work for project first', async () => {
      const projects = [
        {
          title: 'ProjectEasyShort',
          id: 'ProjectEasyShortID',
        },
      ] as any;
      const t = {
        ...TASK,
        title: 'Some task +ProjectEasyShort 30m #tag',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r).toEqual({
        newTagTitles: ['tag'],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [
          ['project', '+ProjectEasyShort'],
          ['estimate', '30m'],
          ['tag', '#tag'],
        ]),
        projectId: 'ProjectEasyShortID',
        attachments: [],
        taskChanges: {
          title: 'Some task',
          // timeSpent: 7200000,
          timeEstimate: 1800000,
        },
      });
    });
    it('should correctly parse scheduled date, project, time spent and estimate', async () => {
      const projects = [
        {
          title: 'Project',
          id: 'a1b2',
        },
        {
          title: 'Another Project',
          id: 'c3d4',
        },
      ] as any;
      const taskInput = `Test @Friday 4pm +${projects[0].title} 2h/4h`;
      const t = {
        ...TASK,
        title: taskInput,
      };
      const parsedDateInMilliseconds =
        await getPlannedDateTimestampFromShortSyntaxReturnValue(t);
      const parsedDate = new Date(parsedDateInMilliseconds);
      // The parsed day and time should be Friday, or 5, and time is 16 hours and 0 minute
      expect(parsedDate.getDay()).toEqual(5);
      const isTimeSetCorrectly = checkIfDateHasCorrectTime(parsedDate, 16, 0);
      expect(isTimeSetCorrectly).toBeTrue();
      const parsedTaskInfo = await shortSyntax(t, CONFIG, [], projects);
      expect(parsedTaskInfo?.projectId).toEqual(projects[0].id);
      // The time spent value is stored to the property equal to today
      // in format YYYY-MM-DD of the object `timeSpentOnDay`
      const today = new Date();
      const formatedToday = formatDateToISO(today);
      // Time estimate and time spent should be correctly parsed in milliseconds
      expect(parsedTaskInfo?.taskChanges.timeEstimate).toEqual(3600 * 4 * 1000);
      expect(parsedTaskInfo?.taskChanges?.timeSpentOnDay?.[formatedToday]).toEqual(
        3600 * 2 * 1000,
      );
    });
    it('should correctly parse scheduled date and multiple tags', async () => {
      const t = {
        ...TASK,
        title: 'Test @fri 4pm #html #css',
      };
      const plannedTimestamp = await getPlannedDateTimestampFromShortSyntaxReturnValue(t);
      const isPlannedDateAndTimeCorrect = checkIfCorrectDateAndTime(
        plannedTimestamp,
        'friday',
        16,
        0,
      );
      expect(isPlannedDateAndTimeCorrect).toBeTrue();
      const parsedTaskInfo = await shortSyntax(t, CONFIG, []);
      expect(parsedTaskInfo?.newTagTitles.includes('html')).toBeTrue();
      expect(parsedTaskInfo?.newTagTitles.includes('css')).toBeTrue();
    });

    it('should parse scheduled date using local time zone when unspecified', async () => {
      const t = {
        ...TASK,
        title: '@2030-10-12T13:37',
      };
      const plannedTimestamp = await getPlannedDateTimestampFromShortSyntaxReturnValue(t);
      expect(checkIfCorrectDateAndTime(plannedTimestamp, 'saturday', 13, 37)).toBeTrue();
    });

    it('should work when all are disabled', async () => {
      const t = {
        ...TASK,
        title: 'Test @fri 4pm #html #css +ProjectEasyShort',
      };
      const r = await shortSyntax(t, {
        isEnableDue: false,
        isEnableProject: false,
        isEnableTag: false,
        urlBehavior: 'keep-and-attach',
      });
      expect(r).toEqual(undefined);
    });
  });

  describe('projects using special delimiters', () => {
    const taskTemplates = [
      'Task *',
      'Task * 10m',
      'Task * 1h / 2h',
      'Task * @tomorrow',
      'Task * @in 1 day',
      'Task * #A',
    ];

    const projects = ['a+b', '10 contracts', 'c++', 'my@email.com', 'issue#123'].map(
      (title) => ({ id: title, title }) as Project,
    );

    for (const taskTemplate of taskTemplates) {
      for (const project of projects) {
        const taskTitle = taskTemplate.replaceAll('*', `+${project.title}`);
        it(`should parse project "${project.title}" from "${taskTitle}"`, async () => {
          const task = {
            ...TASK,
            title: taskTitle,
          };
          const result = await shortSyntax(task, CONFIG, ALL_TAGS, projects);
          expect(result?.projectId).toBe(project.id);
        });
      }
    }
  });

  describe('project sections (+Project/Section)', () => {
    let projects: Project[];
    let sections: Section[];
    beforeEach(() => {
      projects = [
        {
          title: 'Work',
          id: 'WorkID',
        },
        {
          title: 'A/B Testing',
          id: 'SlashProjectID',
        },
      ] as any;
      sections = [
        {
          id: 'DesignSectionID',
          contextId: 'WorkID',
          contextType: 'PROJECT',
          title: 'Design Reviews',
          taskIds: [],
        },
        {
          id: 'OtherProjectSectionID',
          contextId: 'OtherProjectID',
          contextType: 'PROJECT',
          title: 'Design Reviews',
          taskIds: [],
        },
      ] as any;
    });

    it('should match a section within the matched project', async () => {
      const t = {
        ...TASK,
        title: 'Review mockups +Work/Design Reviews',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('WorkID');
      expect(r?.sectionId).toBe('DesignSectionID');
      expect(r?.taskChanges.title).toBe('Review mockups');
    });

    it('should match a section by prefix', async () => {
      const t = {
        ...TASK,
        title: 'Review mockups +Work/des',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('WorkID');
      expect(r?.sectionId).toBe('DesignSectionID');
      expect(r?.taskChanges.title).toBe('Review mockups');
    });

    it('should match section by first word with trailing text kept in title', async () => {
      const t = {
        ...TASK,
        title: '+Work/design fix the login flow',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('WorkID');
      expect(r?.sectionId).toBe('DesignSectionID');
      expect(r?.taskChanges.title).toBe('fix the login flow');
    });

    it('should only match sections belonging to the matched project', async () => {
      const t = {
        ...TASK,
        title: 'Task +Work/Design',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.sectionId).toBe('DesignSectionID');
      expect(r?.sectionId).not.toBe('OtherProjectSectionID');
    });

    it('should prefer a project whose title contains "/" over section syntax', async () => {
      const t = {
        ...TASK,
        title: 'Task +A/B Testing',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('SlashProjectID');
      expect(r?.sectionId).toBeUndefined();
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should prefer a project whose title contains "/" with trailing words', async () => {
      const t = {
        ...TASK,
        title: 'Task +A/B Testing extra words',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('SlashProjectID');
      expect(r?.sectionId).toBeUndefined();
      // The word-wise matcher (#9679) consumes the fully typed project title
      // "+A/B Testing", so only the actual task content remains.
      expect(r?.taskChanges.title).toBe('Task extra words');
    });

    it('should match the project without a section when the section part matches nothing', async () => {
      const t = {
        ...TASK,
        title: 'Task +Work/nonexistent',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('WorkID');
      expect(r?.sectionId).toBeUndefined();
      // Regression: the whole "+Work/" must be stripped —
      // leaving "/nonexistent" in the title orphans a stray slash.
      expect(r?.taskChanges.title).toBe('Task nonexistent');
    });

    it('should not leave a slash residue for an unmatched section mid-title', async () => {
      const t = {
        ...TASK,
        title: 'buy milk +Work/grocer',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('WorkID');
      expect(r?.sectionId).toBeUndefined();
      expect(r?.taskChanges.title).toBe('buy milk grocer');
    });

    it('should not leave a slash residue when the token leads the title', async () => {
      const t = {
        ...TASK,
        title: '+Work/review the Q3 numbers',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        projects,
        undefined,
        'combine',
        false,
        undefined,
        sections,
      );
      expect(r?.projectId).toBe('WorkID');
      expect(r?.taskChanges.title).toBe('review the Q3 numbers');
    });

    it('should clean the full token for a multi-word project with a section', async () => {
      const multiProjects = [
        ...projects,
        { title: 'Work Space', id: 'WorkSpaceID' },
      ] as any;
      const multiSections = [
        ...sections,
        {
          id: 'WsDesignID',
          contextId: 'WorkSpaceID',
          contextType: 'PROJECT',
          title: 'Design',
          taskIds: [],
        },
      ] as any;
      const t = {
        ...TASK,
        title: 'Task +Work Space/Design',
      };
      const r = await shortSyntax(
        t,
        CONFIG,
        [],
        multiProjects,
        undefined,
        'combine',
        false,
        undefined,
        multiSections,
      );
      expect(r?.projectId).toBe('WorkSpaceID');
      expect(r?.sectionId).toBe('WsDesignID');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should not return a section when no sections are passed', async () => {
      const t = {
        ...TASK,
        title: 'Task +Work/Design',
      };
      const r = await shortSyntax(t, CONFIG, [], projects);
      expect(r?.projectId).toBe('WorkID');
      expect(r?.sectionId).toBeUndefined();
    });

    describe('standalone /Section (context project)', () => {
      it('should match a section of the context project without a + token', async () => {
        const t = {
          ...TASK,
          title: 'Review mockups /Design',
        };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.projectId).toBeUndefined();
        expect(r?.taskChanges.title).toBe('Review mockups');
      });

      it('should let an explicit +Project/Section win over the context project', async () => {
        const t = {
          ...TASK,
          title: 'Task +Work/Design',
        };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'OtherProjectID',
        );
        expect(r?.projectId).toBe('WorkID');
        expect(r?.sectionId).toBe('DesignSectionID');
      });

      it('should leave the title untouched when nothing matches', async () => {
        const t = {
          ...TASK,
          title: 'Deploy w/ care /nonexistent',
        };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBeUndefined();
        expect(r?.taskChanges.title ?? t.title).toBe('Deploy w/ care /nonexistent');
      });

      it('should ignore slashes inside words and after spaces', async () => {
        const t = {
          ...TASK,
          title: 'either/or / Design',
        };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBeUndefined();
      });

      it('should do nothing without a context project', async () => {
        const t = {
          ...TASK,
          title: 'Task /Design',
        };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
        );
        expect(r?.sectionId).toBeUndefined();
      });

      it('should not break time estimate syntax with slashes', async () => {
        const t = {
          ...TASK,
          title: 'Task 1h/2h /Design',
        };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.taskChanges.timeSpentOnDay).toBeDefined();
        expect(r?.taskChanges.timeEstimate).toBe(2 * 60 * 60 * 1000);
      });
    });

    describe('a fully typed section title', () => {
      // Next to the "Design Reviews" of `sections`
      const parse = (title: string): ReturnType<typeof shortSyntax> =>
        shortSyntax(
          { ...TASK, title },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          [...sections, { ...sections[0], id: 'ShortSectionID', title: 'Design' }],
          'WorkID',
        );

      it('should win over a longer title that the next word begins', async () => {
        for (const title of ['/Design review the doc', '+Work/Design review the doc']) {
          const r = await parse(title);
          expect(r?.sectionId).withContext(title).toBe('ShortSectionID');
          expect(r?.taskChanges.title).withContext(title).toBe('review the doc');
        }
      });

      it('should still give way to a longer title typed in full', async () => {
        const r = await parse('/Design Reviews the doc');
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.taskChanges.title).toBe('the doc');
      });

      it('should still match a started title when no title is typed in full', async () => {
        const r = await parse('/Des rev the doc');
        expect(r?.sectionId).toBe('ShortSectionID');
        expect(r?.taskChanges.title).toBe('rev the doc');
      });
    });

    describe('multi-word section names and inert tokens', () => {
      it('should not treat "+/" as a project token — "+/-" is ordinary text', async () => {
        for (const title of [
          'temp +/- 5 degrees',
          'budget +/-10% ok',
          'review PR +/- comments',
        ]) {
          const r = await shortSyntax(
            { ...TASK, title },
            CONFIG,
            [],
            projects,
            undefined,
            'combine',
            false,
            undefined,
            sections,
            'WorkID',
          );
          expect(r?.projectId)
            .withContext(`"${title}" must not match a project`)
            .toBeUndefined();
          expect(r?.taskChanges?.title)
            .withContext(`"${title}" must keep its title`)
            .toBeUndefined();
        }
      });

      it('should not match a half-deleted "+/Section" against any project', async () => {
        // Backspacing the project name out of "+Work/Design" passes through
        // this state; it must stay inert instead of jumping to the
        // shortest-titled project.
        const r = await shortSyntax(
          { ...TASK, title: 'buy milk +/Design' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r).toBeUndefined();
      });

      it('should not let the shortest project title win for an empty left side', async () => {
        // The project picked used to depend on title length — assert no
        // match for several project sets instead of a lucky fixture.
        const projectSets = [
          [
            { title: 'Work', id: 'WorkID' },
            { title: 'Personal Stuff', id: 'PersonalID' },
          ],
          [
            { title: 'Work', id: 'WorkID' },
            { title: 'Zoo', id: 'ZooID' },
          ],
          [
            { title: 'Work', id: 'WorkID' },
            { title: 'Ab', id: 'AbID' },
          ],
        ] as any[];
        for (const set of projectSets) {
          const r = await shortSyntax(
            { ...TASK, title: 'temp +/- 5 degrees' },
            CONFIG,
            [],
            set,
            undefined,
            'combine',
            false,
            undefined,
            sections,
          );
          expect(r)
            .withContext(set.map((p: Project) => p.title).join(','))
            .toBeUndefined();
        }
      });

      it('should strip a multi-word section fully with trailing task text (+Project form)', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'Task +Work/Design Reviews finish draft' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
        );
        expect(r?.projectId).toBe('WorkID');
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.taskChanges.title).toBe('Task finish draft');
      });

      it('should strip a multi-word section fully with trailing task text (standalone form)', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'Task /Design Reviews finish draft' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.taskChanges.title).toBe('Task finish draft');
      });

      it('should consume the longest matching word span, not the whole remainder', async () => {
        const roadMapSections = [
          ...sections,
          {
            id: 'RoadMapID',
            contextId: 'WorkID',
            contextType: 'PROJECT',
            title: 'Road Map',
            taskIds: [],
          },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'Task +Work/Road Map finish draft' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          roadMapSections,
        );
        expect(r?.projectId).toBe('WorkID');
        expect(r?.sectionId).toBe('RoadMapID');
        expect(r?.taskChanges.title).toBe('Task finish draft');
      });

      it('should let a slash-titled project claim its slash over a section reading', async () => {
        // "+Work/Design fix login" with a project literally titled
        // "Work/Design Archive": the first word including the slash prefixes
        // that project, so it wins — reading Work + section "Design Reviews"
        // instead would silently change which PROJECT the task lands in.
        const archiveProjects = [
          ...projects,
          { title: 'Work/Design Archive', id: 'ArchiveID' },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'Task +Work/Design fix login' },
          CONFIG,
          [],
          archiveProjects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
        );
        expect(r?.projectId).toBe('ArchiveID');
        expect(r?.sectionId).toBeUndefined();
        expect(r?.taskChanges.title).toBe('Task fix login');
      });

      it('should never flip the project when a trailing word is added (+Dev/Ops fix)', async () => {
        // Repro: projects Dev + Dev/Ops, section "Ops" inside Dev.
        // "+Dev/Ops" and "+Dev/Ops fix" must both resolve to the Dev/Ops
        // PROJECT — never to Dev + section Ops.
        const devProjects = [
          { title: 'Dev', id: 'DevID' },
          { title: 'Dev/Ops', id: 'DevOpsID' },
        ] as any;
        const devSections = [
          {
            id: 'OpsSectionID',
            contextId: 'DevID',
            contextType: 'PROJECT',
            title: 'Ops',
            taskIds: [],
          },
        ] as any;
        for (const [title, expectedTitle] of [
          ['deploy +Dev/Ops', 'deploy'],
          ['deploy +Dev/Ops fix', 'deploy fix'],
        ]) {
          const r = await shortSyntax(
            { ...TASK, title },
            CONFIG,
            [],
            devProjects,
            undefined,
            'combine',
            false,
            undefined,
            devSections,
          );
          expect(r?.projectId).withContext(title).toBe('DevOpsID');
          expect(r?.sectionId).withContext(title).toBeUndefined();
          expect(r?.taskChanges.title).withContext(title).toBe(expectedTitle);
        }
      });

      it('should not change the project when the slash resolves no section', async () => {
        // "+Work Inbox/whatever": the left side matches project "Work Inbox"
        // but "whatever" is no section — the slash reading explained nothing,
        // so the plain word-wise match ("Work") must win, because section
        // syntax never changes project resolution.
        const inboxProjects = [
          ...projects,
          { title: 'Work Inbox', id: 'WorkInboxID' },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'Task +Work Inbox/whatever y' },
          CONFIG,
          [],
          inboxProjects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
        );
        expect(r?.projectId).toBe('WorkID');
        expect(r?.sectionId).toBeUndefined();
        expect(r?.taskChanges.title).toBe('Task Inbox/whatever y');
      });

      it('should still pick the multi-word left project when its section matches', async () => {
        const inboxProjects = [
          ...projects,
          { title: 'Work Inbox', id: 'WorkInboxID' },
        ] as any;
        const inboxSections = [
          ...sections,
          {
            id: 'TriageID',
            contextId: 'WorkInboxID',
            contextType: 'PROJECT',
            title: 'Triage',
            taskIds: [],
          },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'Task +Work Inbox/Triage y' },
          CONFIG,
          [],
          inboxProjects,
          undefined,
          'combine',
          false,
          undefined,
          inboxSections,
        );
        expect(r?.projectId).toBe('WorkInboxID');
        expect(r?.sectionId).toBe('TriageID');
        expect(r?.taskChanges.title).toBe('Task y');
      });

      it('should strip a section containing non-space whitespace fully', async () => {
        // Same class as the multi-word residue bug, with a tab instead of a
        // space: "/Road\tMap" must match "Road Map"
        // and strip both words.
        const roadMapSections = [
          ...sections,
          {
            id: 'RoadMapID',
            contextId: 'WorkID',
            contextType: 'PROJECT',
            title: 'Road Map',
            taskIds: [],
          },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'x /Road\tMap y' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          roadMapSections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('RoadMapID');
        expect(r?.taskChanges.title).toBe('x y');
      });

      it('should not read a section out of a slash-titled project token', async () => {
        // "+A/B Testing extra words": the left side "A" and the first word
        // "A/B" both prefix the project "A/B Testing" — the "/" belongs to
        // the project's own title, so its right side must never be matched
        // as a section ("B" would prefix-match "Backlog").
        const abSections = [
          ...sections,
          {
            id: 'AbBacklogID',
            contextId: 'SlashProjectID',
            contextType: 'PROJECT',
            title: 'Backlog',
            taskIds: [],
          },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'Task +A/B Testing extra words' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          abSections,
        );
        expect(r?.projectId).toBe('SlashProjectID');
        expect(r?.sectionId).toBeUndefined();
        // Full project title consumed by the word-wise matcher (#9679)
        expect(r?.taskChanges.title).toBe('Task extra words');
      });

      it('should still prefer an exact whole-token project over a section interpretation', async () => {
        const archiveProjects = [
          ...projects,
          { title: 'Work/Design Archive', id: 'ArchiveID' },
        ] as any;
        const r = await shortSyntax(
          { ...TASK, title: 'Task +Work/Design Archive' },
          CONFIG,
          [],
          archiveProjects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
        );
        expect(r?.projectId).toBe('ArchiveID');
        expect(r?.sectionId).toBeUndefined();
        expect(r?.taskChanges.title).toBe('Task');
      });
    });

    describe('standalone sections with special characters and multiple slash tokens', () => {
      // Section titles containing chars the old standalone character class
      // accidentally excluded ("(", ")", "|", "+", "!") — the capture now runs
      // to the end of the line and the word-span walk finds the boundary,
      // exactly like the "+Project/Section" path.
      let specialSections: Section[];
      beforeEach(() => {
        specialSections = [
          ...sections,
          {
            id: 'V2SectionID',
            contextId: 'WorkID',
            contextType: 'PROJECT',
            title: 'Design (v2)',
            taskIds: [],
          },
          {
            id: 'ShipItSectionID',
            contextId: 'WorkID',
            contextType: 'PROJECT',
            title: 'Ship it!',
            taskIds: [],
          },
          {
            id: 'CSectionID',
            contextId: 'WorkID',
            contextType: 'PROJECT',
            title: 'C',
            taskIds: [],
          },
          {
            id: 'CppSectionID',
            contextId: 'WorkID',
            contextType: 'PROJECT',
            title: 'C++',
            taskIds: [],
          },
        ] as any;
      });

      it('should match a standalone section whose title contains parentheses', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'x /Design (v2) y' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          specialSections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('V2SectionID');
        expect(r?.taskChanges.title).toBe('x y');
      });

      it('should match a standalone section whose title contains "!"', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'x /Ship it! y' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          specialSections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('ShipItSectionID');
        expect(r?.taskChanges.title).toBe('x y');
      });

      it('should pick "C++" over "C" when "/C++" is typed', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'fix /C++ crash' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          specialSections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('CppSectionID');
        expect(r?.taskChanges.title).toBe('fix crash');
      });

      it('should still pick "C" (shortest title) when only "/C" is typed', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'fix /C crash' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          specialSections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('CSectionID');
        expect(r?.taskChanges.title).toBe('fix crash');
      });

      it('should behave like the +Project/Section path for special-char titles', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'x +Work/Design (v2) y' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          specialSections,
        );
        expect(r?.projectId).toBe('WorkID');
        expect(r?.sectionId).toBe('V2SectionID');
        expect(r?.taskChanges.title).toBe('x y');
      });

      // A slash token that resolves no section must fall through to a later
      // one instead of swallowing it.
      it('should fall through a non-resolving slash token to a later real one', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'review PR /9014 /Design' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.taskChanges.title).toBe('review PR /9014');
      });

      it('should leave the title untouched when no slash token resolves', async () => {
        const t = { ...TASK, title: 'a /todo b /nope c' };
        const r = await shortSyntax(
          t,
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBeUndefined();
        expect(r?.taskChanges.title ?? t.title).toBe('a /todo b /nope c');
      });
    });

    describe('split-word section names and long lines', () => {
      it('should still match a section name typed across a split word', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'x /Des ign y' },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(r?.sectionId).toBe('DesignSectionID');
        expect(r?.taskChanges.title).toBe('x y');
      });

      // Every non-resolving slash token hands the rest of the line to the
      // section matcher; its span walk must be bounded by section-title
      // length, not line length (2000 words took ~3s before the bound).
      it('should parse a long line full of slash tokens quickly', async () => {
        const words = Array.from({ length: 2000 }, (_, i) =>
          i % 10 === 9 ? `/path${i}` : `word${i}`,
        );
        const start = performance.now();
        const r = await shortSyntax(
          { ...TASK, title: `${words.join(' ')} /Design` },
          CONFIG,
          [],
          projects,
          undefined,
          'combine',
          false,
          undefined,
          sections,
          'WorkID',
        );
        expect(performance.now() - start).toBeLessThan(500);
        expect(r?.sectionId).toBe('DesignSectionID');
      });
    });
  });

  // This group of tests address Chrono's parsing the format "<date> <month> <yy}>" as year
  // This will cause unintended parsing result when the date syntax is used together with the time estimate syntax
  // https://github.com/super-productivity/super-productivity/issues/4194
  // The focus of this test group will be the ability of the parser to get the correct year and time estimate
  describe('should not parse time estimate syntax as year', () => {
    const today = new Date();
    const minuteEstimate = 90;

    it('should correctly parse year and time estimate when the input date only has month and day of the month', async () => {
      const tomorrow = new Date(today.getTime() + oneDayInMilliseconds);
      const inputMonth = tomorrow.getMonth() + 1;
      const inputMonthName = MONTH_SHORT_NAMES[tomorrow.getMonth()];
      const inputDayOfTheMonth = tomorrow.getDate();
      const t = {
        ...TASK,
        title: `Test @${inputMonthName} ${inputDayOfTheMonth} ${minuteEstimate}m`,
      };
      const parsedTaskInfo = await shortSyntax(t, CONFIG, []);
      const taskChanges = parsedTaskInfo?.taskChanges;
      const dueWithTime = taskChanges?.dueWithTime as number;
      expect(
        checkIfCorrectDateMonthAndYear(
          dueWithTime,
          inputDayOfTheMonth,
          inputMonth,
          tomorrow.getFullYear(),
        ),
      ).toBeTrue();
      expect(taskChanges?.timeEstimate).toEqual(minuteEstimate * 60 * 1000);
    });

    it('should correctly parse year and time estimate when the input date contains month, day of the month and time', async () => {
      const time = '4pm';
      const tomorrow = new Date(today.getTime() + oneDayInMilliseconds);
      const inputMonth = tomorrow.getMonth() + 1;
      const inputMonthName = MONTH_SHORT_NAMES[tomorrow.getMonth()];
      const inputDayOfTheMonth = tomorrow.getDate();
      const t = {
        ...TASK,
        title: `Test @${inputMonthName} ${inputDayOfTheMonth} ${time} ${minuteEstimate}m`,
      };
      const parsedTaskInfo = await shortSyntax(t, CONFIG, []);
      const taskChanges = parsedTaskInfo?.taskChanges;
      const dueWithTime = taskChanges?.dueWithTime as number;
      expect(
        checkIfCorrectDateMonthAndYear(
          dueWithTime,
          inputDayOfTheMonth,
          inputMonth,
          tomorrow.getFullYear(),
          16,
        ),
      ).toBeTrue();
      expect(taskChanges?.timeEstimate).toEqual(minuteEstimate * 60 * 1000);
    });
  });

  describe('time unit clusters', () => {
    const testCases: [string, number | undefined, number | undefined][] = [
      ['1h 30m', 90, undefined],
      ['2h5m', 125, undefined],
      ['1h 30m /', undefined, 90],
      ['2h5m/', undefined, 125],
      ['1h 30m / 12h', 720, 90],
      ['1.25h / 1h 4m', 64, 75],
      ['2h5m/3h', 180, 125],
    ];

    for (const [title, timeEstimateMins, timeSpentMins] of testCases) {
      const timeEstimate =
        typeof timeEstimateMins === 'number' ? timeEstimateMins * 60 * 1000 : undefined;
      const timeSpentOnDay =
        typeof timeSpentMins === 'number' ? timeSpentMins * 60 * 1000 : undefined;
      it(`should parse ${
        timeEstimate === undefined
          ? 'no time estimate'
          : 'time estimate of ' + timeEstimate
      } and ${
        timeSpentOnDay === undefined
          ? 'no time spent on day'
          : 'time spent on day of ' + timeSpentOnDay
      } from "${title}"`, async () => {
        const task = {
          ...TASK,
          title,
        };
        const result = await shortSyntax(task, CONFIG, [], []);
        expect(result?.taskChanges.timeEstimate).toBe(timeEstimate);
        expect(result?.taskChanges.timeSpentOnDay?.[getDbDateStr()]).toBe(timeSpentOnDay);
      });
    }
  });

  describe('case sensitivity (#6515)', () => {
    it('should not parse uppercase 3D in task title', async () => {
      const t = { ...TASK, title: 'create 3D floor plan' };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual(undefined);
    });

    it('should not parse mixed case 3D in task title', async () => {
      const t = { ...TASK, title: 'create 3d floor plan' };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual(undefined);
    });

    it('should not parse uppercase 3M in task title', async () => {
      const t = { ...TASK, title: 'compare 3M products' };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual(undefined);
    });

    it('should not parse uppercase 3H in task title', async () => {
      const t = { ...TASK, title: 'task 3H' };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual(undefined);
    });

    it('should still parse lowercase 3m as time estimate', async () => {
      const t = { ...TASK, title: 'task 3m' };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '3m']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'task',
          timeEstimate: 180000,
        },
      });
    });

    it('should still parse lowercase 3h as time estimate', async () => {
      const t = { ...TASK, title: 'task 3h' };
      const r = await shortSyntax(t, CONFIG);
      expect(r).toEqual({
        newTagTitles: [],
        remindAt: null,
        repeat: null,
        parsedRanges: expectedRanges(t.title, [['estimate', '3h']]),
        projectId: undefined,
        attachments: [],
        taskChanges: {
          title: 'task',
          timeEstimate: 10800000,
        },
      });
    });
  });

  describe('URL attachments', () => {
    const EXTRACT_CONFIG = { ...CONFIG, urlBehavior: 'extract' as const };

    it('should extract single URL with https protocol', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.attachments[0].type).toBe('LINK');
      expect(r?.attachments[0].icon).toBe('bookmark');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should extract single URL with http protocol', async () => {
      const t = {
        ...TASK,
        title: 'Task http://example.com',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('http://example.com');
      expect(r?.attachments[0].type).toBe('LINK');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should extract single URL with file:// protocol', async () => {
      const t = {
        ...TASK,
        title: 'Task file:///path/to/document.pdf',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('file:///path/to/document.pdf');
      expect(r?.attachments[0].type).toBe('FILE');
      expect(r?.attachments[0].icon).toBe('insert_drive_file');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should extract single URL with www prefix', async () => {
      const t = {
        ...TASK,
        title: 'Task www.example.com',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('//www.example.com');
      expect(r?.attachments[0].type).toBe('LINK');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should handle multiple URLs with mixed protocols', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com www.test.org file:///home/doc.txt',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(3);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.attachments[0].type).toBe('LINK');
      expect(r?.attachments[1].path).toBe('//www.test.org');
      expect(r?.attachments[1].type).toBe('LINK');
      expect(r?.attachments[2].path).toBe('file:///home/doc.txt');
      expect(r?.attachments[2].type).toBe('FILE');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should detect image URLs as IMG type for https', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com/image.png',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].type).toBe('IMG');
      expect(r?.attachments[0].icon).toBe('image');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should detect image URLs as IMG type for file://', async () => {
      const t = {
        ...TASK,
        title: 'Task file:///path/to/image.jpg',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].type).toBe('IMG');
      expect(r?.attachments[0].icon).toBe('image');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should work correctly with combined short syntax', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com @tomorrow #urgent 30m',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG, ALL_TAGS);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.taskChanges.title).toBe('Task');
      expect(r?.taskChanges.timeEstimate).toBe(1800000);
      expect(r?.newTagTitles).toContain('urgent');
      expect(r?.taskChanges.dueWithTime).toBeDefined();
    });

    it('should clean URLs from title properly', async () => {
      const t = {
        ...TASK,
        title: 'Task with https://example.com in middle',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.taskChanges.title).toBe('Task with in middle');
      expect(r?.attachments.length).toBe(1);
    });

    it('should handle Windows file paths', async () => {
      const t = {
        ...TASK,
        title: 'Task file:///C:/Users/name/document.pdf',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('file:///C:/Users/name/document.pdf');
      expect(r?.attachments[0].type).toBe('FILE');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should handle Unix file paths', async () => {
      const t = {
        ...TASK,
        title: 'Task file:///home/user/document.txt',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('file:///home/user/document.txt');
      expect(r?.attachments[0].type).toBe('FILE');
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should not parse URLs for issue tasks', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com',
        issueId: 'ISSUE-123',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeUndefined();
    });

    it('should handle URLs with trailing punctuation', async () => {
      const t = {
        ...TASK,
        title: 'Check https://example.com.',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.taskChanges.title).toBe('Check .');
    });

    it('should extract basename as attachment title', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com/path/to/file.pdf',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].title).toBe('file');
    });

    it('should extract basename correctly for URLs with trailing slash', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com/projects/',
      };
      const r = await shortSyntax(t, EXTRACT_CONFIG);
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com/projects/');
      expect(r?.attachments[0].title).toBe('projects');
      expect(r?.taskChanges.title).toBe('Task');
    });
  });

  describe('URL behavior modes', () => {
    it('should remove URL from title when urlBehavior is "extract"', async () => {
      const t = {
        ...TASK,
        title: 'Check https://example.com for details',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.taskChanges.title).toBe('Check for details');
    });

    it('should use attachment title as task name when pasting a bare URL with urlBehavior "extract"', async () => {
      const t = {
        ...TASK,
        title: 'https://example.com/my-cool-page',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com/my-cool-page');
      expect(r?.taskChanges.title).toBe('my-cool-page');
    });

    it('should use domain basename as task name when pasting a root URL with urlBehavior "extract"', async () => {
      const t = {
        ...TASK,
        title: 'https://example.com',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
      expect(r).toBeDefined();
      expect(r?.taskChanges.title).toBe('example');
    });

    it('should keep URL in title and add attachment when urlBehavior is "keep-and-attach"', async () => {
      const t = {
        ...TASK,
        title: 'Check https://example.com for details',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep-and-attach' });
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.taskChanges.title).toBe('Check https://example.com for details');
    });

    it('should keep URL in title without attachment when urlBehavior is "keep"', async () => {
      const t = {
        ...TASK,
        title: 'Check https://example.com for details',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep' });
      expect(r).toBeUndefined();
    });

    it('should keep multiple URLs in title and add attachments when urlBehavior is "keep-and-attach"', async () => {
      const t = {
        ...TASK,
        title: 'Check https://example.com and www.test.org',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep-and-attach' });
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(2);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.attachments[1].path).toBe('//www.test.org');
      expect(r?.taskChanges.title).toBe('Check https://example.com and www.test.org');
    });

    it('should remove multiple URLs from title when urlBehavior is "extract"', async () => {
      const t = {
        ...TASK,
        title: 'Check https://example.com and www.test.org',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(2);
      expect(r?.taskChanges.title).toBe('Check and');
    });

    it('should work with keep-and-attach mode and other short syntax', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com @tomorrow #urgent 30m',
      };
      const r = await shortSyntax(
        t,
        { ...CONFIG, urlBehavior: 'keep-and-attach' },
        ALL_TAGS,
      );
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://example.com');
      expect(r?.taskChanges.title).toBe('Task https://example.com');
      expect(r?.taskChanges.timeEstimate).toBe(1800000);
      expect(r?.newTagTitles).toContain('urgent');
      expect(r?.taskChanges.dueWithTime).toBeDefined();
    });

    it('should work with keep mode and other short syntax', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com @tomorrow #urgent 30m',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep' }, ALL_TAGS);
      expect(r).toBeDefined();
      // In 'keep' mode, URL is not added as attachment, so attachments should be empty or undefined
      expect(r?.attachments?.length || 0).toBe(0);
      expect(r?.taskChanges.title).toBe('Task https://example.com');
      expect(r?.taskChanges.timeEstimate).toBe(1800000);
      expect(r?.newTagTitles).toContain('urgent');
      expect(r?.taskChanges.dueWithTime).toBeDefined();
    });

    it('should create attachments in extract and keep-and-attach modes', async () => {
      const t1 = {
        ...TASK,
        title: 'Task https://example.com',
      };
      const t2 = {
        ...TASK,
        title: 'Task https://example.com',
      };

      const extractResult = await shortSyntax(t1, { ...CONFIG, urlBehavior: 'extract' });
      const keepAndAttachResult = await shortSyntax(t2, {
        ...CONFIG,
        urlBehavior: 'keep-and-attach',
      });

      expect(extractResult?.attachments.length).toBe(1);
      expect(keepAndAttachResult?.attachments.length).toBe(1);
      expect(extractResult?.attachments[0].path).toBe(
        keepAndAttachResult?.attachments[0].path,
      );
      expect(extractResult?.attachments[0].type).toBe(
        keepAndAttachResult?.attachments[0].type,
      );
    });

    it('should use default urlBehavior "keep" from CONFIG', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com',
      };
      // CONFIG has urlBehavior: 'keep' as default (from updated default config)
      const r = await shortSyntax(t, CONFIG);
      // In 'keep' mode, URL stays in title but no attachment is created, so no changes
      expect(r).toBeUndefined();
    });

    it('should use default urlBehavior "keep" when undefined', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: undefined });
      // When urlBehavior is undefined, defaults to 'keep' mode
      expect(r).toBeUndefined();
    });

    it('should not create duplicate attachments in keep-and-attach mode', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com',
        attachments: [
          {
            id: 'existing-1',
            type: 'LINK' as const,
            path: 'https://example.com',
            title: 'example',
            icon: 'bookmark',
          },
        ],
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep-and-attach' });
      // Should return undefined because URL already exists as attachment and title unchanged
      expect(r).toBeUndefined();
    });

    it('should not create duplicate attachments in extract mode', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com',
        attachments: [
          {
            id: 'existing-1',
            type: 'LINK' as const,
            path: 'https://example.com',
            title: 'example',
            icon: 'bookmark',
          },
        ],
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
      // Should still remove URL from title but not create duplicate attachment
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(0);
      expect(r?.taskChanges.title).toBe('Task');
    });

    it('should create attachment for new URL even with existing attachments in keep-and-attach mode', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com https://newsite.com',
        attachments: [
          {
            id: 'existing-1',
            type: 'LINK' as const,
            path: 'https://example.com',
            title: 'example',
            icon: 'bookmark',
          },
        ],
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep-and-attach' });
      expect(r).toBeDefined();
      expect(r?.attachments.length).toBe(1);
      expect(r?.attachments[0].path).toBe('https://newsite.com');
      expect(r?.taskChanges.title).toBe('Task https://example.com https://newsite.com');
    });

    it('should not create any attachments in keep mode even with URLs', async () => {
      const t = {
        ...TASK,
        title: 'Task https://example.com https://newsite.com',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep' });
      expect(r).toBeUndefined();
    });

    describe('markdown links (issue #7032)', () => {
      it('should not extract URL from markdown link in keep mode', async () => {
        const t = {
          ...TASK,
          title: 'Add [Website](https://example.com/)',
        };
        const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'keep' });
        expect(r).toBeUndefined();
      });

      it('should extract correct URL from markdown link in extract mode', async () => {
        const t = {
          ...TASK,
          title: 'Add [Website](https://example.com/)',
        };
        const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
        expect(r).toBeDefined();
        expect(r?.attachments.length).toBe(1);
        expect(r?.attachments[0].path).toBe('https://example.com/');
        expect(r?.taskChanges.title).toBe('Add Website');
      });

      it('should extract correct URL from markdown link in keep-and-attach mode', async () => {
        const t = {
          ...TASK,
          title: 'Add [Website](https://example.com/)',
        };
        const r = await shortSyntax(t, {
          ...CONFIG,
          urlBehavior: 'keep-and-attach',
        });
        expect(r).toBeDefined();
        expect(r?.attachments.length).toBe(1);
        expect(r?.attachments[0].path).toBe('https://example.com/');
        // keep-and-attach preserves the original title
        expect(r?.taskChanges.title).toBe('Add [Website](https://example.com/)');
      });

      it('should handle markdown link with trailing text', async () => {
        const t = {
          ...TASK,
          title: 'Check [docs](https://example.com/docs) for details',
        };
        const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
        expect(r).toBeDefined();
        expect(r?.attachments.length).toBe(1);
        expect(r?.attachments[0].path).toBe('https://example.com/docs');
        expect(r?.taskChanges.title).toBe('Check docs for details');
      });

      it('should handle markdown link with parentheses in URL', async () => {
        const t = {
          ...TASK,
          title: 'Read [article](https://en.wikipedia.org/wiki/C_(programming_language))',
        };
        const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
        expect(r).toBeDefined();
        expect(r?.attachments.length).toBe(1);
        expect(r?.attachments[0].path).toBe(
          'https://en.wikipedia.org/wiki/C_(programming_language)',
        );
        expect(r?.taskChanges.title).toBe('Read article');
      });

      it('should handle multiple markdown links in extract mode', async () => {
        const t = {
          ...TASK,
          title: '[Site1](https://a.com) and [Site2](https://b.com)',
        };
        const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
        expect(r).toBeDefined();
        expect(r?.attachments.length).toBe(2);
        expect(r?.attachments[0].path).toBe('https://a.com');
        expect(r?.attachments[1].path).toBe('https://b.com');
        expect(r?.taskChanges.title).toBe('Site1 and Site2');
      });

      it('should handle mixed markdown link and plain URL in extract mode', async () => {
        const t = {
          ...TASK,
          title: '[docs](https://a.com) and https://b.com',
        };
        const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
        expect(r).toBeDefined();
        expect(r?.attachments.length).toBe(2);
        expect(r?.attachments[0].path).toBe('https://a.com');
        expect(r?.attachments[1].path).toBe('https://b.com');
        expect(r?.taskChanges.title).toBe('docs and');
      });

      // The stripped characters are the '[' and the '](url)' — the display
      // text stays, so the highlight must cover the brackets, not the label.
      it('should highlight the stripped markdown syntax around the display text', async () => {
        const title = 'Check [docs](https://example.com/docs) for details';
        const r = await shortSyntax(
          { ...TASK, title },
          { ...CONFIG, urlBehavior: 'extract' },
        );
        expect(r?.parsedRanges).toEqual([
          { type: 'url', start: 6, end: 7 },
          { type: 'url', start: 11, end: 38 },
        ]);
        expect(title.slice(6, 7)).toBe('[');
        expect(title.slice(11, 38)).toBe('](https://example.com/docs)');
      });

      it('should highlight markdown syntax and a plain URL in the same title', async () => {
        const title = '[docs](https://a.com) and https://b.com';
        const r = await shortSyntax(
          { ...TASK, title },
          { ...CONFIG, urlBehavior: 'extract' },
        );
        expect(r?.parsedRanges).toEqual([
          { type: 'url', start: 0, end: 1 },
          { type: 'url', start: 5, end: 21 },
          { type: 'url', start: 26, end: 39 },
        ]);
        expect(title.slice(5, 21)).toBe('](https://a.com)');
        expect(title.slice(26, 39)).toBe('https://b.com');
      });

      it('should not touch the title when a markdown link carries no URL', async () => {
        const r = await shortSyntax(
          { ...TASK, title: 'Add [Website]()' },
          { ...CONFIG, urlBehavior: 'extract' },
        );
        expect(r).toBeUndefined();
      });

      // A URL-less link must survive whether or not the title happens to hold
      // another URL — otherwise unrelated text decides if the user keeps those
      // characters, and nothing is extracted in exchange for dropping them.
      it('should keep a URL-less markdown link when another URL is extracted', async () => {
        const title = 'Add [Website]() https://a.com';
        const r = await shortSyntax(
          { ...TASK, title },
          { ...CONFIG, urlBehavior: 'extract' },
        );
        expect(r?.attachments.length).toBe(1);
        expect(r?.attachments[0].path).toBe('https://a.com');
        expect(r?.taskChanges.title).toBe('Add [Website]()');
        expect(r?.parsedRanges).toEqual([{ type: 'url', start: 16, end: 29 }]);
        expect(title.slice(16, 29)).toBe('https://a.com');
      });

      it('should collapse only the markdown links that carry a URL', async () => {
        const title = '[a]() [b](https://b.com)';
        const r = await shortSyntax(
          { ...TASK, title },
          { ...CONFIG, urlBehavior: 'extract' },
        );
        expect(r?.attachments.length).toBe(1);
        expect(r?.attachments[0].path).toBe('https://b.com');
        expect(r?.taskChanges.title).toBe('[a]() b');
        expect(r?.parsedRanges).toEqual([
          { type: 'url', start: 6, end: 7 },
          { type: 'url', start: 8, end: 24 },
        ]);
        expect(title.slice(8, 24)).toBe('](https://b.com)');
      });
    });
  });

  // Positions come from the parser's offset map, not from searching the raw
  // text — these inputs are exactly the ones where searching guesses wrong
  describe('parsedRanges position tracking', () => {
    it('should not highlight an estimate inside a tag', async () => {
      const t = {
        ...TASK,
        title: '#1h retro 1h',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);
      expect(r?.taskChanges.title).toBe('retro');
      expect(r?.newTagTitles).toEqual(['1h']);
      expect(r?.parsedRanges).toEqual([
        { type: 'tag', start: 0, end: 3 },
        { type: 'estimate', start: 10, end: 12 },
      ]);
    });

    it('should not highlight an estimate inside a URL', async () => {
      const t = {
        ...TASK,
        title: 'Read https://ex.com/30m-guide later 30m',
      };
      const r = await shortSyntax(t, { ...CONFIG, urlBehavior: 'extract' });
      expect(r?.taskChanges.title).toBe('Read later');
      expect(r?.parsedRanges).toEqual([
        { type: 'url', start: 5, end: 29 },
        { type: 'estimate', start: 36, end: 39 },
      ]);
    });

    it('should split a due range around an earlier estimate removal', async () => {
      const t = {
        ...TASK,
        title: 'Call Bob @tomorrow 1h evening',
      };
      const now = new Date(2024, 0, 15, 10, 0, 0, 0);
      const r = await shortSyntax(t, CONFIG, undefined, undefined, now);
      expect(r?.taskChanges.title).toBe('Call Bob');
      expect(r?.parsedRanges).toEqual([
        { type: 'due', start: 9, end: 18 },
        { type: 'estimate', start: 19, end: 21 },
        { type: 'due', start: 22, end: 29 },
      ]);
    });

    it('should locate duplicate tag texts at distinct positions', async () => {
      const t = {
        ...TASK,
        title: 'A #blu #blu',
      };
      const r = await shortSyntax(t, CONFIG, ALL_TAGS);
      expect(r?.parsedRanges).toEqual([
        { type: 'tag', start: 2, end: 6 },
        { type: 'tag', start: 7, end: 11 },
      ]);
    });
  });
});

describe('parseTimeSpentChanges', () => {
  // Not the calendar day, so a parser that asks the clock fails.
  const DAY = '2026-03-14';

  it('should parse time estimate from title', () => {
    const result = parseTimeSpentChanges({ title: 'Subtask 30m' }, DAY);
    expect(result.timeEstimate).toBe(30 * 60 * 1000);
    expect(result.title).toBe('Subtask');
  });

  it('should parse time spent and estimate from title', () => {
    const result = parseTimeSpentChanges({ title: 'Subtask 10m/1h' }, DAY);
    expect(result.timeEstimate).toBe(60 * 60 * 1000);
    expect(result.timeSpentOnDay?.[DAY]).toBe(10 * 60 * 1000);
    expect(result.title).toBe('Subtask');
  });

  it('should set total time spent matching the parsed day entry (#12206)', () => {
    const result = parseTimeSpentChanges({ title: 'Subtask 10m/1h' }, DAY);
    expect(result.timeSpent).toBe(600000);
  });

  it('should not set total time spent when only an estimate is parsed', () => {
    const result = parseTimeSpentChanges({ title: 'Subtask 30m' }, DAY);
    expect('timeSpent' in result).toBe(false);
  });

  it('should return empty object for title without time syntax', () => {
    const result = parseTimeSpentChanges({ title: 'Just a regular subtask' }, DAY);
    expect(result).toEqual({});
  });

  it('should return empty object when title is undefined', () => {
    const result = parseTimeSpentChanges({}, DAY);
    expect(result).toEqual({});
  });

  it('should return empty object for empty string title', () => {
    const result = parseTimeSpentChanges({ title: '' }, DAY);
    expect(result).toEqual({});
  });

  it('should handle time-only title', () => {
    const result = parseTimeSpentChanges({ title: '2h' }, DAY);
    expect(result.timeEstimate).toBe(2 * 60 * 60 * 1000);
    expect(result.title).toBe('');
  });

  it('should work without timeSpentOnDay on the input', () => {
    const result = parseTimeSpentChanges({ title: 'Task 15m/' }, DAY);
    expect(result.timeSpentOnDay?.[DAY]).toBe(15 * 60 * 1000);
    expect(result.title).toBe('Task');
  });
});

describe('shortSyntax priority (p1-p3)', () => {
  const PRIORITY_CONFIG: ShortSyntaxConfig = CONFIG;
  const OFF_CONFIG: ShortSyntaxConfig = { ...CONFIG, isEnablePriority: false };
  const parse = (
    title: string,
    taskOverrides: Partial<TaskCopy> = {},
    config: ShortSyntaxConfig = PRIORITY_CONFIG,
    mode: 'combine' | 'replace' = 'combine',
  ): ReturnType<typeof shortSyntax> =>
    shortSyntax(
      { ...TASK, title, ...taskOverrides },
      config,
      ALL_TAGS,
      undefined,
      undefined,
      mode,
    );

  it('should be enabled by default', async () => {
    expect(CONFIG.isEnablePriority).toBe(true);
    expect((await parse('Fix login bug p1', {}, CONFIG))?.taskChanges.priority).toBe(3);
  });

  it('should be enabled for a config that predates the flag', async () => {
    const { isEnablePriority, ...legacyConfig } = CONFIG;
    expect(isEnablePriority).toBe(true);
    const r = await parse('Fix login bug p1', {}, legacyConfig);
    expect(r?.taskChanges.priority).toBe(3);
  });

  it('should be disabled when switched off', async () => {
    expect(await parse('Fix login bug p1', {}, OFF_CONFIG)).toBeUndefined();
  });

  [
    { token: 'p1', priority: 3 },
    { token: 'p2', priority: 2 },
    { token: 'p3', priority: 1 },
  ].forEach(({ token, priority }) => {
    it(`should map ${token} to priority ${priority} and strip it`, async () => {
      const title = `Fix login bug ${token}`;
      const r = await parse(title);
      expect(r?.taskChanges).toEqual({ priority, title: 'Fix login bug' } as any);
      expect(r?.parsedRanges).toEqual(expectedRanges(title, [['priority', token]]));
    });
  });

  it('should only match lowercase tokens', async () => {
    expect(await parse('Fix login bug P1')).toBeUndefined();
    expect(await parse('P2 Fix P3 incident')).toBeUndefined();
    const r = await parse('Fix P1 incident p2');
    expect(r?.taskChanges.priority).toBe(2);
    expect(r?.taskChanges.title).toBe('Fix P1 incident');
  });

  it('should match at the start and mid-title without leaving a double space', async () => {
    expect((await parse('p2 Fix login bug'))?.taskChanges.title).toBe('Fix login bug');
    const mid = await parse('Fix p2 login bug');
    expect(mid?.taskChanges.title).toBe('Fix login bug');
    expect(mid?.parsedRanges).toEqual(
      expectedRanges('Fix p2 login bug', [['priority', 'p2']]),
    );
  });

  [
    'Convert mp3 files',
    'Read chapter p10',
    'Check p0 alerts',
    'Ask about p4',
    'Order p1x adapter',
    'Fix bug p1.',
    'Fix bug (p1)',
    'Fix bug p1-ish',
    'pp1 thing',
  ].forEach((title) => {
    it(`should leave "${title}" alone`, async () => {
      expect(await parse(title)).toBeUndefined();
    });
  });

  it('should not treat a tag named p1 as priority', async () => {
    const r = await parse('Fix login bug #p1');
    expect(r?.taskChanges.priority).toBeUndefined();
    expect(r?.newTagTitles).toEqual(['p1']);
  });

  it('should consume every token and let the last one win', async () => {
    const title = 'Fix p3 login bug p1';
    const r = await parse(title);
    expect(r?.taskChanges.priority).toBe(3);
    expect(r?.taskChanges.title).toBe('Fix login bug');
    expect(r?.parsedRanges).toEqual(
      expectedRanges(title, [
        ['priority', 'p3'],
        ['priority', 'p1'],
      ]),
    );
    // Nothing is left for the add-task effect's re-parse of the clean title
    expect(await parse(r?.taskChanges.title as string)).toBeUndefined();
  });

  it('should strip adjacent tokens without leaving a double space', async () => {
    const r = await parse('Fix p2 p1 login');
    expect(r?.taskChanges.priority).toBe(3);
    expect(r?.taskChanges.title).toBe('Fix login');
  });

  it('should combine with tag, due date, estimate and project tokens', async () => {
    const projects = [{ id: 'work_id', title: 'Work' }] as Project[];
    const title = 'Fix login bug #blu p1 @tomorrow 30m +Work';
    const r = await shortSyntax({ ...TASK, title }, PRIORITY_CONFIG, ALL_TAGS, projects);
    expect(r?.taskChanges.priority).toBe(3);
    expect(r?.taskChanges.tagIds).toEqual(['blu_id']);
    expect(r?.taskChanges.timeEstimate).toBe(30 * 60 * 1000);
    expect(r?.taskChanges.dueWithTime).toBeDefined();
    expect(r?.projectId).toBe('work_id');
    expect(r?.taskChanges.title).toBe('Fix login bug');
    expect(r?.parsedRanges.find((pr) => pr.type === 'priority')).toEqual({
      type: 'priority',
      start: title.indexOf('p1'),
      end: title.indexOf('p1') + 2,
    });
  });

  it('should not hand the token digit to an unparseable due date', async () => {
    // Without the priority stage running first, the numeric-hour fallback
    // would read the "1" of "p1" as 01:00
    const r = await parse('Fix login bug @someday p1');
    expect(r?.taskChanges.priority).toBe(3);
    expect(r?.taskChanges.dueWithTime).toBeUndefined();
  });

  it('should not parse priority for issue tasks', async () => {
    expect(await parse('p1 crash on save', { issueId: 'ISSUE-1' })).toBeUndefined();
  });

  describe('title edits (replace mode)', () => {
    it('should set priority from an edited title, overwriting the old one', async () => {
      const r = await parse(
        'Fix login bug p1',
        { priority: 1 },
        PRIORITY_CONFIG,
        'replace',
      );
      expect(r?.taskChanges.priority).toBe(3);
      expect(r?.taskChanges.title).toBe('Fix login bug');
    });

    it('should leave the priority alone when the edited title has no token', async () => {
      const r = await parse(
        'Fix login bug #blu',
        { priority: 3 },
        PRIORITY_CONFIG,
        'replace',
      );
      expect(r?.taskChanges.tagIds).toEqual(['blu_id']);
      expect('priority' in (r?.taskChanges ?? {})).toBe(false);
    });

    it('should not parse when the flag is off', async () => {
      expect(
        await parse('Fix login bug p1', { priority: 1 }, OFF_CONFIG, 'replace'),
      ).toBeUndefined();
    });
  });
});

describe('shortSyntax recurrence', () => {
  // Wed Jan 17 2024, 10:00 local time
  const NOW = new Date(2024, 0, 17, 10, 0, 0, 0);

  const parse = async (title: string, now: Date = NOW): ReturnType<typeof shortSyntax> =>
    shortSyntax({ ...TASK, title }, CONFIG, [], [], now, 'combine', true);

  // Quick setting of a parsed preset recurrence; null for anything else (no
  // recurrence at all, or an interval — which has no preset by definition)
  const presetOf = (
    r: Awaited<ReturnType<typeof shortSyntax>>,
  ): RepeatQuickSetting | null =>
    r?.repeat?.type === 'PRESET' ? r.repeat.quickSetting : null;

  it('should parse "@every friday" as weekly repeat anchored to next friday', async () => {
    const r = await parse('Water plants @every friday');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    expect(r?.taskChanges.title).toBe('Water plants');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
    expect(due.getTime()).toBeGreaterThan(NOW.getTime());
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
  });

  it('should keep today as anchor when "@every wednesday" matches the current weekday', async () => {
    const r = await parse('Standup @every wednesday');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(3);
    expect(due.getDate()).toBe(17);
  });

  it('should parse weekday abbreviations and plurals', async () => {
    for (const syntax of ['@every fri', '@every fridays', '@every Fri']) {
      const r = await parse(`Water plants ${syntax}`);
      expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
      const due = new Date(r?.taskChanges.dueWithTime as number);
      expect(due.getDay()).toBe(5);
    }
  });

  it('should parse "@every friday 3pm" with a start time', async () => {
    const r = await parse('Team call @every friday 3pm');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    expect(r?.taskChanges.title).toBe('Team call');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
    expect(due.getHours()).toBe(15);
    expect(r?.taskChanges.hasPlannedTime).toBeUndefined();
  });

  it('should parse "@daily" as daily repeat without an anchor date', async () => {
    const r = await parse('Journal @daily');
    expect(presetOf(r)).toBe('DAILY');
    expect(r?.taskChanges.title).toBe('Journal');
    expect(r?.taskChanges.dueWithTime).toBeUndefined();
  });

  it('should parse "@daily 6am" with a time anchor', async () => {
    const r = await parse('Journal @daily 6am');
    expect(presetOf(r)).toBe('DAILY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getHours()).toBe(6);
  });

  it('should parse interval phrases as an interval recurrence', async () => {
    const expected: [string, string, number][] = [
      ['Water flowers @every 3 days', 'DAILY', 3],
      ['Review @every 2 weeks', 'WEEKLY', 2],
      ['Invoice @every 2 months', 'MONTHLY', 2],
      ['Checkup @every 2 years', 'YEARLY', 2],
      ['Deploy @every 10 day', 'DAILY', 10],
    ];
    for (const [title, repeatCycle, repeatEvery] of expected) {
      const r = await parse(title);
      expect(r?.repeat)
        .withContext(title)
        .toEqual({ type: 'INTERVAL', repeatCycle, repeatEvery } as never);
    }
  });

  it('should strip the whole interval phrase from the title', async () => {
    const r = await parse('Review @every 2 weeks');
    expect(r?.taskChanges.title).toBe('Review');
  });

  it('should parse "@every 2 fridays" as a weekly interval anchored to next friday', async () => {
    const r = await parse('Water plants @every 2 fridays');
    expect(r?.repeat).toEqual({
      type: 'INTERVAL',
      repeatCycle: 'WEEKLY',
      repeatEvery: 2,
    } as never);
    expect(r?.taskChanges.title).toBe('Water plants');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
    expect(due.getDate()).toBe(19);
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
  });

  it('should parse weekday interval abbreviations and singulars', async () => {
    for (const syntax of ['@every 3 fri', '@every 3 friday', '@every 3 Fridays']) {
      const r = await parse(`Water plants ${syntax}`);
      expect(r?.repeat)
        .withContext(syntax)
        .toEqual({ type: 'INTERVAL', repeatCycle: 'WEEKLY', repeatEvery: 3 } as never);
      const due = new Date(r?.taskChanges.dueWithTime as number);
      expect(due.getDay()).withContext(syntax).toBe(5);
    }
  });

  it('should collapse "@every 1 friday" to the weekly preset on friday', async () => {
    const r = await parse('Water plants @every 1 friday');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
  });

  it('should advance a weekday interval one week when the time today is already past', async () => {
    // Friday 17:00 — "@every 2 fridays 3pm" must not be due 2h in the past
    const r = await parse('Team call @every 2 fridays 3pm', new Date(2024, 0, 19, 17, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(26);
    expect(due.getHours()).toBe(15);
  });

  it('should NOT parse "@every 2 weekdays" as recurrence', async () => {
    // Every other workday is not expressible as a weekly cycle — five weekday
    // flags plus an interval means every other *week*, all five days
    const r = await parse('Standup @every 2 weekdays');
    expect(r?.repeat ?? null).toBeNull();
  });

  it('should collapse an interval of 1 to the equivalent preset', async () => {
    const expected: [string, RepeatQuickSetting][] = [
      ['Journal @every 1 day', 'DAILY'],
      ['Review @every 1 week', 'WEEKLY_CURRENT_WEEKDAY'],
      ['Invoice @every 1 month', 'MONTHLY_CURRENT_DATE'],
      ['Checkup @every 1 year', 'YEARLY_CURRENT_DATE'],
    ];
    for (const [title, quickSetting] of expected) {
      const r = await parse(title);
      expect(presetOf(r)).withContext(title).toBe(quickSetting);
    }
  });

  it('should not treat a zero or oversized interval as recurrence', async () => {
    for (const title of ['Review @every 0 days', 'Review @every 1000 days']) {
      const r = await parse(title);
      expect(r?.repeat ?? null)
        .withContext(title)
        .toBeNull();
    }
  });

  it('should not treat a bare ordinal interval as an interval', async () => {
    // "@every 2nd" stays monthly-on-the-2nd, not "every 2 <cycle>"
    const r = await parse('Pay rent @every 2nd', new Date(2024, 0, 20, 10, 0));
    expect(presetOf(r)).toBe('MONTHLY_CURRENT_DATE');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(2);
  });

  it('should not anchor a plain interval to a date', async () => {
    // No time given → the add-task bar seeds today as the first occurrence
    const r = await parse('Review @every 2 weeks');
    expect(r?.taskChanges.dueWithTime).toBeUndefined();
  });

  it('should keep today as the anchor weekday for "@every 2 weeks 6am" after 6am', async () => {
    // Wed Jan 17 10:00 — chrono alone would slide 6am to Thursday, silently
    // moving the recurrence one weekday over
    const r = await parse('Review @every 2 weeks 6am');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(3);
    expect(due.getDate()).toBe(24);
    expect(due.getHours()).toBe(6);
  });

  it("should let a daily interval take chrono's next occurrence of a passed time", async () => {
    // Every day is an occurrence, so tomorrow 6am is the correct first one
    const r = await parse('Water plants @every 2 days 6am');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(18);
    expect(due.getHours()).toBe(6);
  });

  it('should keep the day-of-month anchor for "@every 3 months 6am" after 6am', async () => {
    const r = await parse('Invoice @every 3 months 6am');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(17);
    expect(due.getMonth()).toBe(1);
    expect(due.getHours()).toBe(6);
  });

  it('should parse "@every weekday" as monday through friday', async () => {
    const r = await parse('Standup @every weekday');
    expect(presetOf(r)).toBe('MONDAY_TO_FRIDAY');
  });

  it('should not anchor "@every weekday 6am" to today\'s weekday', async () => {
    // Wed Jan 17 10:00 — every workday is an occurrence, so tomorrow 6am is the
    // right first one. Anchoring it the way the *_CURRENT_* presets are would
    // roll a whole week instead, to Wed the 24th.
    const r = await parse('Standup @every weekday 6am');
    expect(presetOf(r)).toBe('MONDAY_TO_FRIDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(18);
    expect(due.getHours()).toBe(6);
  });

  it('should skip the weekend for "@every weekday 6am" typed on a Friday after 6am', async () => {
    // Fri Jan 19 08:00 — chrono slides the passed 6am to Saturday, which the
    // workday preset excludes. getFirstRepeatOccurrence would put the task on
    // Monday off the config's weekday flags, so previewing Saturday would show
    // a first occurrence the task never gets.
    const r = await parse('Standup @every weekday 6am', new Date(2024, 0, 19, 8, 0));
    expect(presetOf(r)).toBe('MONDAY_TO_FRIDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(22);
    expect(due.getDay()).toBe(1);
    expect(due.getHours()).toBe(6);
  });

  it('should skip the weekend for "@every weekday 6am" typed on a Saturday', async () => {
    // Sat Jan 20 05:00 — 6am is still ahead, so chrono keeps today; the whole
    // weekend has to be skipped, not just the slid day.
    const r = await parse('Standup @every weekday 6am', new Date(2024, 0, 20, 5, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(22);
    expect(due.getDay()).toBe(1);
    expect(due.getHours()).toBe(6);
  });

  it('should keep the typed time when the skipped-over sunday springs forward', async () => {
    // The weekend skip steps through Sunday, which is the day DST changes. If
    // the typed time falls in the spring-forward gap, setDate normalizes it and
    // the shift sticks — and this one is not preview-only: the time is read back
    // off the parsed timestamp into the repeat config's startTime, so the task
    // would recur an hour late every workday.
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      // Timezone without a spring-forward transition (UTC, Tokyo).
      return;
    }
    const friday = new Date(gap.sunday);
    friday.setDate(friday.getDate() - 2);
    friday.setHours(gap.missingHour + 6, 0);
    const r = await parse(`Standup @every weekday ${gap.missingHour}:30am`, friday);
    expect(presetOf(r)).toBe('MONDAY_TO_FRIDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(1);
    expect(due.getHours()).toBe(gap.missingHour);
    expect(due.getMinutes()).toBe(30);
    expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
  });

  it('should carry the typed time when the anchor day itself springs forward', async () => {
    // Unlike the weekend skip, an anchor landing ON the transition day cannot
    // be repaired on the timestamp: the typed time does not exist that day, so
    // the Date can only hold the shifted hour. The typed wall-clock time must
    // travel separately (dueTimeStr) or the repeat config's startTime is wrong
    // for every later occurrence, where the time does exist.
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      // Timezone without a spring-forward transition (UTC, Tokyo).
      return;
    }
    const friday = new Date(gap.sunday);
    friday.setDate(friday.getDate() - 2);
    friday.setHours(10, 0);
    const r = await parse(`Backup @every sunday ${gap.missingHour}:30am`, friday);
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(0);
    expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
  });

  it('should carry the typed time when the monthly anchor day springs forward', async () => {
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      return;
    }
    const twoDaysBefore = new Date(gap.sunday);
    twoDaysBefore.setDate(twoDaysBefore.getDate() - 2);
    twoDaysBefore.setHours(10, 0);
    const dayOfMonth = gap.sunday.getDate();
    const suffix = [1, 21, 31].includes(dayOfMonth)
      ? 'st'
      : [2, 22].includes(dayOfMonth)
        ? 'nd'
        : [3, 23].includes(dayOfMonth)
          ? 'rd'
          : 'th';
    const r = await parse(
      `Pay rent @every ${dayOfMonth}${suffix} ${gap.missingHour}:30am`,
      twoDaysBefore,
    );
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(gap.sunday.getDate());
    expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
  });

  it('should carry the typed time when the weekly roll lands on the spring-forward sunday', async () => {
    // Typed on a Sunday after the typed time has passed, the anchor rolls +7
    // and lands on the transition Sunday, where the typed time does not exist.
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      return;
    }
    const prevSunday = new Date(gap.sunday);
    prevSunday.setDate(prevSunday.getDate() - 7);
    prevSunday.setHours(15, 0);
    const r = await parse(`Backup @every sunday ${gap.missingHour}:30am`, prevSunday);
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(0);
    expect(due.getTime()).toBeGreaterThan(prevSunday.getTime());
    expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
  });

  it('should parse "@every 15th" as monthly on next 15th', async () => {
    const r = await parse('Pay rent @every 15th', new Date(2024, 0, 20, 10, 0));
    expect(presetOf(r)).toBe('MONTHLY_CURRENT_DATE');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(15);
    expect(due.getMonth()).toBe(1);
  });

  it('should anchor "@every 15th" to the current month when still upcoming', async () => {
    const r = await parse('Pay rent @every 15th', new Date(2024, 0, 10, 10, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(15);
    expect(due.getMonth()).toBe(0);
  });

  it('should parse "@every month" and "@monthly" as monthly without anchor', async () => {
    for (const syntax of ['@every month', '@monthly']) {
      const r = await parse(`Backup ${syntax}`);
      expect(presetOf(r)).toBe('MONTHLY_CURRENT_DATE');
      expect(r?.taskChanges.dueWithTime).toBeUndefined();
    }
  });

  it('should parse "@yearly" and "@every year" as yearly', async () => {
    for (const syntax of ['@yearly', '@every year', '@annually']) {
      const r = await parse(`Checkup ${syntax}`);
      expect(presetOf(r)).toBe('YEARLY_CURRENT_DATE');
    }
  });

  it('should work combined with tags', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Water plants #blu @every sunday' },
      CONFIG,
      ALL_TAGS,
      [],
      NOW,
      'combine',
      true,
    );
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    expect(r?.taskChanges.tagIds).toEqual(['blu_id']);
    expect(r?.taskChanges.title).toBe('Water plants');
  });

  it('should NOT parse recurrence when isParseRepeat is false (title-edit path)', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Water plants @every friday' },
      CONFIG,
      [],
      [],
      NOW,
    );
    expect(r?.repeat).toBeNull();
    // chrono still finds the date within the phrase, as before this feature
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
  });

  it('should NOT parse a plain "@friday" as recurrence', async () => {
    const r = await parse('Water plants @friday');
    expect(r?.repeat).toBeNull();
    expect(r?.taskChanges.dueWithTime).toBeDefined();
  });

  it('should NOT parse deadline syntax "!every friday" as recurrence', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Taxes !every friday' },
      DEADLINE_CONFIG,
      [],
      [],
      NOW,
      'combine',
      true,
    );
    expect(r?.repeat).toBeNull();
  });

  it('should NOT treat a recurrence phrase mid-match as recurrence', async () => {
    const r = await parse('Meet @friday every week');
    expect(r?.repeat).toBeNull();
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
  });

  it('should NOT match an incomplete "@every"', async () => {
    const r = await parse('Task @every');
    expect(r?.repeat ?? null).toBeNull();
  });

  it('should NOT match words merely starting with a frequency word', async () => {
    const r = await parse('Meet @dailystandup');
    expect(r?.repeat ?? null).toBeNull();
  });

  it('should tolerate trailing punctuation after the phrase', async () => {
    for (const title of [
      'Water plants @every friday.',
      'Water plants @every friday,',
      'Journal @daily.',
    ]) {
      const r = await parse(title);
      expect(presetOf(r))
        .withContext(title)
        .toBe(title.includes('daily') ? 'DAILY' : 'WEEKLY_CURRENT_WEEKDAY');
    }
  });

  it('should join tolerated trailing punctuation to the preceding word', async () => {
    const expected: [string, string][] = [
      ['Water plants @every friday.', 'Water plants.'],
      ['Water plants @every friday,', 'Water plants,'],
      ['Buy milk @every friday, then rest', 'Buy milk, then rest'],
    ];
    for (const [title, cleaned] of expected) {
      const r = await parse(title);
      expect(r?.taskChanges.title).withContext(title).toBe(cleaned);
    }
  });

  it('should only absorb a chrono match directly following the phrase', async () => {
    const r = await parse('@every friday call mom tomorrow');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    expect(r?.taskChanges.title).toBe('call mom tomorrow');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(5);
  });

  it('should keep words between the phrase and a later date expression', async () => {
    const r = await parse('Standup @every monday and friday');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    expect(r?.taskChanges.title).toBe('Standup and friday');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(1);
  });

  it('should not leave a double space when absorbing an adjacent date mid-title', async () => {
    const r = await parse('Review @every week monday notes');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    expect(r?.taskChanges.title).toBe('Review notes');
  });

  it('should advance a weekly anchor one week when the time today is already past', async () => {
    // Friday 17:00 — "@every friday 3pm" must not be due 2h in the past
    const r = await parse('Team call @every friday 3pm', new Date(2024, 0, 19, 17, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(26);
    expect(due.getDay()).toBe(5);
    expect(due.getHours()).toBe(15);
  });

  it('should keep a same-day weekly anchor when the time is still ahead', async () => {
    const r = await parse('Team call @every friday 3pm', new Date(2024, 0, 19, 10, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(19);
    expect(due.getHours()).toBe(15);
  });

  it('should advance a monthly anchor one month when the time today is already past', async () => {
    const r = await parse('Pay rent @every 15th 3pm', new Date(2024, 0, 15, 17, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getMonth()).toBe(1);
    expect(due.getDate()).toBe(15);
    expect(due.getHours()).toBe(15);
  });

  // The *_CURRENT_* presets take their recurring weekday / day-of-month from
  // the first occurrence, so an already-passed time must roll a whole period —
  // letting chrono's forwardDate move it to tomorrow would silently change what
  // "@weekly" recurs on, depending only on the time of day it was typed.
  it('should keep today\'s weekday for "@weekly 6am" typed after 6am', async () => {
    // Wed Jan 17 10:00
    const r = await parse('Journal @weekly 6am');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(3);
    expect(due.getDate()).toBe(24);
    expect(due.getHours()).toBe(6);
  });

  it('should keep today as the "@weekly 6am" anchor when 6am is still ahead', async () => {
    const r = await parse('Journal @weekly 6am', new Date(2024, 0, 17, 3, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(3);
    expect(due.getDate()).toBe(17);
    expect(due.getHours()).toBe(6);
  });

  it('should keep today\'s day-of-month for "@monthly 6am" typed after 6am', async () => {
    const r = await parse('Report @monthly 6am');
    expect(presetOf(r)).toBe('MONTHLY_CURRENT_DATE');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getMonth()).toBe(1);
    expect(due.getDate()).toBe(17);
    expect(due.getHours()).toBe(6);
  });

  it('should keep today\'s date for "@yearly 6am" typed after 6am', async () => {
    const r = await parse('Renew domain @yearly 6am');
    expect(presetOf(r)).toBe('YEARLY_CURRENT_DATE');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getFullYear()).toBe(2025);
    expect(due.getMonth()).toBe(0);
    expect(due.getDate()).toBe(17);
    expect(due.getHours()).toBe(6);
  });

  it('should skip a month lacking the anchor day when rolling "@monthly 6am" forward', async () => {
    // Wed Jan 31 12:00 — February has no 31st, and clamping to Feb 29 would
    // make the repeat engine recur on the 29th from then on
    const r = await parse('Report @monthly 6am', new Date(2024, 0, 31, 12, 0));
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getMonth()).toBe(2);
    expect(due.getDate()).toBe(31);
    expect(due.getHours()).toBe(6);
  });

  it('should still let an explicit day beat the implied "@weekly" anchor', async () => {
    const r = await parse('Journal @weekly monday');
    expect(presetOf(r)).toBe('WEEKLY_CURRENT_WEEKDAY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDay()).toBe(1);
  });

  it('should leave "@daily 6am" on chrono\'s next-day roll', async () => {
    const r = await parse('Journal @daily 6am');
    expect(presetOf(r)).toBe('DAILY');
    const due = new Date(r?.taskChanges.dueWithTime as number);
    expect(due.getDate()).toBe(18);
    expect(due.getHours()).toBe(6);
  });
});

describe('shortSyntax nth weekday (@2monday)', () => {
  // Wed Jan 17 2024, 10:00 local time
  const NOW = new Date(2024, 0, 17, 10, 0, 0, 0);

  const parse = async (
    title: string,
    now: Date = NOW,
    mode: 'combine' | 'replace' = 'combine',
  ): ReturnType<typeof shortSyntax> =>
    shortSyntax({ ...TASK, title }, CONFIG, [], [], now, mode);

  const dueOf = (r: Awaited<ReturnType<typeof shortSyntax>>): Date =>
    new Date(r?.taskChanges.dueWithTime as number);

  // The nth occurrence of a weekday counting from today, n=1 being the next one
  const nthWeekdayFrom = (from: Date, weekday: number, nth: number): Date => {
    const diff = (weekday - from.getDay() + 7) % 7;
    const extraWeeks = (nth - 1) * 7;
    return new Date(
      from.getFullYear(),
      from.getMonth(),
      from.getDate() + diff + extraWeeks,
      12,
      0,
    );
  };

  const expectNthWeekday = (
    r: Awaited<ReturnType<typeof shortSyntax>>,
    weekday: number,
    nth: number,
    now: Date = NOW,
  ): void => {
    const expected = nthWeekdayFrom(now, weekday, nth);
    expect(formatDateToISO(dueOf(r))).toBe(formatDateToISO(expected));
    expect(dueOf(r).getDay()).toBe(weekday);
  };

  it('should parse "@2monday" as the Monday after next', async () => {
    const r = await parse('Water plants @2monday');
    expect(r?.taskChanges.title).toBe('Water plants');
    expectNthWeekday(r, 1, 2); // Mon Jan 22 + 7 = Mon Jan 29
    expect(dueOf(r).getDate()).toBe(29);
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
    expect(r?.repeat ?? null).toBeNull();
  });

  it('should parse "@4tuesday" as the fourth Tuesday', async () => {
    const r = await parse('Review @4tuesday');
    expect(r?.taskChanges.title).toBe('Review');
    expectNthWeekday(r, 2, 4); // Tue Jan 23 + 3 weeks = Tue Feb 13
    expect(dueOf(r).getDate()).toBe(13);
    expect(dueOf(r).getMonth()).toBe(1);
  });

  it('should treat "@1monday" exactly like "@monday"', async () => {
    const nth = await parse('Standup @1monday');
    const plain = await parse('Standup @monday');
    expect(nth?.taskChanges.title).toBe('Standup');
    expect(nth?.taskChanges.dueWithTime).toBe(plain?.taskChanges.dueWithTime);
    expect(nth?.taskChanges.hasPlannedTime).toBe(false);
  });

  for (const trigger of ['@', '!']) {
    for (const hour of [10, 12, 17]) {
      it(`should match plain ${trigger}monday without a time at ${hour}:00 on Monday`, async () => {
        const now = new Date(2024, 0, 22, hour, 0, 0, 0);
        const nth = await shortSyntax(
          { ...TASK, title: `Task ${trigger}1monday` },
          DEADLINE_CONFIG,
          [],
          [],
          now,
        );
        const plain = await shortSyntax(
          { ...TASK, title: `Task ${trigger}monday` },
          DEADLINE_CONFIG,
          [],
          [],
          now,
        );
        const expected = new Date(2024, 0, hour > 12 ? 29 : 22, 12);

        expect(nth?.taskChanges.title).toBe('Task');
        if (trigger === '@') {
          expect(nth?.taskChanges.dueWithTime).toBe(expected.getTime());
          expect(nth?.taskChanges.dueWithTime).toBe(plain?.taskChanges.dueWithTime);
          expect(nth?.taskChanges.hasPlannedTime).toBe(false);
        } else {
          expect(nth?.taskChanges.deadlineWithTime).toBe(expected.getTime());
          expect(nth?.taskChanges.deadlineWithTime).toBe(
            plain?.taskChanges.deadlineWithTime,
          );
          expect(nth?.taskChanges.hasDeadlineTime).toBe(false);
        }
      });
    }

    for (const [hour, expectedDay] of [
      [10, 29],
      [17, 5],
    ]) {
      it(`should count ${trigger}2monday on from ${trigger}1monday at ${hour}:00 on Monday`, async () => {
        // Before noon the first Monday is today, after noon it is Jan 29; the
        // second Monday is always the one after it, never the same day.
        const r = await shortSyntax(
          { ...TASK, title: `Task ${trigger}2monday` },
          DEADLINE_CONFIG,
          [],
          [],
          new Date(2024, 0, 22, hour),
        );
        const expected = new Date(2024, hour > 12 ? 1 : 0, expectedDay, 12);
        expect(
          trigger === '@' ? r?.taskChanges.dueWithTime : r?.taskChanges.deadlineWithTime,
        ).toBe(expected.getTime());
      });
    }

    it(`should keep ${trigger}1monday's explicitly timed occurrence exactly at now`, async () => {
      const now = new Date(2024, 0, 22, 15, 0, 0, 0);
      const nth = await shortSyntax(
        { ...TASK, title: `Task ${trigger}1monday 3pm` },
        DEADLINE_CONFIG,
        [],
        [],
        now,
      );
      const plain = await shortSyntax(
        { ...TASK, title: `Task ${trigger}monday 3pm` },
        DEADLINE_CONFIG,
        [],
        [],
        now,
      );
      const timestamp =
        trigger === '@'
          ? nth?.taskChanges.dueWithTime
          : nth?.taskChanges.deadlineWithTime;
      expect(timestamp).toBe(now.getTime());
      expect(timestamp).toBe(
        trigger === '@'
          ? plain?.taskChanges.dueWithTime
          : plain?.taskChanges.deadlineWithTime,
      );
    });
  }

  it('should support weekday abbreviations, plurals and casing', async () => {
    for (const title of ['Task @2mon', 'Task @2mondays', 'Task @2MON', 'Task @2Mon']) {
      const r = await parse(title);
      expect(r?.taskChanges.title).withContext(title).toBe('Task');
      expectNthWeekday(r, 1, 2);
    }
    for (const title of ['Task @4TUE', 'Task @4tues', 'Task @4tuesdays']) {
      const r = await parse(title);
      expect(r?.taskChanges.title).withContext(title).toBe('Task');
      expectNthWeekday(r, 2, 4);
    }
  });

  it('should accept whitespace between the number and the weekday', async () => {
    const r = await parse('Task @2 monday');
    expect(r?.taskChanges.title).toBe('Task');
    expectNthWeekday(r, 1, 2);
  });

  it('should support the full range of n (1..5)', async () => {
    for (const nth of [1, 2, 3, 4, 5]) {
      const r = await parse(`Task @${nth}monday`);
      expect(r?.taskChanges.title).withContext(`n=${nth}`).toBe('Task');
      expectNthWeekday(r, 1, nth);
    }
  });

  it('should anchor the date no matter what time of day it is typed', async () => {
    // 23:00 is past the 12:00 anchor; the result must still be the plain nth
    // weekday at noon, not rolled forward a week the way a passed *time* is.
    const late = new Date(2024, 0, 17, 23, 0, 0, 0);
    const r = await parse('Task @2monday', late);
    expectNthWeekday(r, 1, 2, late);
  });

  it('should parse a trailing time ("@2monday 3pm")', async () => {
    const r = await parse('Team call @2monday 3pm');
    expect(r?.taskChanges.title).toBe('Team call');
    expectNthWeekday(r, 1, 2);
    expect(dueOf(r).getHours()).toBe(15);
    expect(dueOf(r).getMinutes()).toBe(0);
    expect(r?.taskChanges.hasPlannedTime).toBeUndefined();
  });

  it('should DST-safely carry the typed time', async () => {
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      // Timezone without a spring-forward transition (UTC, Tokyo).
      return;
    }
    // The typed time is on a normal day, but the resolved day is the transition
    // Sunday: the timestamp cannot hold the wall-clock time, so it travels as
    // dueTimeStr, exactly like "@every friday 3pm".
    const wednesday = new Date(gap.sunday);
    wednesday.setDate(wednesday.getDate() - 4);
    wednesday.setHours(10, 0);
    const r = await parse(`Backup @1sunday ${gap.missingHour}:30am`, wednesday);
    expect(formatDateToISO(dueOf(r))).toBe(formatDateToISO(gap.sunday));
    expect(dueOf(r).getDay()).toBe(0);
    expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
  });

  for (const trigger of ['@', '!']) {
    for (const suffix of ['', 'am']) {
      it(`should retain ${trigger}1monday's valid time when today has a DST gap (${suffix || '24-hour'})`, async () => {
        const gap = findSpringForwardSunday(2026);
        if (!gap) {
          return;
        }
        const now = new Date(gap.sunday);
        now.setHours(0, 30);
        const token = `${trigger}1monday ${gap.missingHour}:30${suffix}`;
        const title = `Task ${token}`;
        const r = await shortSyntax({ ...TASK, title }, DEADLINE_CONFIG, [], [], now);
        const expected = new Date(gap.sunday);
        expected.setDate(expected.getDate() + 1);
        expected.setHours(gap.missingHour, 30, 0, 0);

        expect(r?.taskChanges.title).toBe('Task');
        expect(r?.parsedRanges).toEqual(
          expectedRanges(title, [[trigger === '@' ? 'due' : 'deadline', token]]),
        );
        if (trigger === '@') {
          expect(r?.taskChanges.dueWithTime).toBe(expected.getTime());
          expect(r?.taskChanges.hasPlannedTime).toBeUndefined();
          expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
        } else {
          expect(r?.taskChanges.deadlineWithTime).toBe(expected.getTime());
          expect(r?.taskChanges.hasDeadlineTime).toBe(true);
        }
      });
    }

    it(`should normalize ${trigger}1sunday's missing time on the target DST day`, async () => {
      const gap = findSpringForwardSunday(2026);
      if (!gap) {
        return;
      }
      const now = new Date(gap.sunday);
      now.setHours(0, 30);
      const r = await shortSyntax(
        { ...TASK, title: `Task ${trigger}1sunday ${gap.missingHour}:30am` },
        DEADLINE_CONFIG,
        [],
        [],
        now,
      );
      const expected = new Date(gap.sunday);
      expected.setHours(gap.missingHour, 30, 0, 0);

      expect(r?.taskChanges.title).toBe('Task');
      if (trigger === '@') {
        expect(r?.taskChanges.dueWithTime).toBe(expected.getTime());
        expect(r?.taskChanges.hasPlannedTime).toBeUndefined();
        expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
      } else {
        expect(r?.taskChanges.deadlineWithTime).toBe(expected.getTime());
        expect(r?.taskChanges.hasDeadlineTime).toBe(true);
      }
    });

    it(`should restore ${trigger}1sunday's typed time after advancing past a DST gap`, async () => {
      const gap = findSpringForwardSunday(2026);
      if (!gap) {
        return;
      }
      const now = new Date(gap.sunday);
      now.setHours(gap.missingHour + 2, 0);
      const r = await shortSyntax(
        { ...TASK, title: `Task ${trigger}1sunday ${gap.missingHour}:30am` },
        DEADLINE_CONFIG,
        [],
        [],
        now,
      );
      const expected = new Date(gap.sunday);
      expected.setDate(expected.getDate() + 7);
      expected.setHours(gap.missingHour, 30, 0, 0);

      expect(r?.taskChanges.title).toBe('Task');
      expect(
        trigger === '@' ? r?.taskChanges.dueWithTime : r?.taskChanges.deadlineWithTime,
      ).toBe(expected.getTime());
    });
  }

  it('should retain the clock time on the second Sunday when today has a DST gap', async () => {
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      return;
    }
    const now = new Date(gap.sunday);
    now.setHours(0, 30);
    const r = await parse(`Task @2sunday ${gap.missingHour}:30am`, now);
    const expected = new Date(gap.sunday);
    expected.setDate(expected.getDate() + 7);
    expected.setHours(gap.missingHour, 30, 0, 0);

    expect(r?.taskChanges.title).toBe('Task');
    expect(r?.taskChanges.dueWithTime).toBe(expected.getTime());
    expect(r?.taskChanges.dueTimeStr).toBe(`0${gap.missingHour}:30`);
  });

  it('should not reinterpret a rejected relative date during the clock-time retry', async () => {
    const gap = findSpringForwardSunday(2026);
    if (!gap) {
      return;
    }
    const saturday = new Date(gap.sunday);
    saturday.setDate(saturday.getDate() - 1);
    saturday.setHours(0, 30);
    const remainder = `tomorrow ${gap.missingHour}:30am`;
    const r = await parse(`Task @1monday ${remainder}`, saturday);
    const expected = new Date(gap.sunday);
    expected.setDate(expected.getDate() + 1);
    expected.setHours(12, 0, 0, 0);

    expect(r?.taskChanges.title).toBe(`Task ${remainder}`);
    expect(r?.taskChanges.dueWithTime).toBe(expected.getTime());
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
  });

  it('should not leave the weekday in the title (regression for #10285)', async () => {
    for (const title of ['Task @2monday', 'Task @9monday', 'Task @0monday']) {
      const r = await parse(title);
      expect(r?.taskChanges.title).withContext(title).toBe('Task');
    }
  });

  it('should not silently turn an out-of-range n into a time', async () => {
    // "@9monday" is not a valid nth weekday. Before this feature the numeric
    // fallback scheduled 09:00 and left "monday" behind. The weekday must be
    // consumed and no time invented.
    for (const title of ['Task @9monday', 'Task @0monday']) {
      const r = await parse(title);
      expect(r?.taskChanges.title).withContext(title).toBe('Task');
      expect(r?.taskChanges.dueWithTime).withContext(title).toBeUndefined();
      expect(r?.taskChanges.hasPlannedTime).withContext(title).toBeUndefined();
    }
  });

  it('should not mis-parse "@2m" as an nth weekday', async () => {
    // "@2m" stays a 2-minute estimate; the bare "@" is a 2-minute due time
    const r = await parse('Task @2m');
    expect(r?.taskChanges.title).toBe('Task');
    const due = dueOf(r);
    expect(due.getHours()).toBe(10);
    expect(due.getMinutes()).toBe(2);
  });

  it('should not mis-parse "@2" as an nth weekday', async () => {
    const r = await parse('Task @2');
    expect(r?.taskChanges.title).toBe('Task');
    expect(r?.taskChanges.dueWithTime).toBeDefined();
  });

  it('should not shadow the "@every 2 fridays" recurrence', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Water plants @every 2 fridays' },
      CONFIG,
      [],
      [],
      NOW,
      'combine',
      true,
    );
    expect(r?.repeat).toEqual({
      type: 'INTERVAL',
      repeatCycle: 'WEEKLY',
      repeatEvery: 2,
    } as never);
    expect(r?.taskChanges.title).toBe('Water plants');
  });

  it('should highlight the whole token and support the clear path (replace mode)', async () => {
    const title = 'Water plants @2monday';
    const r = await parse(title);
    expect(r?.parsedRanges).toEqual(expectedRanges(title, [['due', '@2monday']]));

    const cleared = await parse(title, NOW, 'replace');
    expect(cleared?.taskChanges.title).toBe('Water plants');
  });

  it('should work in a title edit (isParseRepeat false, the default)', async () => {
    // Nothing in the nth-weekday parser may depend on isParseRepeat
    const r = await parse('Standup @2friday');
    expect(r?.taskChanges.title).toBe('Standup');
    expectNthWeekday(r, 5, 2);
  });

  it('should coexist with a following time estimate', async () => {
    const r = await parse('Call @2monday 25m');
    expect(r?.taskChanges.title).toBe('Call');
    expectNthWeekday(r, 1, 2);
    expect(r?.taskChanges.timeEstimate).toBe(25 * 60 * 1000);
  });

  it('should strip trailing punctuation with the token', async () => {
    const r = await parse('Dinner @2mondays.');
    expect(r?.taskChanges.title).toBe('Dinner.');
    expectNthWeekday(r, 1, 2);
  });

  it('should leave a trailing date in the title instead of swallowing it', async () => {
    // The date comes from the phrase; only a trailing clock time is absorbed
    const r = await parse('Task @2friday tomorrow');
    expect(r?.taskChanges.title).toBe('Task tomorrow');
    expectNthWeekday(r, 5, 2);
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
  });

  it('should read a spaced hour and weekday as a time, not an nth weekday', async () => {
    // Only "@<1..5> <weekday>" is the spaced nth form; "@10 fri" is Friday 10:00
    for (const [title, hour] of [
      ['Call @10 fri', 10],
      ['Call @15 friday', 15],
    ] as const) {
      const r = await parse(title);
      expect(r?.taskChanges.title).withContext(title).toBe('Call');
      const due = dueOf(r);
      expect(due.getDay()).withContext(title).toBe(5);
      expect(formatDateToISO(due)).withContext(title).toBe('2024-01-19');
      expect(due.getHours()).withContext(title).toBe(hour);
    }
  });

  it('should not claim a spaced count with a leading zero ("@05 fri")', async () => {
    const r = await parse('Call @05 fri');
    expect(dueOf(r).getDay()).toBe(5);
    expect(formatDateToISO(dueOf(r))).toBe('2024-01-19');
  });

  it('should not absorb a chrono match further into the remainder', async () => {
    // "tomorrow" belongs to the title; only the token itself is the due date
    const r = await parse('Standup @2monday and friday');
    expect(r?.taskChanges.title).toBe('Standup and friday');
    expectNthWeekday(r, 1, 2);
  });

  it('should still parse "@every monday" as a recurrence', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Standup @every monday' },
      CONFIG,
      [],
      [],
      NOW,
      'combine',
      true,
    );
    expect(r?.repeat?.type).toBe('PRESET');
    expect(r?.taskChanges.title).toBe('Standup');
  });

  it('should not consume a word the weekday only prefixes ("@2monx")', async () => {
    const r = await parse('Task @2monx');
    // Not an nth weekday, and digits glued to letters are no hour either, so
    // the token stays in the title as typed
    expect(r).toBeUndefined();
  });

  it('should also support the deadline form ("!2monday")', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Taxes !2monday' },
      DEADLINE_CONFIG,
      [],
      [],
      NOW,
    );
    expect(r?.taskChanges.title).toBe('Taxes');
    const deadline = new Date(r?.taskChanges.deadlineWithTime as number);
    expect(deadline.getDay()).toBe(1);
    expect(deadline.getDate()).toBe(29);
    expect(r?.taskChanges.hasDeadlineTime).toBe(false);
  });

  it('should support a trailing time on the deadline form ("!2monday 3pm")', async () => {
    const r = await shortSyntax(
      { ...TASK, title: 'Taxes !2monday 3pm' },
      DEADLINE_CONFIG,
      [],
      [],
      NOW,
    );
    expect(r?.taskChanges.title).toBe('Taxes');
    const deadline = new Date(r?.taskChanges.deadlineWithTime as number);
    expect(deadline.getDate()).toBe(29);
    expect(deadline.getHours()).toBe(15);
    expect(r?.taskChanges.hasDeadlineTime).toBe(true);
  });

  it('should advance one week when the explicitly typed time today is already past', async () => {
    // Mon Jan 22 2024, 17:00 local: the typed 15:00 is two hours in the past,
    // so today no longer counts as the first occurrence.
    const mondayEvening = new Date(2024, 0, 22, 17, 0, 0, 0);
    const r = await parse('Team call @1monday 3pm', mondayEvening);
    expect(r?.taskChanges.title).toBe('Team call');
    const due = dueOf(r);
    expect(due.getDay()).toBe(1);
    expect(formatDateToISO(due)).toBe('2024-01-29');
    expect(due.getHours()).toBe(15);
    expect(due.getMinutes()).toBe(0);
    expect(r?.taskChanges.hasPlannedTime).toBeUndefined();
  });

  it('should keep "@1monday 3pm" equivalent to "@monday 3pm" when the same-day time is past', async () => {
    const mondayEvening = new Date(2024, 0, 22, 17, 0, 0, 0);
    const nth = await parse('Team call @1monday 3pm', mondayEvening);
    const plain = await parse('Team call @monday 3pm', mondayEvening);
    expect(nth?.taskChanges.dueWithTime).toBe(plain?.taskChanges.dueWithTime);
  });

  it('should count a timed nth>1 on from the advanced first occurrence', async () => {
    // Mon Jan 22 2024, 17:00: today's 15:00 has passed, so "@1monday 3pm" is
    // Jan 29 and "@2monday 3pm" the Monday after it.
    const mondayEvening = new Date(2024, 0, 22, 17, 0, 0, 0);
    const r = await parse('Team call @2monday 3pm', mondayEvening);
    expect(formatDateToISO(dueOf(r))).toBe('2024-02-05');
    expect(dueOf(r).getHours()).toBe(15);
  });

  it('should keep a timed nth>1 one week after a first occurrence still ahead today', async () => {
    const mondayAfternoon = new Date(2024, 0, 22, 14, 0, 0, 0);
    const r = await parse('Team call @2monday 3pm', mondayAfternoon);
    expect(formatDateToISO(dueOf(r))).toBe('2024-01-29');
    expect(dueOf(r).getHours()).toBe(15);
  });

  it('should keep today when the typed time is still ahead of now', async () => {
    const mondayAfternoon = new Date(2024, 0, 22, 14, 0, 0, 0);
    const r = await parse('Team call @1monday 3pm', mondayAfternoon);
    expect(formatDateToISO(dueOf(r))).toBe('2024-01-22');
    expect(dueOf(r).getHours()).toBe(15);
    expect(r?.taskChanges.hasPlannedTime).toBeUndefined();
  });

  it('should advance a deadline one week when the explicitly typed time is already past', async () => {
    const mondayEvening = new Date(2024, 0, 22, 17, 0, 0, 0);
    const r = await shortSyntax(
      { ...TASK, title: 'Taxes !1monday 3pm' },
      DEADLINE_CONFIG,
      [],
      [],
      mondayEvening,
    );
    expect(r?.taskChanges.title).toBe('Taxes');
    const deadline = new Date(r?.taskChanges.deadlineWithTime as number);
    expect(deadline.getDay()).toBe(1);
    expect(formatDateToISO(deadline)).toBe('2024-01-29');
    expect(deadline.getHours()).toBe(15);
    expect(r?.taskChanges.hasDeadlineTime).toBe(true);
  });

  it('should keep a deadline today when its typed time is still ahead', async () => {
    const mondayAfternoon = new Date(2024, 0, 22, 14, 0, 0, 0);
    const r = await shortSyntax(
      { ...TASK, title: 'Taxes !1monday 3pm' },
      DEADLINE_CONFIG,
      [],
      [],
      mondayAfternoon,
    );
    const deadline = new Date(r?.taskChanges.deadlineWithTime as number);
    expect(formatDateToISO(deadline)).toBe('2024-01-22');
    expect(deadline.getHours()).toBe(15);
    expect(r?.taskChanges.hasDeadlineTime).toBe(true);
  });

  it('should remove the selected deadline token, not an earlier duplicate', async () => {
    // Regression: the deadline scanner skips the "!" glued to "wow" and
    // selects the second token. Removal and highlighting must target that
    // exact span — an unanchored text search would consume the first copy
    // and leave the title as "wow !2monday".
    const r = await shortSyntax(
      { ...TASK, title: 'wow!2monday !2monday' },
      DEADLINE_CONFIG,
      [],
      [],
      NOW,
    );
    expect(r?.taskChanges.title).toBe('wow!2monday');
    const deadline = new Date(r?.taskChanges.deadlineWithTime as number);
    expect(deadline.getDay()).toBe(1);
    expect(deadline.getDate()).toBe(29);
    // Literal positions: expectedRanges() would find the first copy of the
    // token text, which is exactly the ambiguity under test.
    expect(r?.parsedRanges).toEqual([{ type: 'deadline', start: 12, end: 20 }]);
  });
});

describe('shortSyntax localized dates', () => {
  // Tuesday, before the times used below
  const NOW = new Date(2026, 9, 20, 10, 0, 0, 0);

  const parseIn = async (
    locale: DateInputLocale,
    title: string,
    cfg = CONFIG,
    isParseRepeat = false,
  ): ReturnType<typeof shortSyntax> =>
    shortSyntax({ ...TASK, title }, cfg, [], [], NOW, 'combine', isParseRepeat, locale);

  const dueOf = (r: Awaited<ReturnType<typeof shortSyntax>>): Date =>
    new Date(r?.taskChanges.dueWithTime as number);

  // language → [tomorrow, friday, today at 18:00]. Each locale's date order is
  // its own convention here; the date-order block below varies it.
  const CASES: [
    language: string,
    isDayFirst: boolean,
    words: [string, string, string],
  ][] = [
    ['de', true, ['morgen', 'Freitag', 'heute 18:00']],
    ['es', true, ['mañana', 'viernes', 'hoy 18:00']],
    ['fi', true, ['huomenna', 'perjantai', 'tänään klo 18']],
    // "18h" would be a time estimate, see below
    ['fr', true, ['demain', 'vendredi', "aujourd'hui 18:00"]],
    ['it', true, ['domani', 'venerdì', 'oggi 18:00']],
    ['ja', false, ['明日', '金曜日', '今日18時']],
    ['nl', true, ['morgen', 'vrijdag', 'vandaag 18:00']],
    ['pt', true, ['amanhã', 'sexta-feira', 'hoje 18:00']],
    ['pt-br', true, ['amanhã', 'sexta-feira', 'hoje 18:00']],
    ['ru', true, ['завтра', 'пятница', 'сегодня 18:00']],
    // chrono's Swedish locale does not join a day word and a clock time
    ['sv', false, ['imorgon', 'fredag', '18:00']],
    ['uk', true, ['завтра', "п'ятниця", 'сьогодні 18:00']],
    ['vi', true, ['ngày mai', 'thứ sáu', 'hôm nay 18:00']],
    ['zh', false, ['明天', '星期五', '今天下午6点']],
    ['zh-tw', false, ['明天', '星期五', '今天下午6點']],
  ];

  CASES.forEach(([language, isDayFirst, [tomorrow, friday, todayAt18]]) => {
    describe(language, () => {
      const locale = { language, isDayFirst };

      it(`should parse "${tomorrow}" as tomorrow`, async () => {
        const r = await parseIn(locale, `Task @${tomorrow}`);
        expect(r?.taskChanges.title).toBe('Task');
        expect(formatDateToISO(dueOf(r))).toBe('2026-10-21');
        expect(r?.taskChanges.hasPlannedTime).toBe(false);
      });

      it(`should parse "${friday}" as the next Friday`, async () => {
        const r = await parseIn(locale, `Task @${friday}`);
        expect(r?.taskChanges.title).toBe('Task');
        expect(formatDateToISO(dueOf(r))).toBe('2026-10-23');
      });

      it(`should parse "${todayAt18}" as today at 18:00`, async () => {
        const r = await parseIn(locale, `Task @${todayAt18}`);
        expect(r?.taskChanges.title).toBe('Task');
        const due = dueOf(r);
        expect(formatDateToISO(due)).toBe('2026-10-20');
        expect(due.getHours()).toBe(18);
        expect(due.getMinutes()).toBe(0);
      });

      it('should still parse English dates', async () => {
        const r = await parseIn(locale, 'Task @tomorrow 3pm');
        expect(r?.taskChanges.title).toBe('Task');
        const due = dueOf(r);
        expect(formatDateToISO(due)).toBe('2026-10-21');
        expect(due.getHours()).toBe(15);
      });

      it('should parse localized deadlines', async () => {
        const r = await parseIn(locale, `Task !${tomorrow}`, {
          ...CONFIG,
          isEnableDeadline: true,
        });
        expect(r?.taskChanges.title).toBe('Task');
        expect(formatDateToISO(new Date(r?.taskChanges.deadlineWithTime as number))).toBe(
          '2026-10-21',
        );
      });
    });
  });

  it('should keep the time in a localized time-only remainder of a recurrence', async () => {
    const r = await parseIn(
      { language: 'de', isDayFirst: true },
      'Standup @every friday 15 Uhr',
      CONFIG,
      true,
    );
    expect(r?.repeat).toEqual({ type: 'PRESET', quickSetting: 'WEEKLY_CURRENT_WEEKDAY' });
    expect(r?.taskChanges.title).toBe('Standup');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-23');
    expect(due.getHours()).toBe(15);
  });

  it('should keep a localized time after an nth weekday', async () => {
    const r = await parseIn({ language: 'de', isDayFirst: true }, 'Task @2monday 15 Uhr');
    expect(r?.taskChanges.title).toBe('Task');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-11-02');
    expect(due.getHours()).toBe(15);
  });

  it('should read an hour written with "h" as a time estimate, not a time', async () => {
    // The estimate syntax runs before the date parsers, so the French "18h"
    // stays an estimate; "18:00" is the unambiguous way to write the time
    const r = await parseIn({ language: 'fr', isDayFirst: true }, 'Task @demain 18h');
    expect(r?.taskChanges.title).toBe('Task');
    expect(r?.taskChanges.timeEstimate).toBe(18 * 60 * 60 * 1000);
    expect(formatDateToISO(dueOf(r))).toBe('2026-10-21');
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
  });

  // #11180: chrono read "@09h" as "in 9 hours" (seconds included), so after
  // 15:00 the task landed on the next day
  [
    { language: 'fr', isDayFirst: true },
    { language: 'en', isDayFirst: false },
  ].forEach((locale) => {
    it(`should read "@09h" as 09:00 for ${locale.language}`, async () => {
      const afternoon = new Date(2026, 9, 20, 16, 0, 0, 0);
      const r = await shortSyntax(
        { ...TASK, title: 'Task @09h' },
        CONFIG,
        [],
        [],
        afternoon,
        'combine',
        false,
        locale,
      );
      expect(r?.taskChanges.title).toBe('Task');
      expect(r?.taskChanges.timeEstimate).toBeUndefined();
      const due = dueOf(r);
      // 09:00 has passed at 16:00, so the next 09:00
      expect(formatDateToISO(due)).toBe('2026-10-21');
      expect(due.getHours()).toBe(9);
      expect(due.getMinutes()).toBe(0);
      expect(due.getSeconds()).toBe(0);
      expect(r?.parsedRanges).toEqual(expectedRanges('Task @09h', [['due', '@09h']]));
    });

    it(`should read "@14h30" as 14:30 today for ${locale.language}`, async () => {
      const r = await parseIn(locale, 'Task @14h30');
      expect(r?.taskChanges.title).toBe('Task');
      const due = dueOf(r);
      expect(formatDateToISO(due)).toBe('2026-10-20');
      expect(due.getHours()).toBe(14);
      expect(due.getMinutes()).toBe(30);
    });
  });

  it('should read the issue\'s "@09h00" as 09:00', async () => {
    const r = await parseIn({ language: 'en', isDayFirst: false }, 'Task @09h00');
    expect(r?.taskChanges.title).toBe('Task');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-21');
    expect(due.getHours()).toBe(9);
    expect(due.getMinutes()).toBe(0);
  });

  it('should read "@2h" as 02:00, not in 2 hours', async () => {
    const r = await parseIn({ language: 'en', isDayFirst: false }, 'Task @2h');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-21');
    expect(due.getHours()).toBe(2);
    expect(r?.taskChanges.timeEstimate).toBeUndefined();
  });

  it('should join a day word after "@18h" to the time', async () => {
    // 18:00 is still ahead at NOW (10:00), so only the day word moves it
    const r = await parseIn({ language: 'fr', isDayFirst: true }, 'Task @18h demain');
    expect(r?.taskChanges.title).toBe('Task');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-21');
    expect(due.getHours()).toBe(18);
    expect(r?.parsedRanges).toEqual(
      expectedRanges('Task @18h demain', [['due', '@18h demain']]),
    );
  });

  it('should join a weekday after "@9h30" to the time', async () => {
    const r = await parseIn({ language: 'en', isDayFirst: false }, 'Task @9h30 friday');
    expect(r?.taskChanges.title).toBe('Task');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-23');
    expect(due.getHours()).toBe(9);
    expect(due.getMinutes()).toBe(30);
  });

  it('should keep a non-date word after "@09h" in the title', async () => {
    const r = await parseIn({ language: 'en', isDayFirst: false }, 'Task @09h call');
    // removing a token mid-title keeps both neighbouring spaces
    expect(r?.taskChanges.title).toBe('Task  call');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-21');
    expect(due.getHours()).toBe(9);
  });

  it('should read "@09h" followed by punctuation as 09:00', async () => {
    const r = await parseIn(
      { language: 'en', isDayFirst: false },
      'Call @09h, then review',
    );
    expect(r?.taskChanges.title).not.toContain('@09h');
    expect(r?.taskChanges.title).toContain('then review');
    const due = dueOf(r);
    expect(formatDateToISO(due)).toBe('2026-10-21');
    expect(due.getHours()).toBe(9);
    expect(due.getMinutes()).toBe(0);
  });

  // Documented: "@9h" is the clock time, never "in 9 hours" — also when
  // punctuation other than a comma follows it.
  ['Standup @9h: notes', 'Call (@9h) now', 'Call @9h; then review'].forEach((input) => {
    it(`should read "${input}" as 09:00`, async () => {
      const r = await parseIn({ language: 'en', isDayFirst: false }, input);
      const due = dueOf(r);
      expect(formatDateToISO(due)).toBe('2026-10-21');
      expect(due.getHours()).toBe(9);
      expect(due.getMinutes()).toBe(0);
    });
  });

  it('should read "!09h" as a 09:00 deadline', async () => {
    const r = await parseIn(
      { language: 'fr', isDayFirst: true },
      'Task !09h',
      DEADLINE_CONFIG,
    );
    expect(r?.taskChanges.title).toBe('Task');
    const deadline = new Date(r?.taskChanges.deadlineWithTime as number);
    // 09:00 has passed at NOW (10:00), so the next 09:00
    expect(formatDateToISO(deadline)).toBe('2026-10-21');
    expect(deadline.getHours()).toBe(9);
    expect(r?.taskChanges.hasDeadlineTime).toBe(true);
  });

  it('should keep an "@<n>h" that is no clock time in the title', async () => {
    const r = await parseIn({ language: 'fr', isDayFirst: true }, 'Task @25h');
    // nothing parsed, so the title is left as typed
    expect(r).toBeUndefined();
  });

  it('should leave a time the locale cannot join to its day word in the title', async () => {
    // chrono's Swedish locale reads only "idag"; the earlier match wins over
    // the English "18:00" further in
    const r = await parseIn({ language: 'sv', isDayFirst: false }, 'Task @idag 18:00');
    // removing a token mid-title keeps both neighbouring spaces
    expect(r?.taskChanges.title).toMatch(/^Task\s+18:00$/);
    expect(formatDateToISO(dueOf(r))).toBe('2026-10-20');
    expect(r?.taskChanges.hasPlannedTime).toBe(false);
  });

  it('should prefer the English reading when it starts earlier', async () => {
    // German alone reads only the "3pm" further in, which would leave
    // "tomorrow" in the title and schedule today
    const r = await parseIn({ language: 'de', isDayFirst: true }, 'Call @tomorrow 3pm');
    expect(r?.taskChanges.title).toBe('Call');
    expect(formatDateToISO(dueOf(r))).toBe('2026-10-21');
  });

  describe('languages beyond English and the UI language', () => {
    it('should not parse date words of other languages for English users', async () => {
      const r = await parseIn(DEFAULT_DATE_INPUT_LOCALE, 'Task @morgen');
      expect(r?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should not parse another language than the UI language', async () => {
      // "demain" is French; a German UI only adds German
      const r = await parseIn({ language: 'de', isDayFirst: true }, 'Task @demain');
      expect(r?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should read a word as a date only in the language that has it', async () => {
      // "mar" is a Spanish abbreviation of martes (Tuesday), ordinary text in English
      const es = await parseIn({ language: 'es', isDayFirst: true }, 'Task @mar');
      expect(es?.taskChanges.title).toBe('Task');
      expect(new Date(es?.taskChanges.dueWithTime as number).getDay()).toBe(2);

      const en = await parseIn(DEFAULT_DATE_INPUT_LOCALE, 'Task @mar');
      expect(en?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should parse English only for a UI language without a chrono locale', async () => {
      const ko = { language: 'ko', isDayFirst: false };
      const tomorrow = await parseIn(ko, 'Task @tomorrow');
      expect(formatDateToISO(dueOf(tomorrow))).toBe('2026-10-21');
      const morgen = await parseIn(ko, 'Task @morgen');
      expect(morgen?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should match the UI language case-insensitively', async () => {
      const r = await parseIn({ language: 'PT-BR', isDayFirst: true }, 'Task @amanhã');
      expect(formatDateToISO(dueOf(r))).toBe('2026-10-21');
    });
  });

  // #9340: an ambiguous numeric date follows the user's date format, in English
  // and in the locale parsers alike
  describe('date order', () => {
    it('should read 3/1 as March 1 for a month-first date format', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: false }, 'Task @3/1');
      expect(formatDateToISO(dueOf(r))).toBe('2027-03-01');
    });

    it('should read 3/1 as 3 January for a day-first date format', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: true }, 'Task @3/1');
      expect(formatDateToISO(dueOf(r))).toBe('2027-01-03');
    });

    it('should read a full numeric date day-first for a day-first date format', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: true }, 'Task @03-01-2027');
      expect(formatDateToISO(dueOf(r))).toBe('2027-01-03');
    });

    it('should keep an explicit past date in the past (#12434)', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: true }, 'Task @1.12.2025');
      expect(formatDateToISO(dueOf(r))).toBe('2025-12-01');
    });

    it('should still read an impossible month as the day for a month-first format', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: false }, 'Task @25/4');
      expect(formatDateToISO(dueOf(r))).toBe('2027-04-25');
    });

    it('should read ISO dates the same in either order', async () => {
      for (const isDayFirst of [true, false]) {
        const r = await parseIn({ language: 'en', isDayFirst }, 'Task @2027-03-01');
        expect(formatDateToISO(dueOf(r))).toBe('2027-03-01');
      }
    });

    it('should follow the date format, not the locale default, for German', async () => {
      // A German UI with a US date format picked in the settings
      const r = await parseIn({ language: 'de', isDayFirst: false }, 'Task @3/1');
      expect(formatDateToISO(dueOf(r))).toBe('2027-03-01');
    });

    it('should follow the date format, not the locale default, for Italian', async () => {
      // chrono's Italian parser defaults to month-first
      const r = await parseIn({ language: 'it', isDayFirst: true }, 'Task @3/1');
      expect(formatDateToISO(dueOf(r))).toBe('2027-01-03');
    });

    it('should follow the date format for locales with a fixed date order', async () => {
      // chrono's Russian parser is always day-first and its Japanese one always
      // month-first; English reads the same text in the user's order
      const ru = await parseIn({ language: 'ru', isDayFirst: false }, 'Task @3/1');
      expect(formatDateToISO(dueOf(ru))).toBe('2027-03-01');
      const ja = await parseIn({ language: 'ja', isDayFirst: true }, 'Task @3/1');
      expect(formatDateToISO(dueOf(ja))).toBe('2027-01-03');
    });

    it('should let the UI language win a tie in a locale that follows the date order', async () => {
      // French reads "mar 3" as Tuesday at 3:00, English as March 3
      const r = await parseIn({ language: 'fr', isDayFirst: true }, 'Task @mar 3');
      expect(r?.taskChanges.title).toBe('Task');
      const due = dueOf(r);
      expect(due.getDay()).toBe(2);
      expect(due.getHours()).toBe(3);
    });

    it('should keep the two-digit-year fix in locale parsers', async () => {
      // "90" would otherwise be read as the year 1990. Only the German parser
      // reads this whole phrase, so the fix must run on it, not just English.
      const r = await parseIn({ language: 'de', isDayFirst: true }, 'Task @25. April 90');
      const due = dueOf(r);
      expect(due.getFullYear()).toBeGreaterThanOrEqual(2026);
      expect(due.getDate()).toBe(25);
      expect(due.getMonth()).toBe(3);
    });

    // chrono's day-first flag also read the 20 to 25 after a month name as the
    // year ("@dec 24" → 2024-12-01); the date order is only for numeric dates
    it('should read the 20th to 25th after a month name as the day for a day-first format', async () => {
      for (const language of ['en', 'de']) {
        const locale = { language, isDayFirst: true };
        const dec24 = await parseIn(locale, 'Task @dec 24');
        expect(dec24?.taskChanges.title).withContext(language).toBe('Task');
        expect(formatDateToISO(dueOf(dec24)))
          .withContext(language)
          .toBe('2026-12-24');
        const march22 = await parseIn(locale, 'Task @march 22');
        expect(formatDateToISO(dueOf(march22)))
          .withContext(language)
          .toBe('2027-03-22');
      }
    });

    it('should keep the date of a month name with a time for a day-first format', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: true }, 'Task @nov 21 3pm');
      expect(r?.taskChanges.title).toBe('Task');
      const due = dueOf(r);
      expect(formatDateToISO(due)).toBe('2026-11-21');
      expect(due.getHours()).toBe(15);
    });

    it('should read a month-name deadline the same for a day-first format', async () => {
      const r = await parseIn({ language: 'en', isDayFirst: true }, 'Task !dec 24', {
        ...CONFIG,
        isEnableDeadline: true,
      });
      expect(r?.taskChanges.title).toBe('Task');
      expect(formatDateToISO(new Date(r?.taskChanges.deadlineWithTime as number))).toBe(
        '2026-12-24',
      );
    });
  });

  // A UI-language short word is a date only right after the trigger: further in
  // it is ordinary text, and a match there would eat the title up to it
  describe('UI-language words inside a token', () => {
    it('should parse complete attached day-dot-month dates and consume only their range', async () => {
      for (const [language, prefix, expression] of [
        ['de', 'Termin', '@3.okt'],
        ['de', 'Termin', '@3.okt.'],
        ['de', 'Termin', '@3.Oktober'],
        ['fi', 'Task', '@3.lokakuuta'],
      ]) {
        for (const isDayFirst of [true, false]) {
          for (const suffix of [
            '',
            ' vorbereiten',
            ', vorbereiten',
            '; vorbereiten',
            ': vorbereiten',
            '? vorbereiten',
            ',vorbereiten',
            ';vorbereiten',
            ':vorbereiten',
            '?vorbereiten',
          ]) {
            const title = `${prefix}${expression}${suffix}`;
            const context = `${title}, isDayFirst=${isDayFirst}`;
            const r = await parseIn({ language, isDayFirst }, title);
            expect(r?.taskChanges.title).withContext(context).toBe(`${prefix}${suffix}`);
            expect(formatDateToISO(dueOf(r)))
              .withContext(context)
              .toBe('2027-10-03');
            expect(r?.taskChanges.hasPlannedTime).withContext(context).toBe(false);
            expect(r?.parsedRanges)
              .withContext(context)
              .toEqual([
                {
                  type: 'due',
                  start: prefix.length,
                  end: prefix.length + expression.length,
                },
              ]);
          }
        }
      }
    });

    it('should keep an email before a full date word without adding dates', async () => {
      for (const [locale, template] of [
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail max@DOMAIN tomorrow reply'],
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail max@DOMAIN, tomorrow reply'],
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail <max@DOMAIN> tomorrow reply'],
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail max@DOMAIN. tomorrow reply'],
        [{ language: 'de', isDayFirst: true }, 'Mail an max@DOMAIN morgen beantworten'],
        [{ language: 'de', isDayFirst: true }, 'Mail an max@DOMAIN, morgen beantworten'],
        [{ language: 'de', isDayFirst: true }, 'Mail an <max@DOMAIN> morgen beantworten'],
        [{ language: 'de', isDayFirst: true }, 'Mail an max@DOMAIN. morgen beantworten'],
      ] as const) {
        for (const domain of ['example.com', 'firma2.de']) {
          const title = template.replace('DOMAIN', domain);
          const r = await parseIn(locale, title, { ...CONFIG, isEnableDeadline: true });
          expect(r?.taskChanges.title ?? title)
            .withContext(title)
            .toBe(title);
          for (const field of [
            'dueWithTime',
            'dueDay',
            'deadlineWithTime',
            'deadlineDay',
          ] as const) {
            expect(r?.taskChanges[field])
              .withContext(`${title}: ${field}`)
              .toBeUndefined();
          }
        }
      }
    });

    it('should keep an email whose domain looks like a date or an hour', async () => {
      for (const [locale, title] of [
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail anna@monday.com about it'],
        [DEFAULT_DATE_INPUT_LOCALE, 'Write to bob@tomorrow.io'],
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail info@1und1.de'],
        [DEFAULT_DATE_INPUT_LOCALE, 'Mail max@firma2.de'],
        [{ language: 'de', isDayFirst: true }, 'Mail an max@morgen.de beantworten'],
        [{ language: 'de', isDayFirst: true }, 'Mail an redaktion@heute.de'],
        [{ language: 'de', isDayFirst: true }, 'Mail user@3.okt.de morgen'],
        [{ language: 'de', isDayFirst: false }, 'Mail user@3.okt.de morgen'],
        [{ language: 'de', isDayFirst: true }, 'Mail user@3.com morgen'],
        [{ language: 'fi', isDayFirst: true }, 'Mail user@3.lokakuuta.fi'],
      ] as const) {
        const r = await parseIn(locale, title, { ...CONFIG, isEnableDeadline: true });
        expect(r?.taskChanges.title ?? title)
          .withContext(title)
          .toBe(title);
        expect(r?.taskChanges.dueWithTime).withContext(title).toBeUndefined();
        expect(r?.taskChanges.dueDay).withContext(title).toBeUndefined();
      }
    });

    it('should schedule an @date that follows an email address', async () => {
      for (const [locale, title, expectedTitle, day] of [
        [
          DEFAULT_DATE_INPUT_LOCALE,
          'Mail max@example.com @tomorrow',
          'Mail max@example.com',
          '2026-10-21',
        ],
        [
          DEFAULT_DATE_INPUT_LOCALE,
          'Mail anna@monday.com @friday',
          'Mail anna@monday.com',
          '2026-10-23',
        ],
        [
          { language: 'de', isDayFirst: true },
          'Mail an max@firma2.de @morgen',
          'Mail an max@firma2.de',
          '2026-10-21',
        ],
      ] as const) {
        const r = await parseIn(locale, title);
        expect(r?.taskChanges.title).withContext(title).toBe(expectedTitle);
        expect(formatDateToISO(dueOf(r)))
          .withContext(title)
          .toBe(day);
      }
    });

    it('should preserve date matches after prefixes that chrono leaves out', async () => {
      const cases: [string, string, string, number, boolean][] = [
        ['fr', '!d’ici vendredi', '2026-10-23', 12, false],
        ['fr', "!d'ici vendredi", '2026-10-23', 12, false],
        ['fr', '@l’après-midi', '2026-10-20', 14, false],
        ['fr', "@l'après-midi", '2026-10-20', 14, false],
        ['zh', '@在明天下午6点', '2026-10-21', 18, true],
        ['zh-tw', '@在明天下午6點', '2026-10-21', 18, true],
        ['it', '@il 1° novembre', '2026-11-01', 12, false],
        ['en', '@v2 tomorrow', '2026-10-21', 10, false],
        ['en', '!v2 tomorrow', '2026-10-21', 10, false],
      ];
      for (const [language, expression, day, hour, hasTime] of cases) {
        const r = await parseIn({ language, isDayFirst: true }, `Task ${expression}`, {
          ...CONFIG,
          isEnableDeadline: true,
        });
        expect(r?.taskChanges.title).withContext(expression).toBe('Task');
        const isDeadline = expression.startsWith('!');
        const date = new Date(
          (isDeadline
            ? r?.taskChanges.deadlineWithTime
            : r?.taskChanges.dueWithTime) as number,
        );
        expect(formatDateToISO(date)).withContext(expression).toBe(day);
        expect(date.getHours()).withContext(expression).toBe(hour);
        if (isDeadline) {
          expect(r?.taskChanges.hasDeadlineTime).withContext(expression).toBe(hasTime);
        } else {
          expect(r?.taskChanges.hasPlannedTime !== false)
            .withContext(expression)
            .toBe(hasTime);
        }
      }
    });

    it('should not read a German short word after an email address as a date', async () => {
      const title = 'Mail an max@firma.de so bald wie möglich';
      const r = await parseIn({ language: 'de', isDayFirst: true }, title);
      expect(r?.taskChanges.title ?? title).toBe(title);
      expect(r?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should not read a German short word after a mention as a date', async () => {
      const title = 'Ask @john what to do';
      const r = await parseIn({ language: 'de', isDayFirst: true }, title);
      expect(r?.taskChanges.title ?? title).toBe(title);
      expect(r?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should not read a Dutch short word after a mention as a date', async () => {
      const title = 'Mail @team zo snel mogelijk';
      const r = await parseIn({ language: 'nl', isDayFirst: true }, title);
      expect(r?.taskChanges.title ?? title).toBe(title);
      expect(r?.taskChanges.dueWithTime).toBeUndefined();
    });

    it('should still read a UI-language short word directly after the trigger', async () => {
      const r = await parseIn({ language: 'de', isDayFirst: true }, 'Task @so');
      expect(r?.taskChanges.title).toBe('Task');
      expect(dueOf(r).getDay()).toBe(0);
    });

    // chrono leaves the article or preposition out of the match, so the date
    // starts after it; dropping such a match made "@le 5 mars" fall back to
    // 05:00 and leave "mars" in the title
    it('should read a date after a leading article or preposition', async () => {
      const leMars = await parseIn(
        { language: 'fr', isDayFirst: true },
        'Task @le 5 mars',
      );
      expect(leMars?.taskChanges.title).toBe('Task');
      expect(formatDateToISO(dueOf(leMars))).toBe('2027-03-05');

      const elLunes = await parseIn(
        { language: 'es', isDayFirst: true },
        'Task @el lunes',
      );
      expect(elLunes?.taskChanges.title).toBe('Task');
      expect(formatDateToISO(dueOf(elLunes))).toBe('2026-10-26');

      const um15 = await parseIn({ language: 'de', isDayFirst: true }, 'Task @um 15 Uhr');
      expect(um15?.taskChanges.title).toBe('Task');
      expect(formatDateToISO(dueOf(um15))).toBe('2026-10-20');
      expect(dueOf(um15).getHours()).toBe(15);
    });
  });
});

// A bare time marks itself so a caller with its own day (the Planner's add bar)
// can put it on that day instead of the next occurrence from now
describe('shortSyntax isDueTimeOnly', () => {
  const NOW = new Date(2026, 5, 10, 16, 0, 0, 0);
  const parse = (title: string): ReturnType<typeof shortSyntax> =>
    shortSyntax({ ...TASK, title }, CONFIG, [], [], NOW);

  ['Call @3pm', 'Call @15:00', 'Call @15', 'Call @18h'].forEach((title) => {
    it(`should mark "${title}" as time only`, async () => {
      const r = await parse(title);
      expect(r?.taskChanges.dueWithTime).toBeDefined();
      expect(r?.taskChanges.isDueTimeOnly).toBeTrue();
    });
  });

  ['Call @tomorrow 3pm', 'Call @fri 3pm', 'Call @18h tomorrow', 'Call @tomorrow'].forEach(
    (title) => {
      it(`should not mark "${title}" as time only`, async () => {
        const r = await parse(title);
        expect(r?.taskChanges.dueWithTime).toBeDefined();
        expect(r?.taskChanges.isDueTimeOnly).toBeFalse();
      });
    },
  );
});
