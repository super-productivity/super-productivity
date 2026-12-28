import { generateTaskOperations } from './generate-task-operations';
import { addKeptRows } from './match-rows';
import { ParsedTask, parseMarkdown, parseMarkdownWithErrors } from './markdown-parser';
import { BatchOperation, Task } from '@super-productivity/plugin-api';

/** The fixtures hold only the task fields the generator reads. */
const asTasks = (tasks: Partial<Task>[]): Task[] => tasks as Task[];

describe('generateTaskOperations', () => {
  it('links subtasks to a parent that has no ID in the file yet (#4751)', () => {
    const spTasks = [
      { id: 'one', title: 'One', isDone: false, subTaskIds: ['old'] },
      { id: 'old', title: 'Old', isDone: false, parentId: 'one' },
    ] as Task[];

    const operations = generateTaskOperations(
      parseMarkdown('- [ ] One\n  - [ ] Old\n  - [ ] New'),
      spTasks,
      'test-project',
    );

    expect(operations).toEqual([
      {
        type: 'create',
        tempId: 'temp_2',
        data: { title: 'New', isDone: false, notes: undefined, parentId: 'one' },
      },
      { type: 'update', taskId: 'one', updates: { subTaskIds: ['old', 'temp_2'] } },
      { type: 'reorder', taskIds: ['one'] },
    ]);
  });

  describe('when parent task gains new subtasks', () => {
    it('should update parent task with subTaskIds, not set parentId to null', () => {
      // Existing state: just a parent task
      const spTasks = asTasks([
        {
          id: 'E5kE65eTZ3lZS0wS3gTIB',
          title: 'a',
          isDone: false,
          projectId: 'test-project',
          subTaskIds: [],
        },
      ]);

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
          depth: 0,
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
          depth: 1,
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
          depth: 1,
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
          depth: 1,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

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
      const spTasks = asTasks([
        {
          id: 'existing-task-id',
          title: 'Important Task',
          isDone: false,
          projectId: 'test-project',
          notes: 'Old notes',
        },
      ]);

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
          depth: 0,
          notes: 'New notes',
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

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
      const spTasks = asTasks([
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
      ]);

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
          depth: 0,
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
          depth: 0,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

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
      const spTasks = asTasks([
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
      ]);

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
          depth: 0,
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
          depth: 1,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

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

  describe('when cleaning up deleted task references', () => {
    it('should remove deleted tasks from parent subTaskIds', () => {
      // Existing SP tasks with parent-child relationship
      const spTasks = asTasks([
        {
          id: 'parent-task',
          title: 'Parent Task',
          isDone: false,
          projectId: 'test-project',
          subTaskIds: ['child-1', 'child-2', 'child-3'],
        },
        {
          id: 'child-1',
          title: 'Child 1',
          isDone: false,
          projectId: 'test-project',
          parentId: 'parent-task',
        },
        {
          id: 'child-2',
          title: 'Child 2',
          isDone: false,
          projectId: 'test-project',
          parentId: 'parent-task',
        },
        {
          id: 'child-3',
          title: 'Child 3',
          isDone: false,
          projectId: 'test-project',
          parentId: 'parent-task',
        },
      ]);

      // Markdown only shows parent and one child (others will be deleted)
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
          depth: 0,
        },
        {
          line: 1,
          indent: 2,
          completed: false,
          id: 'child-1',
          title: 'Child 1',
          originalLine: '  - [ ] <!--child-1--> Child 1',
          parentId: 'parent-task',
          isSubtask: true,
          depth: 1,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

      // Should delete the missing children
      const deleteOps = operations.filter((op) => op.type === 'delete');
      expect(deleteOps).toHaveLength(2);
      expect(deleteOps.map((op) => op.taskId)).toContain('child-2');
      expect(deleteOps.map((op) => op.taskId)).toContain('child-3');

      // Should update parent to remove deleted children from subTaskIds
      const parentUpdateOp = operations.find(
        (op) => op.type === 'update' && op.taskId === 'parent-task',
      );

      expect(parentUpdateOp).toBeDefined();
      if (parentUpdateOp?.type === 'update') {
        expect(parentUpdateOp.updates.subTaskIds).toEqual(['child-1']);
        expect(parentUpdateOp.updates.subTaskIds).not.toContain('child-2');
        expect(parentUpdateOp.updates.subTaskIds).not.toContain('child-3');
      }
    });

    it('should create new update operation when parent has no existing updates', () => {
      // Parent task with subtasks that will be deleted
      const spTasks = asTasks([
        {
          id: 'parent-task',
          title: 'Parent Task',
          isDone: false,
          projectId: 'test-project',
          subTaskIds: ['child-to-delete'],
        },
        {
          id: 'child-to-delete',
          title: 'Child to Delete',
          isDone: false,
          projectId: 'test-project',
          parentId: 'parent-task',
        },
      ]);

      // Markdown shows only the parent (child will be deleted)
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
          depth: 0,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

      // Should delete the child
      const deleteOps = operations.filter((op) => op.type === 'delete');
      expect(deleteOps).toHaveLength(1);
      expect(deleteOps[0].taskId).toBe('child-to-delete');

      // Should create update operation for parent to clear subTaskIds
      const parentUpdateOp = operations.find(
        (op) => op.type === 'update' && op.taskId === 'parent-task',
      );

      expect(parentUpdateOp).toBeDefined();
      if (parentUpdateOp?.type === 'update') {
        expect(parentUpdateOp.updates.subTaskIds).toEqual([]);
      }
    });

    it('should update existing operation when parent already has pending updates', () => {
      // Parent task that will get both a property update and subTaskIds cleanup
      const spTasks = asTasks([
        {
          id: 'parent-task',
          title: 'Old Title',
          isDone: false,
          projectId: 'test-project',
          subTaskIds: ['child-to-delete'],
        },
        {
          id: 'child-to-delete',
          title: 'Child to Delete',
          isDone: false,
          projectId: 'test-project',
          parentId: 'parent-task',
        },
      ]);

      // Markdown shows parent with new title but no children
      const mdTasks: ParsedTask[] = [
        {
          line: 0,
          indent: 0,
          completed: false,
          id: 'parent-task',
          title: 'New Title', // Changed title
          originalLine: '- [ ] <!--parent-task--> New Title',
          parentId: null,
          isSubtask: false,
          depth: 0,
        },
      ];

      const operations = generateTaskOperations(mdTasks, spTasks, 'test-project');

      // Should delete the child
      const deleteOps = operations.filter((op) => op.type === 'delete');
      expect(deleteOps).toHaveLength(1);
      expect(deleteOps[0].taskId).toBe('child-to-delete');

      // Should have one update operation with both title and subTaskIds
      const updateOps = operations.filter((op) => op.type === 'update');
      expect(updateOps).toHaveLength(1);

      const parentUpdateOp = updateOps[0];
      expect(parentUpdateOp.taskId).toBe('parent-task');
      if (parentUpdateOp.type === 'update') {
        expect(parentUpdateOp.updates.title).toBe('New Title');
        expect(parentUpdateOp.updates.subTaskIds).toEqual([]);
      }
    });
  });

  describe('when a task is checked off in the markdown file', () => {
    const spTasks = asTasks([
      {
        id: 'task-1',
        title: 'Write report',
        isDone: false,
        projectId: 'p',
        subTaskIds: [],
      },
    ]);

    // GFM treats `[X]` like `[x]`; editors and people type both.
    ['x', 'X'].forEach((marker) => {
      it(`should complete, not delete, the task for "- [${marker}]"`, () => {
        const mdTasks = parseMarkdown(`- [${marker}] <!--task-1--> Write report`);

        const operations = generateTaskOperations(mdTasks, spTasks, 'p');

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

  describe('when an identified row cannot be parsed', () => {
    const task = (id: string, extra: Partial<Task> = {}): Task =>
      ({
        id,
        title: id.toUpperCase(),
        isDone: false,
        projectId: 'p',
        subTaskIds: [],
        ...extra,
      }) as Task;
    const sync = (markdown: string, spTasks: Task[]): BatchOperation[] => {
      const { tasks, unparsedRows } = parseMarkdownWithErrors(markdown);
      return generateTaskOperations(
        addKeptRows(tasks, unparsedRows, spTasks),
        spTasks,
        'p',
      );
    };
    const changes = (operations: BatchOperation[]): BatchOperation[] =>
      operations.filter((op) => op.type !== 'reorder');

    [
      '- [-] <!--a--> A',
      '* [x] <!--a--> A',
      '- [ x] <!--a--> A',
      '- [ ] <!--a-->',
    ].forEach((row) => {
      it(`should keep the task unchanged for "${row}"`, () => {
        const operations = sync(`${row}\n- [ ] <!--b--> B`, [task('a'), task('b')]);

        expect(changes(operations)).toEqual([]);
        expect(operations).toContainEqual({ type: 'reorder', taskIds: ['a', 'b'] });
      });
    });

    it('should warn about the row and end the header before it', () => {
      const result = parseMarkdownWithErrors('# Tasks\n- [-] <!--a--> A');

      expect(result.errors).toEqual([
        'Could not parse task at line 2, keeping it unchanged',
      ]);
      expect(result.header).toBe('# Tasks');
      expect(result.tasks).toEqual([]);
      expect(result.unparsedRows.map((row) => row.id)).toEqual(['a']);
    });

    it('should keep a parent in place with its subtasks and leave the task above alone', () => {
      const markdown = [
        '- [ ] <!--a--> A',
        '- [-] <!--p--> P',
        '  Note of P',
        '  - [ ] <!--c--> C',
        '- [ ] <!--b--> B',
      ].join('\n');
      const spTasks = [
        task('a'),
        task('p', { subTaskIds: ['c'] }),
        task('c', { parentId: 'p' }),
        task('b'),
      ];

      const operations = sync(markdown, spTasks);

      expect(changes(operations)).toEqual([]);
      expect(operations).toContainEqual({ type: 'reorder', taskIds: ['a', 'p', 'b'] });
    });

    it('should keep a subtask under its parent in its position', () => {
      const markdown = [
        '- [ ] <!--p--> P',
        '  - [-] <!--c--> C',
        '  - [ ] <!--d--> D',
      ].join('\n');
      const spTasks = [
        task('p', { subTaskIds: ['c', 'd'] }),
        task('c', { parentId: 'p' }),
        task('d', { parentId: 'p' }),
      ];

      expect(changes(sync(markdown, spTasks))).toEqual([]);
    });

    it('should still delete a task whose row was removed', () => {
      const operations = sync('- [ ] <!--a--> A', [task('a'), task('b')]);

      expect(changes(operations)).toEqual([{ type: 'delete', taskId: 'b' }]);
    });

    it('should not create a task for an unknown ID', () => {
      const operations = sync('- [-] <!--new--> New\n- [ ] <!--a--> A', [task('a')]);

      expect(changes(operations)).toEqual([]);
    });

    it('should keep note lines containing HTML comments with spaces inside', () => {
      const markdown = [
        '- [ ] <!--a--> A',
        '  * [x] <!-- see below --> Foo',
        '  bar',
      ].join('\n');

      const result = parseMarkdownWithErrors(markdown);

      expect(result.errors).toEqual([]);
      expect(result.unparsedRows).toEqual([]);
      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].notes).toBe('* [x] <!-- see below --> Foo\nbar');

      const spTasks = [task('a', { notes: '* [x] <!-- see below --> Foo\nbar' })];
      const operations = generateTaskOperations(
        addKeptRows(result.tasks, result.unparsedRows, spTasks),
        spTasks,
        'p',
      );
      expect(changes(operations)).toEqual([]);
    });
  });
});
