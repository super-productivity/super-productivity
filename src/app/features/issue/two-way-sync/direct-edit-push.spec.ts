import { Task } from '../../tasks/task.model';
import {
  getDirectEditChanges,
  getDirectEdits,
  isDecidingMapping,
} from './direct-edit-push';
import { FieldMapping } from './issue-sync.model';

const CTX = { issueId: 'issue-1' };
const TIME = 1781524800000;

const mapping = (
  taskField: keyof Task,
  issueField: string,
  extra: Partial<FieldMapping> = {},
): FieldMapping => ({
  taskField,
  issueField,
  defaultDirection: 'pullOnly',
  isDirectEditPush: true,
  toIssueValue: (v) => v ?? undefined,
  toTaskValue: (v) => v ?? null,
  ...extra,
});

const MAPPINGS: FieldMapping[] = [
  mapping('title', 'summary', { isDirectEditPush: undefined }),
  mapping('dueWithTime', 'dtstart'),
  mapping('dueDay', 'dtstart'),
  mapping('deadlineWithTime', 'due'),
  mapping('deadlineDay', 'due'),
];

const task = (fields: Partial<Task>): Task => ({ id: 't', ...fields }) as Task;

describe('direct-edit-push', () => {
  describe('getDirectEdits', () => {
    it('takes the day of a day-only plan, whichever field the action named', () => {
      const planned = task({ dueDay: '2026-09-25', dueWithTime: undefined });
      expect(getDirectEdits(planned, { dueDay: '2026-09-25' }, MAPPINGS, CTX)).toEqual({
        dtstart: '2026-09-25',
      });
      expect(getDirectEdits(planned, { dueWithTime: undefined }, MAPPINGS, CTX)).toEqual({
        dtstart: '2026-09-25',
      });
    });

    it('takes the time when the task has both a time and a day', () => {
      const planned = task({ dueDay: '2026-09-25', dueWithTime: TIME });
      expect(getDirectEdits(planned, { dueDay: '2026-09-25' }, MAPPINGS, CTX)).toEqual({
        dtstart: TIME,
      });
    });

    it('reports a cleared date as a present undefined value', () => {
      const edits = getDirectEdits(task({}), { deadlineDay: undefined }, MAPPINGS, CTX);
      expect(Object.entries(edits)).toEqual([['due', undefined]]);
    });

    it('ignores other fields', () => {
      expect(getDirectEdits(task({ title: 'x' }), { title: 'x' }, MAPPINGS, CTX)).toEqual(
        {},
      );
    });

    it('leaves out the plan of a repeating task, but not its deadline', () => {
      const repeating = task({
        repeatCfgId: 'r',
        dueDay: '2026-09-25',
        deadlineDay: '2026-09-26',
      });
      expect(
        getDirectEdits(
          repeating,
          { dueDay: '2026-09-25', deadlineDay: '2026-09-26' },
          MAPPINGS,
          CTX,
        ),
      ).toEqual({ due: '2026-09-26' });
    });
  });

  describe('getDirectEditChanges', () => {
    it('names the task field that holds the edited value', () => {
      expect(
        getDirectEditChanges(
          task({ dueDay: '2026-09-25' }),
          { dtstart: '2026-09-25' },
          MAPPINGS,
          CTX,
        ),
      ).toEqual({ dueDay: '2026-09-25' });
    });

    it('keeps a clear while the date is still empty', () => {
      const changes = getDirectEditChanges(task({}), { due: undefined }, MAPPINGS, CTX);
      expect(Object.keys(changes)).toEqual(['deadlineWithTime']);
    });

    it('drops an edit the task has moved on from', () => {
      expect(
        getDirectEditChanges(
          task({ dueDay: '2026-09-28', deadlineDay: '2026-09-29' }),
          { dtstart: '2026-09-25', due: undefined },
          MAPPINGS,
          CTX,
        ),
      ).toEqual({});
    });
  });

  it('lets one mapping of a date pair decide', () => {
    const deciding = (t: Task): string[] =>
      MAPPINGS.filter((m) => isDecidingMapping(t, m, MAPPINGS)).map((m) => m.taskField);
    expect(deciding(task({ dueDay: '2026-09-25', deadlineWithTime: TIME }))).toEqual([
      'title',
      'dueDay',
      'deadlineWithTime',
    ]);
  });
});
