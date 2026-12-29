import { getCompleteStateForWorkContext } from './get-complete-state-for-work-context.util';
import { DEFAULT_TAG } from '../../tag/tag.const';
import { WorkContext, WorkContextType } from '../../work-context/work-context.model';
import { WORK_CONTEXT_DEFAULT_THEME } from '../../work-context/work-context.const';
import { DEFAULT_TASK, Task, TaskCopy } from '../../tasks/task.model';
import { EntityState } from '@ngrx/entity';
import { fakeEntityStateFromArray } from '../../../util/fake-entity-state-from-array';
import { mapArchiveToWorklog } from './map-archive-to-worklog';

const TAG_ID = 'TAG_ID';

const TAG_CTX = {
  ...DEFAULT_TAG,
  id: TAG_ID,
  title: 'TAG',
  icon: 'string',
  routerLink: 'string',
  taskIds: ['A'],
  noteIds: [],
  type: WorkContextType.TAG,
  theme: WORK_CONTEXT_DEFAULT_THEME,
} as WorkContext;

const fakeTaskStateFromArray = (tasks: TaskCopy[]): EntityState<Task> => {
  return fakeEntityStateFromArray(tasks) as EntityState<Task>;
};

describe('getCompleteStateForWorkContext', () => {
  it('keeps untracked children on their original day when a tag hides all parent time', () => {
    const trackedDay = '2026-01-05';
    const task = {
      ...DEFAULT_TASK,
      projectId: 'P1',
      created: new Date(2026, 0, 1).getTime(),
    };
    const tracked = {
      ...task,
      timeSpent: 60000,
      timeSpentOnDay: { [trackedDay]: 60000 },
    };
    const tasks = fakeTaskStateFromArray([
      { ...tracked, id: 'parent', tagIds: [TAG_ID], subTaskIds: ['other', 'untracked'] },
      { ...tracked, id: 'other', parentId: 'parent', tagIds: ['other-tag'] },
      { ...task, id: 'untracked', parentId: 'parent' },
    ]);
    const { completeStateForWorkContext } = getCompleteStateForWorkContext(
      TAG_CTX,
      tasks,
      fakeTaskStateFromArray([]),
    );
    const { worklog } = mapArchiveToWorklog(
      completeStateForWorkContext,
      [],
      { workStart: {}, workEnd: {} },
      1,
      'en-US',
      '2026-01-06',
    );

    // Only the genuinely untracked child needs a placeholder, on its original day.
    const january = worklog[2026].ent[1];
    expect(Object.keys(january.ent)).toEqual(['5']);
    expect(january.ent[5]?.logEntries.map((entry) => entry.task.id)).toEqual([
      'untracked',
    ]);
  });

  it('excludes a differently tagged subtask from parent totals in tag history', () => {
    const sharedDay = '2026-02-01';
    const otherDay = '2026-02-02';
    const task = { ...DEFAULT_TASK, projectId: 'P1' };
    const parent = {
      ...task,
      id: 'parent',
      tagIds: [TAG_ID],
      subTaskIds: ['inherited', 'other'],
      timeSpentOnDay: { [sharedDay]: 3000, [otherDay]: 1000 },
      timeSpent: 4000,
      timeEstimate: 6000,
    };
    const tasks = fakeTaskStateFromArray([
      parent,
      {
        ...task,
        id: 'inherited',
        parentId: parent.id,
        timeSpentOnDay: { [sharedDay]: 1000 },
        timeSpent: 1000,
        timeEstimate: 3000,
      },
      {
        ...task,
        id: 'other',
        parentId: parent.id,
        tagIds: ['other-tag'],
        timeSpentOnDay: { [sharedDay]: 2000, [otherDay]: 1000 },
        timeSpent: 3000,
        timeEstimate: 7000,
      },
    ]);

    const { completeStateForWorkContext } = getCompleteStateForWorkContext(
      TAG_CTX,
      tasks,
      fakeTaskStateFromArray([]),
    );
    const visible = completeStateForWorkContext.entities[parent.id]!;
    expect(visible.subTaskIds).toEqual(['inherited']);
    expect(visible.timeSpentOnDay).toEqual({ [sharedDay]: 1000 });
    expect(visible.timeSpent).toBe(1000);
    expect(visible.timeEstimate).toBe(2000);
    expect(visible.unfilteredTask).toBe(parent);
    expect(parent.timeSpent).toBe(4000);
  });

  it('should include sub tasks for tags', () => {
    const ts = fakeTaskStateFromArray([
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'PT',
        id: 'PT',
        tagIds: [TAG_ID],
        subTaskIds: ['SUB_B', 'SUB_C'],
      },
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'SUB_B',
        id: 'SUB_B',
        parentId: 'PT',
      },
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'SUB_C',
        id: 'SUB_C',
        parentId: 'PT',
      },
    ]);
    const archiveS = fakeTaskStateFromArray([]);

    const r = getCompleteStateForWorkContext(TAG_CTX, ts, archiveS);
    expect(r.completeStateForWorkContext.ids).toEqual(['PT', 'SUB_B', 'SUB_C']);
  });

  it('should include a sub-task tagged independently of its parent (#7756)', () => {
    // Sub-task is tagged TAG_ID, parent is not. Pre-#7756 the sub-task would
    // be filtered out because membership was inherited from the parent only.
    const ts = fakeTaskStateFromArray([
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'PT',
        id: 'PT',
        tagIds: ['OTHER_TAG'],
        subTaskIds: ['SUB_TAGGED'],
      },
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'SUB_TAGGED',
        id: 'SUB_TAGGED',
        parentId: 'PT',
        tagIds: [TAG_ID],
      },
    ]);
    const archiveS = fakeTaskStateFromArray([]);

    const r = getCompleteStateForWorkContext(TAG_CTX, ts, archiveS);
    expect(r.completeStateForWorkContext.ids).toContain('SUB_TAGGED');
  });

  it('should include sub tasks for tags for the archive', () => {
    const ts = fakeTaskStateFromArray([
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'PT_TODAY',
        id: 'PT_TODAY',
        tagIds: [TAG_ID],
      },
    ]);
    const archiveS = fakeTaskStateFromArray([
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'PT',
        id: 'PT',
        tagIds: [TAG_ID],
        subTaskIds: ['SUB_B', 'SUB_C'],
      },
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'SUB_B',
        id: 'SUB_B',
        parentId: 'PT',
      },
      {
        ...DEFAULT_TASK,
        projectId: 'P1',
        title: 'SUB_C',
        id: 'SUB_C',
        parentId: 'PT',
      },
    ]);
    const r = getCompleteStateForWorkContext(TAG_CTX, ts, archiveS);
    expect(r.completeStateForWorkContext.ids).toEqual([
      'PT_TODAY',
      'PT',
      'SUB_B',
      'SUB_C',
    ]);
  });
});
