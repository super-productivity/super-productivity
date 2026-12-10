import { DEFAULT_TASK, TaskCopy } from '../../tasks/task.model';
import { getTasksToSchedule } from './get-tasks-to-schedule.util';

const task = (id: string, changes: Partial<TaskCopy> = {}): TaskCopy => ({
  ...DEFAULT_TASK,
  id,
  title: id,
  projectId: 'P',
  ...changes,
});

describe('getTasksToSchedule', () => {
  it('offers open top-level tasks without a time', () => {
    const tasks = [
      task('open'),
      task('done', { isDone: true }),
      task('sub', { parentId: 'open' }),
      task('timed', { dueWithTime: 1 }),
    ];
    expect(getTasksToSchedule(tasks, '').map((t) => t.id)).toEqual(['open']);
  });

  it('puts tasks planned for a day first, earliest day first', () => {
    const tasks = [
      task('unplanned'),
      task('later', { dueDay: '2026-12-12' }),
      task('earlier', { dueDay: '2026-12-01' }),
    ];
    expect(getTasksToSchedule(tasks, '').map((t) => t.id)).toEqual([
      'earlier',
      'later',
      'unplanned',
    ]);
  });

  it('narrows the tasks to titles containing the filter text', () => {
    const tasks = [task('a', { title: 'Write Report' }), task('b', { title: 'Call' })];
    expect(getTasksToSchedule(tasks, ' report ').map((t) => t.id)).toEqual(['a']);
  });
});
