import { generateTaskOperations } from './generate-task-operations';
import { ParsedTask } from './markdown-parser';
import { getOperations, parseMarkdown } from '../__tests__/test-utils';
import { Task } from '@super-productivity/plugin-api';

describe('generateTaskOperations', () => {
  describe('when parent task gains new subtasks', () => {
    it('should update parent task with subTaskIds, not set parentId to null', () => {
      // Existing state: just a parent task
      const spTasks: Task[] = [
        {
          id: 'E5kE65eTZ3lZS0wS3gTIB',
          title: 'a',
          isDone: false,
          projectId: 'test-project',
          subTaskIds: [],
        },
      ];

      // Markdown state: parent task with new subtasks
      const mdTasks: ParsedTask[] = [
        {
          line: 0,
          indent: 0,
          completed: false,
          id: 'E5kE65eTZ3lZS0wS3gTIB',
          title: 'a',
          originalLine: '- [ ] <!--E5kE65eTZ3lZS0wS3gTIB--> a',
          parentId: null,
          isSubtask: false,
        },
        {
          line: 1,
          indent: 2,
          completed: false,
          id: null,
          title: '1',
          originalLine: '    - [ ] 1',
          parentId: 'E5kE65eTZ3lZS0wS3gTIB',
          isSubtask: true,
        },
        {
          line: 2,
          indent: 2,
          completed: false,
          id: null,
          title: '2',
          originalLine: '    - [ ] 2',
          parentId: 'E5kE65eTZ3lZS0wS3gTIB',
          isSubtask: true,
        },
        {
          line: 3,
          indent: 2,
          completed: false,
          id: null,
          title: '3',
          originalLine: '    - [ ] 3',
          parentId: 'E5kE65eTZ3lZS0wS3gTIB',
          isSubtask: true,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks);

      // Should NOT have an update operation that sets parentId to null
      const parentUpdate = operations.find(
        (op) => op.type === 'update' && op.taskId === 'E5kE65eTZ3lZS0wS3gTIB',
      );

      expect(parentUpdate).toBeDefined();
      expect(parentUpdate?.type).toBe('update');

      // The parent task should NOT have parentId: null in updates
      if (parentUpdate?.type === 'update') {
        expect(parentUpdate.updates.parentId).toBeUndefined();
        // Instead, it should have subTaskIds
        expect(parentUpdate.updates.subTaskIds).toBeDefined();
        expect(parentUpdate.updates.subTaskIds).toHaveLength(3);
      }

      // Should create the three subtasks with correct parentId
      const createOps = operations.filter((op) => op.type === 'create');
      expect(createOps).toHaveLength(3);

      createOps.forEach((op) => {
        if (op.type === 'create') {
          expect(op.data.parentId).toBe('E5kE65eTZ3lZS0wS3gTIB');
        }
      });

      // Reorder should include the parent task
      const reorderOp = operations.find((op) => op.type === 'reorder');
      expect(reorderOp).toBeDefined();
      if (reorderOp?.type === 'reorder') {
        expect(reorderOp.taskIds).toContain('E5kE65eTZ3lZS0wS3gTIB');
      }
    });
  });

  describe('when matching tasks by title', () => {
    it('should match existing task by title when markdown task has no ID', () => {
      // Existing SP task with ID but no markdown ID reference
      const spTasks: Task[] = [
        {
          id: 'existing-task-id',
          title: 'Important Task',
          isDone: false,
          projectId: 'test-project',
          notes: 'Old notes',
        },
      ];

      // Markdown task with same title but no ID
      const mdTasks: ParsedTask[] = [
        {
          line: 0,
          indent: 0,
          completed: true,
          id: null,
          title: 'Important Task',
          originalLine: '- [x] Important Task',
          parentId: null,
          isSubtask: false,
          notes: 'New notes',
        },
      ];

      const operations = getOperations(mdTasks, spTasks);

      // Should update the existing task (matched by title)
      const updateOp = operations.find(
        (op) => op.type === 'update' && op.taskId === 'existing-task-id',
      );

      expect(updateOp).toBeDefined();
      expect(updateOp?.type).toBe('update');

      if (updateOp?.type === 'update') {
        expect(updateOp.updates.isDone).toBe(true);
        expect(updateOp.updates.notes).toBe('New notes');
      }

      // Should NOT create a new task
      const createOps = operations.filter((op) => op.type === 'create');
      expect(createOps).toHaveLength(0);
    });

    it('should not match same task twice by title', () => {
      // Existing SP tasks
      const spTasks: Task[] = [
        {
          id: 'task-1',
          title: 'Duplicate Title',
          isDone: false,
          projectId: 'test-project',
        },
        {
          id: 'task-2',
          title: 'Another Task',
          isDone: false,
          projectId: 'test-project',
        },
      ];

      // Two markdown tasks with no IDs - first should match, second should create new
      const mdTasks: ParsedTask[] = [
        {
          line: 0,
          indent: 0,
          completed: false,
          id: null,
          title: 'Duplicate Title',
          originalLine: '- [ ] Duplicate Title',
          parentId: null,
          isSubtask: false,
        },
        {
          line: 1,
          indent: 0,
          completed: false,
          id: null,
          title: 'Duplicate Title',
          originalLine: '- [ ] Duplicate Title',
          parentId: null,
          isSubtask: false,
        },
      ];

      const operations = getOperations(mdTasks, spTasks);

      // Should have one update (first match by title)
      const updateOps = operations.filter((op) => op.type === 'update');
      expect(updateOps).toHaveLength(0); // No updates since nothing changed

      // Should create one new task (second duplicate)
      const createOps = operations.filter((op) => op.type === 'create');
      expect(createOps).toHaveLength(1);

      if (createOps[0]?.type === 'create') {
        expect(createOps[0].data.title).toBe('Duplicate Title');
      }
    });

    it('should handle parent relationship changes when matching by title', () => {
      // Existing task that will become a subtask
      const spTasks: Task[] = [
        {
          id: 'parent-task',
          title: 'Parent Task',
          isDone: false,
          projectId: 'test-project',
          subTaskIds: [],
        },
        {
          id: 'child-task',
          title: 'Child Task',
          isDone: false,
          projectId: 'test-project',
          parentId: undefined, // Currently a root task
        },
      ];

      // Markdown shows the task as a subtask
      const mdTasks: ParsedTask[] = [
        {
          line: 0,
          indent: 0,
          completed: false,
          id: 'parent-task',
          title: 'Parent Task',
          originalLine: '- [ ] <!--parent-task--> Parent Task',
          parentId: null,
          isSubtask: false,
        },
        {
          line: 1,
          indent: 2,
          completed: false,
          id: null, // No ID, will match by title
          title: 'Child Task',
          originalLine: '  - [ ] Child Task',
          parentId: 'parent-task',
          isSubtask: true,
        },
      ];

      const operations = getOperations(mdTasks, spTasks);

      // Should update the child task to have the parent
      const childUpdateOp = operations.find(
        (op) => op.type === 'update' && op.taskId === 'child-task',
      );

      expect(childUpdateOp).toBeDefined();
      if (childUpdateOp?.type === 'update') {
        expect(childUpdateOp.updates.parentId).toBe('parent-task');
      }

      // Should update the parent to include the child in subTaskIds
      const parentUpdateOp = operations.find(
        (op) => op.type === 'update' && op.taskId === 'parent-task',
      );

      expect(parentUpdateOp).toBeDefined();
      if (parentUpdateOp?.type === 'update') {
        expect(parentUpdateOp.updates.subTaskIds).toContain('child-task');
      }
    });
  });

  describe('when a task has no row', () => {
    const task = (id: string, extra: Partial<Task> = {}): Task =>
      ({
        id,
        title: id.toUpperCase(),
        isDone: false,
        projectId: 'p',
        subTaskIds: [],
        ...extra,
      }) as Task;

    it('should not delete it', () => {
      const operations = generateTaskOperations(parseMarkdown('- [x] <!--a--> A'), [
        task('a'),
        task('b'),
      ]);

      expect(operations).toEqual([
        { type: 'update', taskId: 'a', updates: { isDone: true } },
        { type: 'reorder', taskIds: ['a'] },
      ]);
    });

    it('should keep it in the list of its parent', () => {
      const markdown = '- [ ] <!--p--> P\n  - [ ] <!--d--> D\n  - [ ] <!--c--> C';
      const operations = generateTaskOperations(parseMarkdown(markdown), [
        task('p', { subTaskIds: ['c', 'hidden', 'd'] }),
        task('c', { parentId: 'p' }),
        task('hidden', { parentId: 'p' }),
        task('d', { parentId: 'p' }),
      ]);

      expect(operations).toEqual([
        { type: 'update', taskId: 'p', updates: { subTaskIds: ['d', 'c', 'hidden'] } },
        { type: 'reorder', taskIds: ['p'] },
      ]);
    });
  });

  describe('when a task is checked off in the markdown file', () => {
    const spTasks: Task[] = [
      {
        id: 'task-1',
        title: 'Write report',
        isDone: false,
        projectId: 'p',
        subTaskIds: [],
      },
    ];

    // GFM treats `[X]` like `[x]`; editors and people type both.
    ['x', 'X'].forEach((marker) => {
      it(`should complete, not delete, the task for "- [${marker}]"`, () => {
        const mdTasks = parseMarkdown(`- [${marker}] <!--task-1--> Write report`);

        const operations = generateTaskOperations(mdTasks, spTasks);

        expect(operations.some((op) => op.type === 'delete')).toBe(false);
        expect(operations).toContainEqual(
          expect.objectContaining({
            type: 'update',
            taskId: 'task-1',
            updates: expect.objectContaining({ isDone: true }),
          }),
        );
      });
    });
  });
});
