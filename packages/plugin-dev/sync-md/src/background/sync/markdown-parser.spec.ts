import { parseRows as parseTasks } from './markdown-parser';

describe('markdown-parser', () => {
  describe('parseTasks', () => {
    it('should parse simple tasks without IDs', () => {
      const markdown = `- [ ] Task 1
- [ ] Task 2
- [x] Task 3 (completed)`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(3);
      expect(result.tasks[0]).toEqual({
        line: 0,
        indent: 0,
        completed: false,
        id: null,
        title: 'Task 1',
        originalLine: '- [ ] Task 1',
        parentId: null,
        isSubtask: false,
        notes: undefined,
      });
      expect(result.tasks[1]).toEqual({
        line: 1,
        indent: 0,
        completed: false,
        id: null,
        title: 'Task 2',
        originalLine: '- [ ] Task 2',
        parentId: null,
        isSubtask: false,
        notes: undefined,
      });
      expect(result.tasks[2]).toEqual({
        line: 2,
        indent: 0,
        completed: true,
        id: null,
        title: 'Task 3 (completed)',
        originalLine: '- [x] Task 3 (completed)',
        parentId: null,
        isSubtask: false,
        notes: undefined,
      });
    });

    it('should parse tasks with IDs', () => {
      const markdown = `- [ ] <!--id123--> Task with ID
- [x] <!--id456--> Completed task with ID`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(2);
      expect(result.tasks[0].id).toBe('id123');
      expect(result.tasks[0].title).toBe('Task with ID');
      expect(result.tasks[1].id).toBe('id456');
      expect(result.tasks[1].title).toBe('Completed task with ID');
    });

    it('should parse 2-space indented subtasks', () => {
      const markdown = `- [ ] Parent Task
  - [ ] Subtask 1
  - [ ] Subtask 2`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(3);
      expect(result.tasks[0].isSubtask).toBe(false);
      expect(result.tasks[0].parentId).toBe(null);

      expect(result.tasks[1].isSubtask).toBe(true);
      expect(result.tasks[1].parentId).toBe('temp_0'); // Parent doesn't have ID, so temp ID is used

      expect(result.tasks[2].isSubtask).toBe(true);
      expect(result.tasks[2].parentId).toBe('temp_0');
    });

    it('should parse 4-space indented subtasks', () => {
      const markdown = `- [ ] Parent Task
    - [ ] Subtask 1
    - [ ] Subtask 2
    - [ ] Subtask 3`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(4);
      expect(result.tasks[0].isSubtask).toBe(false);
      expect(result.tasks[0].parentId).toBe(null);

      // All subtasks should have parentId pointing to temp_0
      expect(result.tasks[1].isSubtask).toBe(true);
      expect(result.tasks[1].parentId).toBe('temp_0');

      expect(result.tasks[2].isSubtask).toBe(true);
      expect(result.tasks[2].parentId).toBe('temp_0');

      expect(result.tasks[3].isSubtask).toBe(true);
      expect(result.tasks[3].parentId).toBe('temp_0');
    });

    it('should handle mixed parent tasks and subtasks with 4-space indentation', () => {
      const markdown = `- [ ] <!--id1--> Parent 1
    - [ ] Subtask 1.1
    - [ ] Subtask 1.2
- [ ] Parent 2
    - [ ] Subtask 2.1`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(5);

      // Parent 1 with ID
      expect(result.tasks[0].id).toBe('id1');
      expect(result.tasks[0].parentId).toBe(null);

      // Subtasks of Parent 1
      expect(result.tasks[1].parentId).toBe('id1'); // Parent has real ID
      expect(result.tasks[2].parentId).toBe('id1');

      // Parent 2 without ID
      expect(result.tasks[3].id).toBe(null);
      expect(result.tasks[3].parentId).toBe(null);

      // Subtask of Parent 2
      expect(result.tasks[4].parentId).toBe('temp_3'); // Parent doesn't have ID, so temp ID
    });

    it('should parse task notes', () => {
      const markdown = `- [ ] Task with notes
  This is a note line
  Another note line
- [ ] Task without notes`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(2);
      expect(result.tasks[0].notes).toBe('This is a note line\nAnother note line');
      expect(result.tasks[1].notes).toBeUndefined();
    });

    it('should parse subtask notes with proper indentation', () => {
      const markdown = `- [ ] Parent Task
  - [ ] Subtask with notes
    This is a subtask note
    Another subtask note
  - [ ] Subtask without notes`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(3);
      expect(result.tasks[1].notes).toBe('This is a subtask note\nAnother subtask note');
      expect(result.tasks[2].notes).toBeUndefined();
    });

    it('should skip tasks with empty titles', () => {
      const markdown = `- [ ] Valid Task
- [ ] 
- [ ] Another Valid Task`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(2);
      expect(result.tasks[0].title).toBe('Valid Task');
      expect(result.tasks[1].title).toBe('Another Valid Task');
      expect(result.unparsedRows).toEqual([]);
    });

    it('should handle duplicate IDs', () => {
      const markdown = `- [ ] <!--duplicate--> Task 1
- [ ] <!--duplicate--> Task 2
- [ ] <!--unique--> Task 3`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(3);
      // First occurrence keeps the ID
      expect(result.tasks[0].id).toBe('duplicate');
      // Duplicate gets null ID
      expect(result.tasks[1].id).toBe(null);
      // Unique ID is preserved
      expect(result.tasks[2].id).toBe('unique');
    });

    it('should accept a different indentation below each parent', () => {
      const markdown = `- [ ] Parent 1
  - [ ] Subtask 1.1 (2 spaces)
  - [ ] Subtask 1.2 (2 spaces)
- [ ] Parent 2
    - [ ] Subtask 2.1 (4 spaces)
- [ ] Parent 3
\t- [ ] Subtask 3.1 (tab)`;

      const result = parseTasks(markdown);

      expect(result.tasks.map(({ title, isSubtask }) => [title, isSubtask])).toEqual([
        ['Parent 1', false],
        ['Subtask 1.1 (2 spaces)', true],
        ['Subtask 1.2 (2 spaces)', true],
        ['Parent 2', false],
        ['Subtask 2.1 (4 spaces)', true],
        ['Parent 3', false],
        ['Subtask 3.1 (tab)', true],
      ]);
    });

    it('should leave text that is not indented below a task out of its notes', () => {
      const result = parseTasks(`- [ ] Task
  Note
Text
## Heading
  Indented text`);

      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].notes).toBe('Note');
    });

    it('should tell notes of a parent and of its subtask apart', () => {
      const result = parseTasks(`- [ ] Parent
  Before
  - [ ] Subtask
    Of the subtask
  After
  * [ ] Checklist`);

      expect(result.tasks.map((task) => task.notes)).toEqual([
        'Before\nAfter\n- [ ] Checklist',
        'Of the subtask',
      ]);
    });

    it('should keep the relative indentation of tab-indented notes', () => {
      const result = parseTasks('- [ ] Task\n\t- One\n\t\t- Two\n\t- Three');

      expect(result.tasks[0].notes).toBe('- One\n    - Two\n- Three');
    });

    it('should handle Windows line endings', () => {
      const result = parseTasks('- [ ] New\r\n- [x] <!--a--> Known\r\n  Note\r\n');

      expect(result.tasks).toMatchObject([
        { id: null, title: 'New' },
        { id: 'a', title: 'Known', completed: true, notes: 'Note' },
      ]);
    });

    it('should handle complex nested structure', () => {
      const markdown = `- [ ] <!--root1--> Root Task 1
  - [ ] <!--sub1--> Subtask 1.1
  - [ ] Subtask 1.2
    Note for subtask 1.2
- [ ] Root Task 2
  - [ ] <!--sub2--> Subtask 2.1
    Note line 1
    Note line 2
  - [ ] Subtask 2.2`;

      const result = parseTasks(markdown);

      expect(result.tasks.length).toBe(6);

      // Check parent-child relationships
      expect(result.tasks[1].parentId).toBe('root1');
      expect(result.tasks[2].parentId).toBe('root1');
      expect(result.tasks[4].parentId).toBe('temp_4');
      expect(result.tasks[5].parentId).toBe('temp_4');

      // Check notes
      expect(result.tasks[2].notes).toBe('Note for subtask 1.2');
      expect(result.tasks[4].notes).toBe('Note line 1\nNote line 2');
    });
  });

  describe('fenced code', () => {
    const getTitles = (...lines: string[]): string[] =>
      parseTasks(lines.join('\n')).tasks.map((task) => task.title);

    it.each([
      ['backticks', ['```md', '- [ ] Example', '```']],
      ['tildes', ['~~~ `md`', '- [ ] Example', '~~~']],
      ['a longer line at the end', ['```', '- [ ] Example', '`````  ']],
      ['a shorter fence inside', ['````', '```', '- [ ] Example', '```', '````']],
      ['another kind of fence inside', ['```', '~~~', '- [ ] Example', '```']],
    ])('should not contain tasks, with %s', (_, code) => {
      expect(getTitles('- [ ] Above', '', ...code, '', '- [ ] Below')).toEqual([
        'Above',
        'Below',
      ]);
    });

    it('should be part of the notes of the task above', () => {
      const { tasks, unparsedRows } = parseTasks(
        [
          '- [ ] Main',
          '  ```',
          '  - [ ] <!--a--> Example',
          '',
          '    - [-] <!--a--> Example',
          '  ```',
          '  - [ ] <!--a--> Sub',
        ].join('\n'),
      );

      expect(unparsedRows).toEqual([]);
      expect(tasks.map(({ id, title, notes }) => [id, title, notes])).toEqual([
        [null, 'Main', '```\n- [ ] <!--a--> Example\n\n  - [-] <!--a--> Example\n```'],
        ['a', 'Sub', undefined],
      ]);
    });

    it('should not swallow the tasks below it while it has no end', () => {
      expect(getTitles('```', '- [ ] One', '~~~', '- [ ] Two', '```js')).toEqual([
        'One',
        'Two',
      ]);
      expect(getTitles('```one line```', '- [ ] One', '```')).toEqual(['One']);
    });

    it('should end with the task it belongs to', () => {
      const code = ['  ```', '  code'];

      expect(
        getTitles('- [ ] One', ...code, '- [ ] Two', ...code, '  ```', '- [ ] Three'),
      ).toEqual(['One', 'Two', 'Three']);
    });
  });

  describe('rows and notes with HTML comments', () => {
    it('should report an identified row it cannot read', () => {
      const result = parseTasks('# Tasks\n- [-] <!--a--> A');

      expect(result.tasks).toEqual([]);
      expect(result.unparsedRows.map(({ line, id }) => [line, id])).toEqual([[1, 'a']]);
    });

    it('should only take a comment without white space for an ID', () => {
      const { tasks } = parseTasks(
        '- [ ] <!-- ask Bob --> Buy paint\n- [ ] <!-- a --> Order tiles\n- [ ] <!-- --> Rest',
      );

      expect(tasks.map(({ id, title }) => [id, title])).toEqual([
        [null, '<!-- ask Bob --> Buy paint'],
        ['a', 'Order tiles'],
        [null, 'Rest'],
      ]);
    });

    it('should not take an HTML comment in a note line for an ID', () => {
      const result = parseTasks(
        '- [ ] <!--a--> A\n  * [x] <!-- see below --> Foo\n  bar',
      );

      expect(result.unparsedRows).toEqual([]);
      expect(result.tasks).toHaveLength(1);
      expect(result.tasks[0].notes).toBe('- [x] <!-- see below --> Foo\nbar');
    });
  });
});
