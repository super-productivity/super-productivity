import { pickNextFocusTask } from './focus-mode-auto-select';
import { getDbDateStr } from '../../util/get-db-date-str';
import { Task } from '../tasks/task.model';

const DAY = 24 * 60 * 60 * 1000;

const mkTask = (id: string, task: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    isDone: false,
    subTaskIds: [],
    ...task,
  }) as unknown as Task;

const TODAY = 10 * DAY;
const todayDue = (id: string, ms: number, task: Partial<Task> = {}): Task =>
  mkTask(id, { ...task, dueWithTime: TODAY + ms });

describe('pickNextFocusTask', () => {
  it('returns nothing when off or when there is no candidate', () => {
    const task = todayDue('t', 60_000);
    expect(pickNextFocusTask('off', [task])).toBe(null);
    expect(pickNextFocusTask('byDueTime', [])).toBe(null);
    expect(pickNextFocusTask('byDueTime', [mkTask('done', { isDone: true })])).toBe(null);
  });

  describe('byDueTime', () => {
    it('picks the earliest due', () => {
      const earlier = todayDue('earlier', 60_000);
      const later = todayDue('later', 2 * 60_000);
      expect(pickNextFocusTask('byDueTime', [later, earlier])).toBe(earlier);
    });

    it('picks overdue before today', () => {
      const overdue = todayDue('overdue', -DAY, { dueWithTime: TODAY - DAY });
      const today = todayDue('today', 60_000);
      expect(pickNextFocusTask('byDueTime', [today, overdue])).toBe(overdue);
    });

    it('falls back to deadline for tasks without a due', () => {
      const deadlineOnly = mkTask('deadlineOnly', {
        deadlineWithTime: TODAY + 60_000,
      });
      const dueLater = todayDue('dueLater', 2 * 60_000);
      expect(pickNextFocusTask('byDueTime', [dueLater, deadlineOnly])).toBe(deadlineOnly);
    });

    it('sorts a date-only due at its day start, before timed dues of that day', () => {
      // Day string derived from TODAY so the local-midnight key (mirroring
      // _overdueSortKey) sits before the timed due in every timezone.
      const dateOnly = mkTask('dateOnly', { dueDay: getDbDateStr(new Date(TODAY)) });
      const timed = todayDue('timed', 60_000);
      expect(pickNextFocusTask('byDueTime', [timed, dateOnly])).toBe(dateOnly);
    });
  });

  describe('byPriority', () => {
    it('picks the highest priority regardless of due', () => {
      const prio2 = todayDue('prio2', 60_000, { priority: 2 });
      const prio3 = todayDue('prio3', 2 * DAY, { priority: 3 });
      expect(pickNextFocusTask('byPriority', [prio2, prio3])).toBe(prio3);
    });

    it('sorts tasks without priority after any prioritized task', () => {
      const none = todayDue('none', 60_000);
      const low = todayDue('low', DAY, { priority: 1 });
      expect(pickNextFocusTask('byPriority', [none, low])).toBe(low);
    });

    it('breaks ties within a priority by earliest due', () => {
      const earlier = todayDue('earlier', 60_000, { priority: 2 });
      const later = todayDue('later', 2 * DAY, { priority: 2 });
      expect(pickNextFocusTask('byPriority', [later, earlier])).toBe(earlier);
    });

    it('reads the legacy high/medium/low encoding', () => {
      const legacy = todayDue('legacy', 60_000, { priority: 'high' });
      const plain = todayDue('plain', 2 * DAY, { priority: 3 });
      expect(pickNextFocusTask('byPriority', [plain, legacy])).toBe(legacy);
    });
  });
});
