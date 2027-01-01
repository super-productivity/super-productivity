import {
  parseDueDay,
  parseGraphData,
  parseOffsetDateTime,
  parseReminder,
  RawTask,
} from './from-graph';

const LISTS = [
  { id: 'L1', displayName: 'Tasks', wellknownListName: 'defaultList' },
  { id: 'L2', displayName: 'Groceries', wellknownListName: 'none' },
  { id: 'L3', displayName: 'Flagged email', wellknownListName: 'flaggedEmails' },
];

const parseTasks = (tasks: RawTask[]) =>
  parseGraphData({ lists: LISTS, tasksByListId: { L1: tasks } }).tasks;

describe('parseGraphData', () => {
  it('maps lists, flagging the default and flagged-email lists', () => {
    const model = parseGraphData({ lists: LISTS, tasksByListId: {} });
    expect(model.projects).toEqual([
      { extId: 'L1', title: 'Tasks', isDefault: true, isFlaggedEmails: false },
      { extId: 'L2', title: 'Groceries', isDefault: false, isFlaggedEmails: false },
      { extId: 'L3', title: 'Flagged email', isDefault: false, isFlaggedEmails: true },
    ]);
    expect(model.isMaybeMissingLists).toBeUndefined();
  });

  it('passes on that lists may be missing', () => {
    const model = parseGraphData({
      lists: LISTS,
      tasksByListId: {},
      isMaybeMissingLists: true,
    });
    expect(model.isMaybeMissingLists).toBe(true);
  });

  it('maps an open task with notes, categories, star, reminder and attachments', () => {
    const [t] = parseTasks([
      {
        id: 'T1',
        title: '  Buy milk ',
        status: 'notStarted',
        importance: 'high',
        body: { content: 'Whole milk\r\n', contentType: 'text' },
        dueDateTime: { dateTime: '2026-12-03T00:00:00.0000000', timeZone: 'UTC' },
        categories: ['Errand', ' '],
        isReminderOn: true,
        hasAttachments: true,
      },
    ]);
    expect(t).toEqual({
      extId: 'T1',
      projectExtId: 'L1',
      parentExtId: null,
      title: 'Buy milk',
      notes: 'Whole milk',
      isDone: false,
      categories: ['Errand'],
      isImportant: true,
      dueDay: '2026-12-03',
      isRecurring: false,
      repeat: null,
      hasReminder: true,
      remindAt: null,
      hasAttachments: true,
    });
  });

  it.each([
    ['Buy milk #groceries', 'Buy milk', ['Errand', 'groceries']],
    ['Call #mum about #trip', 'Call about', ['Errand', 'mum', 'trip']],
    ['#work #büro Send report', 'Send report', ['Errand', 'work', 'büro']],
    ['#groceries', '#groceries', ['Errand', 'groceries']],
    ['Review #123 in C# and a#b', 'Review #123 in C# and a#b', ['Errand']],
  ])('turns the hashtags of "%s" into tags', (title, expectedTitle, tags) => {
    const [t] = parseTasks([{ id: 'T1', title, categories: ['Errand'] }]);
    expect([t.title, t.categories]).toEqual([expectedTitle, tags]);
  });

  it('leaves hashtags in steps, which cannot hold tags', () => {
    const [, step] = parseTasks([
      {
        id: 'T1',
        title: 'Trip',
        checklistItems: [{ id: 'S1', displayName: 'Pack #bag' }],
      },
    ]);
    expect([step.title, step.categories]).toEqual(['Pack #bag', []]);
  });

  it('keeps the attachment names that could be read', () => {
    const [named, unread] = parseTasks([
      {
        id: 'T1',
        hasAttachments: true,
        attachments: [{ name: ' plan.pdf ' }, {}, { name: 'photo.jpg' }],
      },
      { id: 'T2', hasAttachments: true },
    ]);
    expect(named.attachmentNames).toEqual(['plan.pdf', 'photo.jpg']);
    expect(unread.attachmentNames).toBeUndefined();
  });

  it('skips completed tasks but keeps in-progress and waiting ones', () => {
    const tasks = parseTasks([
      { id: 'a', title: 'done', status: 'completed' },
      { id: 'b', title: 'started', status: 'inProgress' },
      { id: 'c', title: 'waiting', status: 'waitingOnOthers' },
    ]);
    expect(tasks.map((t) => t.title)).toEqual(['started', 'waiting']);
  });

  it('keeps completed tasks as done when asked, without reminders or repeats', () => {
    const raw = {
      lists: LISTS,
      tasksByListId: {
        L1: [
          { id: 'open', title: 'open', status: 'notStarted' },
          {
            id: 'done',
            title: 'done',
            status: 'completed',
            completedDateTime: {
              dateTime: '2025-03-04T09:15:00.0000000',
              timeZone: 'UTC',
            },
            dueDateTime: { dateTime: '2025-03-04T00:00:00.0000000', timeZone: 'UTC' },
            isReminderOn: true,
            reminderDateTime: {
              dateTime: '2099-01-01T08:00:00.0000000',
              timeZone: 'UTC',
            },
            recurrence: {
              pattern: { type: 'daily', interval: 1 },
              range: { type: 'noEnd', startDate: '2025-03-04' },
            },
            checklistItems: [{ id: 's1', displayName: 'step', isChecked: true }],
          },
          // no usable completion time: still done, just undated
          { id: 'undated', title: 'undated', status: 'completed' },
        ],
      },
    };
    const model = parseGraphData(raw, undefined, Date.UTC(2026, 0, 1), true);

    expect(model.isIncludeCompleted).toBe(true);
    expect(model.tasks.map((t) => [t.title, t.isDone, t.doneOn])).toEqual([
      ['open', false, undefined],
      ['done', true, Date.UTC(2025, 2, 4, 9, 15)],
      ['step', true, undefined],
      ['undated', true, undefined],
    ]);
    const done = model.tasks[1];
    expect(done).toEqual(
      expect.objectContaining({
        dueDay: '2025-03-04',
        isRecurring: false,
        repeat: null,
        hasReminder: false,
        remindAt: null,
        notes: '',
      }),
    );
    // without the option they stay out, as before
    expect(parseGraphData(raw).tasks.map((t) => t.title)).toEqual(['open']);
  });

  it('keeps open steps of a completed task open, and leaves zoned times undated', () => {
    const tasks = parseGraphData(
      {
        lists: LISTS,
        tasksByListId: {
          L1: [
            {
              id: 'T1',
              title: 'done',
              status: 'completed',
              // only UTC is read, as with reminders
              completedDateTime: {
                dateTime: '2025-03-04T09:15:00.0000000',
                timeZone: 'Pacific Standard Time',
              },
              checklistItems: [{ id: 's1', displayName: 'open step', isChecked: false }],
            },
          ],
        },
      },
      undefined,
      Date.UTC(2026, 0, 1),
      true,
    ).tasks;
    expect(tasks.map((t) => [t.title, t.isDone, t.doneOn])).toEqual([
      ['done', true, undefined],
      ['open step', false, undefined],
    ]);
  });

  it('reads a midnight completion as that local day, not UTC midnight', () => {
    const [task] = parseGraphData(
      {
        lists: LISTS,
        tasksByListId: {
          L1: [
            {
              id: 'T1',
              status: 'completed',
              completedDateTime: {
                dateTime: '2025-03-04T00:00:00.0000000',
                timeZone: 'UTC',
              },
            },
          ],
        },
      },
      undefined,
      Date.UTC(2026, 0, 1),
      true,
    ).tasks;
    expect(task.doneOn).toBe(new Date(2025, 2, 4).getTime());
  });

  it('reads when tasks and steps were created and when steps were checked', () => {
    const [task, checked, open] = parseTasks([
      {
        id: 'T1',
        title: 'Trip',
        createdDateTime: '2021-05-06T07:08:09.4565657Z',
        checklistItems: [
          {
            id: 's1',
            displayName: 'Book flight',
            isChecked: true,
            createdDateTime: '2021-05-07T10:00:00Z',
            checkedDateTime: '2021-05-08T11:30:00.5Z',
          },
          // a check time without the check is ignored
          { id: 's2', displayName: 'Pack', checkedDateTime: '2021-05-08T11:30:00Z' },
        ],
      },
    ]);
    expect(task.createdOn).toBe(Date.UTC(2021, 4, 6, 7, 8, 9, 456));
    expect(task.doneOn).toBeUndefined();
    expect([checked.createdOn, checked.doneOn]).toEqual([
      Date.UTC(2021, 4, 7, 10),
      Date.UTC(2021, 4, 8, 11, 30, 0, 500),
    ]);
    expect([open.createdOn, open.doneOn]).toEqual([undefined, undefined]);
  });

  it('parses Graph DateTimeOffset values, rejecting anything else', () => {
    expect(parseOffsetDateTime('2020-08-18T19:18:42.4565657Z')).toBe(
      Date.UTC(2020, 7, 18, 19, 18, 42, 456),
    );
    expect(parseOffsetDateTime('2020-08-18T21:18:42+02:00')).toBe(
      Date.UTC(2020, 7, 18, 19, 18, 42),
    );
    for (const bad of ['', '2020-08-18', '2020-13-01T00:00:00Z', 'x', 7, null]) {
      expect(parseOffsetDateTime(bad)).toBeNull();
    }
  });

  it('puts steps right after their task as sub-tasks, checked steps done', () => {
    const tasks = parseTasks([
      {
        id: 'T1',
        title: 'Trip',
        checklistItems: [
          { id: 's1', displayName: 'Book flight', isChecked: true },
          { id: 's2', displayName: 'Pack' },
        ],
      },
      { id: 'T2', title: 'Next' },
    ]);
    expect(tasks.map((t) => [t.title, t.parentExtId, t.isDone])).toEqual([
      ['Trip', null, false],
      ['Book flight', 'T1', true],
      ['Pack', 'T1', false],
      ['Next', null, false],
    ]);
    expect(tasks[1].extId).toBe('T1-step-s1');
  });

  it('turns a mappable recurrence into a repeat and keeps the rule for a fallback', () => {
    const [t] = parseTasks([
      {
        id: 'T1',
        title: 'Water plants',
        body: { content: 'Balcony', contentType: 'text' },
        dueDateTime: { dateTime: '2026-12-01T00:00:00.0000000', timeZone: 'UTC' },
        recurrence: { pattern: { type: 'daily', interval: 2 }, range: { type: 'noEnd' } },
      },
    ]);
    expect(t.notes).toBe('Balcony');
    expect(t.isRecurring).toBe(true);
    expect(t.repeat).toEqual({
      schedule: { quickSetting: 'CUSTOM', repeatCycle: 'DAILY', repeatEvery: 2 },
      notesWithRule: 'Balcony\n\nRepeats: every 2 days',
    });
  });

  it('keeps an unmappable recurrence as text in the notes', () => {
    const [t] = parseTasks([
      {
        id: 'T1',
        title: 'Pay rent',
        dueDateTime: { dateTime: '2026-12-01T00:00:00.0000000', timeZone: 'UTC' },
        recurrence: { pattern: { type: 'absoluteMonthly', interval: 1, dayOfMonth: 28 } },
      },
    ]);
    expect(t.repeat).toBeNull();
    expect(t.notes).toBe('Repeats: every month on day 28');
  });

  it('reduces an HTML body to text', () => {
    const [t] = parseTasks([
      {
        id: 'T1',
        title: 'x',
        body: {
          content: '<p>Line <b>one</b></p><p>Line two<br>three</p>',
          contentType: 'html',
        },
      },
    ]);
    expect(t.notes).toBe('Line one\nLine two\nthree');
  });

  it('clamps over-long titles and counts the truncation', () => {
    const [t] = parseTasks([{ id: 'T1', title: 'a'.repeat(1001) }]);
    expect(t.title).toBe(`${'a'.repeat(1000)}…`);
    expect(t.truncatedFieldCount).toBe(1);
  });

  it('falls back to placeholder titles', () => {
    const model = parseGraphData({
      lists: [{ id: 'L1', displayName: '' }],
      tasksByListId: { L1: [{ id: 'T1', title: '' }] },
    });
    expect(model.projects[0].title).toBe('Untitled list');
    expect(model.tasks[0].title).toBe('Untitled task');
  });
});

