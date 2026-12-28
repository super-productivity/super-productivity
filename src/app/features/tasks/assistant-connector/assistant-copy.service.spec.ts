import { AssistantCopy, AssistantLists } from '@sp/sync-core';
import { DEFAULT_TASK, Task } from '../task.model';
import { partOf, toAssistantTask } from './assistant-copy.service';

describe('assistant copy', () => {
  const copy = (
    tasks: { id: string; title: string }[],
  ): AssistantCopy & AssistantLists => ({
    v: 1,
    at: 1,
    timeZone: 'UTC',
    startOfNextDayDiffMs: 0,
    noTime: '',
    noDay: '',
    upcoming: [],
    tasks,
    projects: [{ id: 'P', title: 'Home' }],
    tags: [],
    notes: [],
    repeating: [],
  });

  it('has only the fields that are listed, and marks a change of the others', () => {
    const task = {
      ...DEFAULT_TASK,
      id: 'a',
      title: 'x',
      projectId: 'P',
      priority: 3,
      issueId: 'SECRET-1',
      aNewField: 'private',
    } as unknown as Task;
    const plain = toAssistantTask(task);
    expect(plain).toEqual({
      id: 'a',
      title: 'x',
      projectId: 'P',
      priority: 'high',
      ...(plain['created'] ? { created: plain['created'] } : {}),
    });
    const other = toAssistantTask(
      { ...task, attachments: [{ id: 'f' }] as never },
      'why',
    );
    expect(other['others']).toBeDefined();
    expect(JSON.stringify(other)).not.toContain('attachments');
    expect(other['fixed']).toBe('why');
  });

  it('sends everything first, then only what differs', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id, title: id }));
    const first = partOf(copy([a, b]), null);
    expect(first.part.tasks?.length).toBe(2);
    expect(first.part.upcoming).toEqual([]);

    const same = partOf(copy([{ ...a }, b]), first.sent);
    expect(same.part.tasks).toBeUndefined();
    expect(same.part.projects).toBeUndefined();
    expect(same.part.gone).toBeUndefined();

    const next = partOf(copy([{ ...a, title: 'new' }, c]), same.sent);
    expect(next.part.tasks?.map((t) => t['title'])).toEqual(['new', 'c']);
    expect(next.part.gone).toEqual({ tasks: ['b'] });
    expect(next.part.timeZone).toBe('UTC');
  });
});
