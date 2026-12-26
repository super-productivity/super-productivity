import { Task } from '../task.model';
import { getParentIdsKeepingSubTasks } from './get-parent-ids-keeping-sub-tasks';

type Family = Pick<Task, 'id' | 'parentId' | 'subTaskIds'>;

const entitiesOf = (...tasks: Family[]): Record<string, Task> =>
  Object.fromEntries(tasks.map((task) => [task.id, task as Task]));

describe('getParentIdsKeepingSubTasks', () => {
  const entities = entitiesOf(
    { id: 'P', parentId: undefined, subTaskIds: ['S1', 'S2'] },
    { id: 'S1', parentId: 'P', subTaskIds: [] },
    { id: 'S2', parentId: 'P', subTaskIds: [] },
    { id: 'Q', parentId: undefined, subTaskIds: ['S3'] },
    { id: 'S3', parentId: 'Q', subTaskIds: [] },
    { id: 'T', parentId: undefined, subTaskIds: [] },
  );

  it('lists a parent that keeps a subtask outside the delete', () => {
    expect(getParentIdsKeepingSubTasks(['S1'], entities)).toEqual(['P']);
  });

  it('leaves out a parent that loses every subtask', () => {
    expect(getParentIdsKeepingSubTasks(['S1', 'S2'], entities)).toEqual([]);
    expect(getParentIdsKeepingSubTasks(['S3'], entities)).toEqual([]);
  });

  it('leaves out a parent deleted in the same delete', () => {
    expect(getParentIdsKeepingSubTasks(['P', 'S1'], entities)).toEqual([]);
  });

  it('lists each kept parent once and ignores top-level tasks', () => {
    expect(getParentIdsKeepingSubTasks(['S1', 'S3', 'T', 'S1'], entities)).toEqual(['P']);
  });
});
