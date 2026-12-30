/* eslint-disable @typescript-eslint/naming-convention */
import { BatchOperation } from '@super-productivity/plugin-api';
import { TASK_FEATURE_NAME } from '../../../features/tasks/store/task.reducer';
import { PROJECT_FEATURE_NAME } from '../../../features/project/store/project.reducer';
import { Task } from '../../../features/tasks/task.model';
import { Project } from '../../../features/project/project.model';
import { RootState } from '../../root-state';
import { TaskSharedActions } from '../task-shared.actions';
import { splitBatchOperations } from './split-batch-operations';
import { taskBatchUpdateMetaReducer } from './task-batch-update.reducer';
import { createStateWithExistingTasks } from './test-utils';

const createOp = (tempId: string, parentId?: string): BatchOperation => ({
  type: 'create',
  tempId,
  data: { title: tempId, parentId },
});
const moveOp = (taskId: string, parentId: string | null): BatchOperation => ({
  type: 'update',
  taskId,
  updates: { parentId },
});
const deleteOp = (taskId: string): BatchOperation => ({ type: 'delete', taskId });

describe('splitBatchOperations', () => {
  const reducer = taskBatchUpdateMetaReducer((state) => state as RootState);

  const applySplit = (
    state: RootState,
    operations: BatchOperation[],
  ): { tasks: Record<string, Task | undefined>; project: Project } => {
    const result = splitBatchOperations(operations).reduce(
      (acc, chunk) =>
        reducer(
          acc,
          TaskSharedActions.batchUpdateForProject({
            projectId: 'project1',
            operations: chunk,
            createdTaskIds: { 'temp-1': 'new-1', 'temp-2': 'new-2', 'temp-3': 'new-3' },
            createdTaskTimestamp: 1_752_124_200_000,
          }),
        ),
      state,
    );
    return {
      tasks: result[TASK_FEATURE_NAME].entities,
      project: result[PROJECT_FEATURE_NAME].entities['project1'] as Project,
    };
  };

  const stateWithSubTasks = (subTaskIds: string[], otherRootIds: string[]): RootState => {
    const state = createStateWithExistingTasks(['parent', ...otherRootIds]);
    const taskState = state[TASK_FEATURE_NAME];
    const parent = { ...taskState.entities['parent']!, subTaskIds };
    const subTasks = subTaskIds.map((id) => ({
      ...parent,
      id,
      parentId: 'parent',
      subTaskIds: [],
    }));
    return {
      ...state,
      [TASK_FEATURE_NAME]: {
        ...taskState,
        ids: [...(taskState.ids as string[]), ...subTaskIds],
        entities: {
          ...taskState.entities,
          parent,
          ...Object.fromEntries(subTasks.map((task) => [task.id, task])),
        },
      },
    };
  };

  describe('a subtask that leaves a parent the same batch deletes', () => {
    it('should survive as a root task', () => {
      const { tasks, project } = applySplit(stateWithSubTasks(['sub'], ['other']), [
        moveOp('sub', null),
        deleteOp('parent'),
      ]);

      expect(tasks['parent']).toBeUndefined();
      expect(tasks['sub']).toBeDefined();
      expect(tasks['sub']!.parentId).toBeUndefined();
      expect(project.taskIds).toEqual(['other', 'sub']);
    });

    it('should survive below another parent', () => {
      const { tasks } = applySplit(stateWithSubTasks(['sub'], ['other']), [
        moveOp('sub', 'other'),
        deleteOp('parent'),
      ]);

      expect(tasks['parent']).toBeUndefined();
      expect(tasks['sub']!.parentId).toBe('other');
      expect(tasks['other']!.subTaskIds).toEqual(['sub']);
    });

    it('should survive when the delete is listed first', () => {
      const { tasks } = applySplit(stateWithSubTasks(['sub'], ['other']), [
        deleteOp('parent'),
        moveOp('sub', 'other'),
      ]);

      expect(tasks['sub']!.parentId).toBe('other');
    });

    it('should not save the subtasks that stay with the deleted parent', () => {
      const { tasks } = applySplit(stateWithSubTasks(['sub', 'stays'], []), [
        moveOp('sub', null),
        deleteOp('parent'),
      ]);

      expect(tasks['sub']).toBeDefined();
      expect(tasks['stays']).toBeUndefined();
    });
  });

  describe('a task that moves below a parent the same batch creates', () => {
    it('should end up there next to a subtask created with it', () => {
      const { tasks, project } = applySplit(createStateWithExistingTasks(['c']), [
        createOp('temp-1'),
        createOp('temp-2', 'temp-1'),
        moveOp('c', 'temp-1'),
      ]);

      expect(tasks['c']!.parentId).toBe('new-1');
      expect(tasks['new-1']!.subTaskIds).toEqual(['new-2', 'c']);
      expect(project.taskIds).toEqual(['new-1']);
    });

    it('should keep the order of the operations', () => {
      const { tasks } = applySplit(createStateWithExistingTasks(['c']), [
        createOp('temp-1'),
        moveOp('c', 'temp-1'),
        createOp('temp-2', 'temp-1'),
      ]);

      expect(tasks['new-1']!.subTaskIds).toEqual(['c', 'new-2']);
    });

    it('should end up there when the move is listed before the create', () => {
      const { tasks, project } = applySplit(createStateWithExistingTasks(['c']), [
        moveOp('c', 'temp-1'),
        createOp('temp-1'),
        createOp('temp-2', 'temp-1'),
      ]);

      expect(tasks['c']!.parentId).toBe('new-1');
      expect(tasks['new-1']!.subTaskIds).toEqual(['c', 'new-2']);
      expect(project.taskIds).toEqual(['new-1']);
    });

    it('should not cost a new subtask that is listed before its parent', () => {
      const { tasks } = applySplit(createStateWithExistingTasks(['c']), [
        createOp('temp-2', 'temp-1'),
        createOp('temp-3'),
        moveOp('c', 'temp-3'),
        createOp('temp-1'),
      ]);

      expect(tasks['new-1']!.subTaskIds).toEqual(['new-2']);
      expect(tasks['new-2']!.parentId).toBe('new-1');
      expect(tasks['new-3']!.subTaskIds).toEqual(['c']);
    });
  });

  describe('chunks', () => {
    const titleOp = (taskId: string): BatchOperation => ({
      type: 'update',
      taskId,
      updates: { title: taskId },
    });

    it('should keep an ordinary batch in one piece', () => {
      const operations: BatchOperation[] = [
        createOp('temp-1'),
        createOp('temp-2', 'temp-1'),
        titleOp('a'),
        moveOp('b', 'a'),
        { type: 'reorder', taskIds: ['temp-1', 'a'] },
      ];

      expect(splitBatchOperations(operations)).toEqual([operations]);
      expect(splitBatchOperations([titleOp('a'), deleteOp('b')]).length).toBe(1);
      expect(splitBatchOperations([])).toEqual([[]]);
    });

    it('should cut after 50 operations and lose none', () => {
      const operations = Array.from({ length: 101 }, (_, i) => titleOp(`t${i}`));

      const chunks = splitBatchOperations(operations);

      expect(chunks.map((chunk) => chunk.length)).toEqual([50, 50, 1]);
      expect(chunks.flat()).toEqual(operations);
    });

    // The order names tasks that the earlier chunks create.
    it('should put the reorder into the last chunk', () => {
      const reorder: BatchOperation = { type: 'reorder', taskIds: ['b', 'sub'] };

      const chunks = splitBatchOperations([reorder, moveOp('sub', null), deleteOp('a')]);

      expect(chunks).toEqual([[moveOp('sub', null)], [deleteOp('a'), reorder]]);
    });
  });
});
