import { BatchOperation, Task } from '@super-productivity/plugin-api';
import { generateTaskOperations } from './generate-task-operations';
import { mergeOrder, mergeTasks } from './merge-tasks';

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({
    id,
    title: id.toUpperCase(),
    isDone: false,
    projectId: 'p',
    subTaskIds: [],
    ...extra,
  }) as Task;
const lines = (...items: string[]): string => items.join('\n');
/** What an import without a remembered note sends to the app. */
const getOperations = (content: string, tasks: Task[]): BatchOperation[] =>
  generateTaskOperations(
    mergeTasks({ content, lastSynced: null, tasks, hiddenIds: new Set() }).rows,
    tasks,
  );

describe('mergeOrder', () => {
  const merge = (base: string | null, file: string, app: string): string =>
    mergeOrder(base === null ? null : [...base], [...file], [...app]).join('');

  it('takes the order of the app when the rows were not moved', () => {
    expect(merge('abc', 'abc', 'cab')).toBe('cab');
  });

  it('takes the order of the note when its rows were moved', () => {
    expect(merge('abc', 'bac', 'abc')).toBe('bac');
    expect(merge('abc', 'bac', 'cab')).toBe('bac');
  });

  it('takes the order of the note when the last sync is not known', () => {
    expect(merge(null, 'bac', 'abc')).toBe('bac');
  });

  it('puts a new row below the one it follows in the note', () => {
    expect(merge('abc', 'anbc', 'cab')).toBe('canb');
    expect(merge('abc', 'nabc', 'cab')).toBe('cnab');
  });

  it('puts a new task below the one it follows in the app', () => {
    expect(merge('abc', 'bac', 'abnc')).toBe('bnac');
    expect(merge('abc', 'bac', 'nabc')).toBe('bnac');
  });

  it('is not changed by a removed row', () => {
    expect(merge('abc', 'ac', 'cba')).toBe('cba');
  });

  it('works without any common row', () => {
    expect(merge('', '', 'ab')).toBe('ab');
    expect(merge('', 'ab', '')).toBe('ab');
  });
});