describe('parseDueDay', () => {
  it('takes the day of a midnight value as-is', () => {
    expect(
      parseDueDay({ dateTime: '2026-12-03T00:00:00.0000000', timeZone: 'UTC' }),
    ).toBe('2026-12-03');
    expect(
      parseDueDay({
        dateTime: '2026-12-03T00:00:00.0000000',
        timeZone: 'W. Europe Standard Time',
      }),
    ).toBe('2026-12-03');
  });

  it('converts a non-midnight UTC value to the local day', () => {
    // jest runs in the system zone; compute the expectation from a literal instant
    const expected = new Date(Date.UTC(2026, 11, 2, 23, 0)).toLocaleDateString('sv-SE');
    expect(
      parseDueDay({ dateTime: '2026-12-02T23:00:00.0000000', timeZone: 'UTC' }),
    ).toBe(expected);
  });

  it('rejects missing and impossible dates', () => {
    expect(parseDueDay(null)).toBeNull();
    expect(parseDueDay({ dateTime: '2026-13-40T00:00:00', timeZone: 'UTC' })).toBeNull();
  });
});

describe('parseReminder', () => {
  const NOW = Date.UTC(2026, 11, 8, 12, 0);
  const AT = '2026-12-10T08:30:00.0000000';
  const AT_TS = Date.UTC(2026, 11, 10, 8, 30);
  // jest runs in the system zone; compute the local day from the instant
  const AT_LOCAL_DAY = new Date(AT_TS).toLocaleDateString('sv-SE');
  const withReminder = (overrides: Partial<RawTask> = {}): RawTask => ({
    id: 'T1',
    isReminderOn: true,
    reminderDateTime: { dateTime: AT, timeZone: 'UTC' },
    ...overrides,
  });

  it('reads a future UTC reminder as a timestamp', () => {
    expect(parseReminder(withReminder(), null, NOW)).toBe(AT_TS);
  });

  it('keeps a reminder on the due day', () => {
    expect(parseReminder(withReminder(), AT_LOCAL_DAY, NOW)).toBe(AT_TS);
  });

  it('leaves out a reminder on another day than the due date', () => {
    expect(parseReminder(withReminder(), '2026-12-20', NOW)).toBeNull();
  });

  it('leaves out past reminders', () => {
    expect(parseReminder(withReminder(), null, AT_TS)).toBeNull();
    expect(parseReminder(withReminder(), null, AT_TS + 1)).toBeNull();
  });

  it('leaves out reminders on repeating tasks', () => {
    const recurrence = { pattern: { type: 'daily', interval: 1 } };
    expect(parseReminder(withReminder({ recurrence }), null, NOW)).toBeNull();
  });

  it('leaves out switched-off, zoned and malformed reminders', () => {
    expect(parseReminder(withReminder({ isReminderOn: false }), null, NOW)).toBeNull();
    for (const reminderDateTime of [
      { dateTime: AT, timeZone: 'W. Europe Standard Time' },
      { dateTime: '2026-99-10T08:30:00', timeZone: 'UTC' },
      { dateTime: '2026-12-10T25:30:00', timeZone: 'UTC' },
      { dateTime: 'soon', timeZone: 'UTC' },
      null,
    ]) {
      expect(parseReminder(withReminder({ reminderDateTime }), null, NOW)).toBeNull();
    }
  });

  it('is applied by parseGraphData relative to the given time', () => {
    const raw = { lists: LISTS, tasksByListId: { L1: [withReminder()] } };
    expect(parseGraphData(raw, undefined, NOW).tasks[0]).toEqual(
      expect.objectContaining({ hasReminder: true, remindAt: AT_TS }),
    );
    expect(parseGraphData(raw, undefined, AT_TS).tasks[0]).toEqual(
      expect.objectContaining({ hasReminder: true, remindAt: null }),
    );
  });
});
