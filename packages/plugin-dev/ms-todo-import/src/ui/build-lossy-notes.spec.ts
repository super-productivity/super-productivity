import { MsTodoImportModel, MsTodoTask } from '../parse/normalized-model';
import { buildLossyNotes } from './build-lossy-notes';

const task = (overrides: Partial<MsTodoTask>): MsTodoTask => ({
  extId: 't1',
  projectExtId: 'p1',
  parentExtId: null,
  title: 'task',
  notes: '',
  isDone: false,
  categories: [],
  isImportant: false,
  dueDay: null,
  isRecurring: false,
  repeat: null,
  hasReminder: false,
  remindAt: null,
  hasAttachments: false,
  ...overrides,
});

const model: MsTodoImportModel = {
  projects: [
    {
      extId: 'p1',
      title: 'A',
      isDefault: false,
      isFlaggedEmails: false,
      truncatedFieldCount: 1,
    },
    { extId: 'p2', title: 'B', isDefault: false, isFlaggedEmails: false },
  ],
  tasks: [
    task({
      extId: 'a',
      title: 'Taxes',
      hasReminder: true,
      hasAttachments: true,
      attachmentNames: ['plan.pdf', 'photo.jpg'],
    }),
    task({ extId: 'b', title: 'Water plants', isRecurring: true }),
    task({
      extId: 'b1',
      parentExtId: 'b',
      title: 'Fill can',
      truncatedFieldCount: 1,
    }),
    task({
      extId: 'c',
      isRecurring: true,
      repeat: { schedule: { quickSetting: 'DAILY' }, notesWithRule: '' },
    }),
    task({ extId: 'd', projectExtId: 'p2', title: 'Call', hasReminder: true }),
    task({ extId: 'f', projectExtId: 'p2', title: 'Scan', hasAttachments: true }),
    task({ extId: 'e', projectExtId: 'p2', hasReminder: true, remindAt: 1 }),
  ],
};

describe('buildLossyNotes', () => {
  it('counts losses of selected lists only, leaving out repeats and reminders that carry over', () => {
    const line = (list: string, taskTitle: string) => ({
      key: 'LOSS.DETAIL_TASK',
      params: { list, task: taskTitle },
    });
    expect(buildLossyNotes(model, new Set(['p1']))).toEqual([
      {
        key: 'LOSS.RECURRING',
        params: { count: 1 },
        details: [line('A', 'Water plants')],
      },
      { key: 'LOSS.REMINDERS', params: { count: 1 }, details: [line('A', 'Taxes')] },
      {
        key: 'LOSS.ATTACHMENTS',
        params: { count: 1 },
        details: [
          {
            key: 'LOSS.DETAIL_ATTACHMENTS',
            params: { list: 'A', task: 'Taxes', files: 'plan.pdf, photo.jpg' },
          },
        ],
      },
      {
        key: 'LOSS.TRUNCATED_FIELDS',
        params: { count: 2 },
        details: [
          { key: 'LOSS.DETAIL_LIST', params: { list: 'A' } },
          {
            key: 'LOSS.DETAIL_STEP',
            params: { list: 'A', task: 'Water plants', step: 'Fill can' },
          },
        ],
      },
      { key: 'LOSS.ALWAYS' },
    ]);
    expect(buildLossyNotes(model, new Set(['p2']))).toEqual([
      { key: 'LOSS.REMINDERS', params: { count: 1 }, details: [line('B', 'Call')] },
      // names that could not be read: the task is still named
      { key: 'LOSS.ATTACHMENTS', params: { count: 1 }, details: [line('B', 'Scan')] },
      { key: 'LOSS.ALWAYS' },
    ]);
  });

  it('no longer names completed tasks as left out when they are imported', () => {
    const notes = buildLossyNotes({ ...model, isIncludeCompleted: true }, new Set());
    expect(notes).toEqual([{ key: 'LOSS.ALWAYS_WITH_COMPLETED' }]);
  });
});