describe('mergeTasks', () => {
  describe('when a row was removed', () => {
    const tasks = [
      task('a'),
      task('p', { subTaskIds: ['c', 'd'] }),
      task('c', { parentId: 'p' }),
      task('d', { parentId: 'p' }),
    ];
    const lastSynced = lines(
      '- [ ] <!--a--> A',
      '- [ ] <!--p--> P',
      '  - [ ] <!--c--> C',
      '  - [ ] <!--d--> D',
    );
    const getRemoved = (content: string, synced: string | null = lastSynced): string[] =>
      mergeTasks({ content, lastSynced: synced, tasks, hiddenIds: new Set() }).removedIds;

    it('removes its task', () => {
      expect(getRemoved(lines(...lastSynced.split('\n').slice(1)))).toEqual(['a']);
    });

    it('removes a subtask', () => {
      expect(getRemoved(lines(...lastSynced.split('\n').slice(0, 3)))).toEqual(['d']);
    });

    it('removes a parent together with its subtasks', () => {
      expect(getRemoved('- [ ] <!--a--> A')).toEqual(['p']);
    });

    it('removes only the parent when its subtasks were moved elsewhere', () => {
      const content = lines('- [ ] <!--a--> A', '  - [ ] <!--c--> C', '- [ ] <!--d--> D');

      expect(getRemoved(content)).toEqual(['p']);
    });

    it('keeps a parent that got another subtask in the app', () => {
      const { removedIds } = mergeTasks({
        content: '- [ ] <!--a--> A',
        lastSynced,
        tasks: [...tasks, task('new', { parentId: 'p' })],
        hiddenIds: new Set(),
      });

      expect(removedIds).toEqual(['c', 'd']);
    });

    it('keeps a task that was not in the note after the last sync', () => {
      const synced = '- [ ] <!--a--> A';

      expect(getRemoved(synced, synced)).toEqual([]);
    });

    it('keeps every task when the last sync is not known', () => {
      expect(getRemoved('- [ ] <!--a--> A', null)).toEqual([]);
    });

    it('keeps every task when the note has no task row left', () => {
      expect(getRemoved('# Plan')).toEqual([]);
      expect(getRemoved('- [ ] ')).toEqual([]);
    });

    it('keeps a task whose ID is still somewhere in the text', () => {
      const others = lastSynced.split('\n').slice(1);

      expect(getRemoved(lines(...others, 'Later: <!--a--> A'))).toEqual([]);
      expect(getRemoved(lines(...others, '```', '- [ ] <!--a--> A', '```'))).toEqual([]);
    });
  });

  describe('when a row has no task in the project any more', () => {
    const lastSynced = lines('- [ ] <!--a--> A', '- [x] <!--gone--> Gone', '  Note');
    const getRows = (
      content: string,
      synced: string | null = lastSynced,
      hiddenIds = new Set<string>(),
    ): string[] =>
      mergeTasks({
        content,
        lastSynced: synced,
        tasks: [task('a')],
        hiddenIds,
      }).rows.map((row) => `${row.id ?? 'new'} ${row.title}`);

    it('leaves it out', () => {
      expect(getRows(lastSynced)).toEqual(['a A']);
    });

    it('leaves it out when only its checkbox was changed', () => {
      expect(getRows(lastSynced.replace('[x]', '[ ]'))).toEqual(['a A']);
    });

    it('makes it a new task when it was edited', () => {
      const newTask = ['a A', 'new Gone'];

      expect(getRows(lastSynced.replace('Note', 'Better note'))).toEqual(newTask);
      expect(getRows(lastSynced.replace('Gone', 'Back'))).toEqual(['a A', 'new Back']);
    });

    it('makes it a new task when the last sync is not known', () => {
      expect(getRows(lastSynced, null)).toEqual(['a A', 'new Gone']);
    });

    it('leaves it out when the last sync is not known, but its task is archived', () => {
      expect(getRows(lastSynced, null, new Set(['gone']))).toEqual(['a A']);
    });

    it('keeps its subtasks as main tasks', () => {
      const synced = lines('- [ ] <!--gone--> Gone', '  - [ ] <!--c--> C');
      const { rows } = mergeTasks({
        content: synced,
        lastSynced: synced,
        tasks: [task('c')],
        hiddenIds: new Set(),
      });

      expect(rows.map(({ id, parentId }) => [id, parentId])).toEqual([['c', null]]);
    });
  });

  it('makes a second row with the same title a new task', () => {
    // The first one has no ID either, because the note could not be written.
    const { rows } = mergeTasks({
      content: lines('- [ ] Buy milk', '- [ ] Buy milk'),
      lastSynced: '- [ ] Buy milk',
      tasks: [task('a', { title: 'Buy milk' })],
      hiddenIds: new Set(),
    });

    expect(rows.map((row) => row.id)).toEqual(['a', null]);
  });

  describe('when the last sync is not known', () => {
    it('keeps a tick, whichever side it is on', () => {
      const { rows } = mergeTasks({
        content: lines('- [ ] <!--a--> A', '- [x] <!--b--> B'),
        lastSynced: null,
        tasks: [task('a', { isDone: true }), task('b')],
        hiddenIds: new Set(),
      });

      expect(rows.map(({ id, completed }) => [id, completed])).toEqual([
        ['a', true],
        ['b', true],
      ]);
    });

    it('takes a row without an ID only for a task on the same level', () => {
      const { rows } = mergeTasks({
        content: '- [ ] Test',
        lastSynced: null,
        tasks: [
          task('p', { subTaskIds: ['c'] }),
          task('c', { title: 'Test', parentId: 'p' }),
        ],
        hiddenIds: new Set(),
      });

      expect(rows.map(({ id, title, parentId }) => [id, title, parentId])).toEqual([
        [null, 'Test', null],
        ['p', 'P', null],
        ['c', 'Test', 'p'],
      ]);
    });

    it.each([
      // Earlier versions wrote notes without their blank lines.
      [
        'the same text with other white space',
        'one\ntwo',
        'one\n\n\ttwo',
        'one\n\n\ttwo',
      ],
      ['less text than the app', 'one\nthree', 'one\ntwo\nthree', 'one\ntwo\nthree'],
      ['more text than the app', 'one\ntwo\nthree', 'one\nthree', 'one\ntwo\nthree'],
      ['other text than the app', 'one', 'two', 'one\n\ntwo'],
    ])('loses no notes when the file has %s', (_, inFile, inApp, expected) => {
      for (const row of ['- [ ] A', '- [ ] <!--a--> A']) {
        const { rows } = mergeTasks({
          content: lines(row, ...inFile.split('\n').map((line) => `  ${line}`)),
          lastSynced: null,
          tasks: [task('a', { notes: inApp })],
          hiddenIds: new Set(),
        });

        expect(rows.map(({ id, notes }) => [id, notes])).toEqual([['a', expected]]);
      }
    });
  });

  it('takes a checklist in notes for the same with either bullet', () => {
    const content = lines('- [ ] <!--a--> A', '  * [x] <!-- see below --> Foo', '  bar');

    for (const notes of [
      '* [x] <!-- see below --> Foo\nbar',
      '- [x] <!-- see below --> Foo\nbar',
    ]) {
      expect(getOperations(content, [task('a', { notes })])).toEqual([]);
    }
  });

  describe('when an identified row cannot be read', () => {
    [
      '- [-] <!--a--> A',
      '* [x] <!--a--> A',
      '- [ x] <!--a--> A',
      '- [ ] <!--a-->',
    ].forEach((row) => {
      it(`keeps the task unchanged for "${row}"`, () => {
        const content = lines(row, '- [ ] <!--b--> B');

        expect(getOperations(content, [task('a'), task('b')])).toEqual([]);
      });
    });

    it('keeps a parent in place with its subtasks and leaves the task above alone', () => {
      const content = lines(
        '- [ ] <!--a--> A',
        '- [-] <!--p--> P',
        '  Note of P',
        '  - [ ] <!--c--> C',
        '- [ ] <!--b--> B',
      );

      expect(
        getOperations(content, [
          task('a'),
          task('p', { subTaskIds: ['c'] }),
          task('c', { parentId: 'p' }),
          task('b'),
        ]),
      ).toEqual([]);
    });

    it('keeps a subtask below its parent in its position', () => {
      const content = lines(
        '- [ ] <!--p--> P',
        '  - [-] <!--c--> C',
        '  - [ ] <!--d--> D',
      );

      expect(
        getOperations(content, [
          task('p', { subTaskIds: ['c', 'd'] }),
          task('c', { parentId: 'p' }),
          task('d', { parentId: 'p' }),
        ]),
      ).toEqual([]);
    });

    it('creates no task for an unknown ID', () => {
      const content = lines('- [-] <!--new--> New', '- [ ] <!--a--> A');

      expect(getOperations(content, [task('a')])).toEqual([]);
    });

    it('names its line until the note was synced with it', () => {
      const content = lines('# Plan', '', '- [-] <!--a--> A');
      const getUnreadable = (lastSynced: string | null): number[] =>
        mergeTasks({ content, lastSynced, tasks: [task('a')], hiddenIds: new Set() })
          .unreadableLines;

      expect(getUnreadable(null)).toEqual([3]);
      expect(getUnreadable('- [ ] <!--a--> A')).toEqual([3]);
      expect(getUnreadable(content)).toEqual([]);
    });
  });
});
