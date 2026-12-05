import { Task } from '../task.model';
import {
  canApplyConvertToSubTask,
  canConvertTaskToSubTask,
  canDropIntoEmptySubTaskList,
  canDropTaskIntoSubTaskList,
} from './can-convert-task-to-sub-task';

// An eligible top-level task: every guard field empty.
const eligible = (): Parameters<typeof canConvertTaskToSubTask>[0] => ({
  parentId: undefined,
  subTaskIds: [],
  repeatCfgId: undefined,
  issueId: undefined,
  issueProviderId: undefined,
  issueType: undefined,
  dueWithTime: undefined,
  reminderId: undefined,
  remindAt: undefined,
});

describe('canConvertTaskToSubTask', () => {
  it('accepts a plain top-level task with no blocking fields', () => {
    expect(canConvertTaskToSubTask(eligible())).toBe(true);
  });

  it('rejects a task that is already a subtask', () => {
    expect(canConvertTaskToSubTask({ ...eligible(), parentId: 'p1' })).toBe(false);
  });

  it('rejects a task that already has subtasks', () => {
    expect(canConvertTaskToSubTask({ ...eligible(), subTaskIds: ['s1'] })).toBe(false);
  });

  it('rejects a repeating task', () => {
    expect(canConvertTaskToSubTask({ ...eligible(), repeatCfgId: 'r1' })).toBe(false);
  });

  it('rejects an issue-provider task', () => {
    expect(canConvertTaskToSubTask({ ...eligible(), issueId: 'i1' })).toBe(false);
    expect(canConvertTaskToSubTask({ ...eligible(), issueProviderId: 'ip1' })).toBe(
      false,
    );
    expect(
      canConvertTaskToSubTask({
        ...eligible(),
        issueType: 'JIRA' as Task['issueType'],
      }),
    ).toBe(false);
  });

  it('rejects a scheduled / reminder task', () => {
    expect(canConvertTaskToSubTask({ ...eligible(), dueWithTime: 1234 })).toBe(false);
    expect(canConvertTaskToSubTask({ ...eligible(), reminderId: 'rem1' })).toBe(false);
    expect(canConvertTaskToSubTask({ ...eligible(), remindAt: 1234 })).toBe(false);
  });
});

describe('canDropTaskIntoSubTaskList', () => {
  // #11027: the drop unschedules first, so time and reminder don't block it.
  it('accepts a timed task with a reminder', () => {
    expect(
      canDropTaskIntoSubTaskList({ ...eligible(), dueWithTime: 1234, remindAt: 1234 }),
    ).toBe(true);
  });

  it('still rejects the other blocking fields', () => {
    expect(canDropTaskIntoSubTaskList({ ...eligible(), repeatCfgId: 'r1' })).toBe(false);
    expect(canDropTaskIntoSubTaskList({ ...eligible(), issueId: 'i1' })).toBe(false);
    expect(canDropTaskIntoSubTaskList({ ...eligible(), subTaskIds: ['s1'] })).toBe(false);
    // legacy reminder: unscheduleTask doesn't clear reminderId
    expect(canDropTaskIntoSubTaskList({ ...eligible(), reminderId: 'rem1' })).toBe(false);
  });
});

describe('canDropIntoEmptySubTaskList', () => {
  const draggedTask = { ...eligible(), id: 't1' };
  const target = { id: 'p1', parentId: undefined };

  it('accepts an eligible dragged task on a top-level target', () => {
    expect(canDropIntoEmptySubTaskList(target, draggedTask)).toBe(true);
  });

  it('accepts a timed task because the drop unschedules it first', () => {
    expect(
      canDropIntoEmptySubTaskList(target, {
        ...draggedTask,
        dueWithTime: 1234,
        remindAt: 1234,
      }),
    ).toBe(true);
  });

  it('rejects self-nesting and targets that are subtasks', () => {
    expect(canDropIntoEmptySubTaskList(draggedTask, draggedTask)).toBe(false);
    expect(
      canDropIntoEmptySubTaskList({ ...target, parentId: 'root' }, draggedTask),
    ).toBe(false);
  });

  it('rejects a missing drag task or an ineligible dragged task', () => {
    expect(canDropIntoEmptySubTaskList(target, undefined)).toBe(false);
    expect(
      canDropIntoEmptySubTaskList(target, { ...draggedTask, subTaskIds: ['child'] }),
    ).toBe(false);
  });
});

describe('canApplyConvertToSubTask', () => {
  const task = { ...eligible(), id: 't1' };
  const parent: Pick<Task, 'id' | 'parentId'> = { id: 'p1', parentId: undefined };

  it('accepts an eligible task onto a valid top-level parent', () => {
    expect(canApplyConvertToSubTask(task, parent)).toBe(true);
  });

  it('rejects when the task is missing', () => {
    expect(canApplyConvertToSubTask(undefined, parent)).toBe(false);
  });

  it('rejects when the target parent is missing', () => {
    expect(canApplyConvertToSubTask(task, undefined)).toBe(false);
  });

  it('rejects self-nesting', () => {
    expect(
      canApplyConvertToSubTask(
        { ...task, id: 'same' },
        { id: 'same', parentId: undefined },
      ),
    ).toBe(false);
  });

  it('rejects nesting under a task that is itself a subtask', () => {
    expect(canApplyConvertToSubTask(task, { id: 'p1', parentId: 'grandparent' })).toBe(
      false,
    );
  });

  it('rejects an ineligible task (already a subtask)', () => {
    expect(canApplyConvertToSubTask({ ...task, parentId: 'x' }, parent)).toBe(false);
  });
});
