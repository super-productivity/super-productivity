import { Task } from '@super-productivity/plugin-api';
import { generateTaskOperations } from './generate-task-operations';
import { ParsedTask, parseRows, TaskParseResult } from './markdown-parser';
import { getRowTitle, normalizeNotes } from './match-tasks';
import { mergeTasks } from './merge-tasks';
import { updateMarkdown } from './update-markdown';
import { parseMarkdown } from '../__tests__/test-utils';

const lines = (...items: string[]): string => items.join('\n');

const task = (id: string, title: string, props: Partial<Task> = {}): Task =>
  ({ id, title, isDone: false, parentId: null, subTaskIds: [], ...props }) as Task;

describe('updateMarkdown', () => {
  describe('text that is not a task', () => {
    const note = lines(
      '---',
      'tags: [home]',
      '---',
      '# Kitchen',
      '',
      '- [ ] <!--a--> Order tiles',
      '',
      '## Decisions',
      'We chose blue, see [[Colours]].',
      '',
      '| Room | Colour |',
      '| ---- | ------ |',
      '- [ ] <!--b--> Paint the wall',
      '- A plain list item',
      '',
    );

    it('stays the same, byte for byte, if no task changed', () => {
      const tasks = [task('a', 'Order tiles'), task('b', 'Paint the wall')];

      expect(updateMarkdown(note, tasks)).toBe(note);
    });

    it('stays the same if a task changed', () => {
      const tasks = [task('a', 'Order tiles', { isDone: true }), task('b', 'Paint it')];

      expect(updateMarkdown(note, tasks)).toBe(
        note
          .replace('- [ ] <!--a-->', '- [x] <!--a-->')
          .replace('Paint the wall', 'Paint it'),
      );
    });

    it('stays the same if a task is gone', () => {
      expect(updateMarkdown(note, [task('b', 'Paint the wall')])).toBe(
        note.replace('- [ ] <!--a--> Order tiles\n', ''),
      );
    });

    it('keeps Windows line endings', () => {
      const tasks = [task('a', 'A', { isDone: true }), task('b', 'B')];

      expect(updateMarkdown('# Title\r\n\r\n- [ ] <!--a--> A\r\n', tasks)).toBe(
        '# Title\r\n\r\n- [x] <!--a--> A\r\n- [ ] <!--b--> B\r\n',
      );
    });
  });

  describe('new tasks', () => {
    it('are the only content of an empty note', () => {
      const tasks = [
        task('a', 'A', { notes: 'about a' }),
        task('c', 'C', { parentId: 'a', notes: 'about c' }),
        task('b', 'B'),
      ];

      expect(updateMarkdown('\n', tasks)).toBe(
        lines(
          '- [ ] <!--a--> A',
          '  - [ ] <!--c--> C',
          '    about c',
          '  about a',
          '- [ ] <!--b--> B',
        ),
      );
    });

    it('follow the text of a note that has no tasks yet', () => {
      expect(updateMarkdown('# Title\nText\n', [task('a', 'A'), task('b', 'B')])).toBe(
        '# Title\nText\n\n- [ ] <!--a--> A\n- [ ] <!--b--> B\n',
      );
    });

    it('are placed next to the task they follow or precede in the app', () => {
      const note = lines('# One', '- [ ] <!--a--> A', '# Two', '- [ ] <!--b--> B', 'End');
      const tasks = [task('n1', 'N1'), task('a', 'A'), task('n2', 'N2'), task('b', 'B')];

      expect(updateMarkdown(note, tasks)).toBe(
        lines(
          '# One',
          '- [ ] <!--n1--> N1',
          '- [ ] <!--a--> A',
          '- [ ] <!--n2--> N2',
          '# Two',
          '- [ ] <!--b--> B',
          'End',
        ),
      );
    });

    it('get the ID of a row with the same title instead of a second row', () => {
      expect(updateMarkdown('- [ ] A', [task('a', 'A')])).toBe('- [ ] <!--a--> A');
    });

    it('are indented the way the note does it', () => {
      const note = lines('- [ ] <!--a--> A', '\t- [ ] <!--c--> C', '- [ ] <!--b--> B');
      const tasks = [
        task('a', 'A', { notes: 'about a' }),
        task('c', 'C', { parentId: 'a', notes: 'about c' }),
        task('b', 'B'),
        task('d', 'D', { parentId: 'b' }),
      ];

      expect(updateMarkdown(note, tasks)).toBe(
        lines(
          '- [ ] <!--a--> A',
          '\t- [ ] <!--c--> C',
          '\t\tabout c',
          '\tabout a',
          '- [ ] <!--b--> B',
          '\t- [ ] <!--d--> D',
        ),
      );
    });

    it.each([
      ['a byte-order mark', '\uFEFF'],
      ['a non-breaking space', '\u00A0'],
      ['a wide space', '\u3000'],
    ])('are written once below a row that starts with %s', (_, start) => {
      const note = lines(`${start}- [ ] <!--a--> A`, '- [ ] <!--b--> B');
      const tasks = [
        task('a', 'A', { notes: 'about a' }),
        task('c', 'C', { parentId: 'a', notes: 'about c' }),
        task('b', 'B'),
      ];

      expect(updateMarkdown(note, tasks)).toBe(
        lines(
          `${start}- [ ] <!--a--> A`,
          '  - [ ] <!--c--> C',
          '    about c',
          '  about a',
          '- [ ] <!--b--> B',
        ),
      );
    });

    it('do not take over the notes of their parent', () => {
      const note = lines('- [ ] <!--a--> A', '      about a');
      const tasks = [
        task('a', 'A', { notes: 'about a' }),
        task('c', 'C', { parentId: 'a' }),
      ];
      const result = updateMarkdown(note, tasks);

      expect(result).toBe(
        lines('- [ ] <!--a--> A', '      - [ ] <!--c--> C', '      about a'),
      );
      expect(parseMarkdown(result).map(({ notes }) => notes)).toEqual([
        'about a',
        undefined,
      ]);
    });

    it('are not added if their row was moved into the notes of another task', () => {
      const note = lines(
        '- [ ] <!--a--> A',
        '  - [ ] <!--c--> C',
        '    - [ ] <!--d--> D',
      );
      const tasks = [
        task('a', 'A'),
        task('c', 'C', { parentId: 'a', notes: '- [ ] <!--d--> D' }),
        task('d', 'D', { parentId: 'a' }),
      ];

      expect(updateMarkdown(note, tasks)).toBe(note);
    });
  });

  describe('the ID of a task in other text', () => {
    it('does not get in the way when its row moves', () => {
      const note = lines(
        '- [ ] <!--a--> A',
        '  - [ ] <!--c--> C',
        '- [ ] <!--b--> B',
        'See <!--c--> above',
      );
      const tasks = [task('a', 'A'), task('b', 'B'), task('c', 'C', { parentId: 'b' })];

      expect(updateMarkdown(note, tasks)).toBe(
        lines(
          '- [ ] <!--a--> A',
          '- [ ] <!--b--> B',
          '  - [ ] <!--c--> C',
          'See <!--c--> above',
        ),
      );
    });
  });

  describe('task notes', () => {
    const update = (note: string, notes: string): string =>
      updateMarkdown(note, [
        task('a', 'A', { notes }),
        task('c', 'C', { parentId: 'a' }),
      ]);

    it('are replaced where they are', () => {
      expect(
        update(
          lines(
            '- [ ] <!--a--> A',
            '   old one',
            '  - [ ] <!--c--> C',
            '  old two',
            'Text',
          ),
          'first\n\n- second\n  - third',
        ),
      ).toBe(
        lines(
          '- [ ] <!--a--> A',
          '   first',
          '',
          '   - second',
          '     - third',
          '  - [ ] <!--c--> C',
          'Text',
        ),
      );
    });

    it('are removed', () => {
      expect(
        update(lines('- [ ] <!--a--> A', '  - [ ] <!--c--> C', '  old', 'Text'), ''),
      ).toBe(lines('- [ ] <!--a--> A', '  - [ ] <!--c--> C', 'Text'));
    });

    it('keep a checklist apart from the subtasks', () => {
      const result = update(
        lines('- [ ] <!--a--> A', '  - [ ] <!--c--> C'),
        '- [ ] milk\n- [x] eggs',
      );

      expect(result).toBe(
        lines('- [ ] <!--a--> A', '  - [ ] <!--c--> C', '  * [ ] milk', '  * [x] eggs'),
      );
      expect(parseMarkdown(result).map(({ title, notes }) => [title, notes])).toEqual([
        ['A', '- [ ] milk\n- [x] eggs'],
        ['C', undefined],
      ]);
    });
  });

  describe('order', () => {
    it('follows the app, with every row staying below its heading', () => {
      const note = lines(
        '# One',
        '- [ ] <!--a--> A',
        '  about a',
        '',
        '- [ ] <!--b--> B',
        '# Two',
        '- [ ] <!--c--> C',
        '- [ ] <!--d--> D',
      );
      const tasks = [
        task('d', 'D'),
        task('b', 'B'),
        task('c', 'C'),
        task('a', 'A', { notes: 'about a' }),
      ];

      expect(updateMarkdown(note, tasks)).toBe(
        lines(
          '# One',
          '- [ ] <!--b--> B',
          '',
          '- [ ] <!--a--> A',
          '  about a',
          '# Two',
          '- [ ] <!--d--> D',
          '- [ ] <!--c--> C',
        ),
      );
    });

    it('does not change the level of rows with different indentation', () => {
      const note = lines(
        '- [ ] <!--a--> A',
        '      - [ ] <!--c--> C',
        '  - [ ] <!--d--> D',
      );
      const tasks = [
        task('a', 'A'),
        task('d', 'D', { parentId: 'a' }),
        task('c', 'C', { parentId: 'a' }),
      ];

      expect(updateMarkdown(note, tasks)).toBe(note);
    });

    it('takes a task to its new parent, together with its notes', () => {
      const note = lines(
        '- [ ] <!--a--> A',
        '    - [ ] <!--c--> C',
        '        about c',
        '- [ ] <!--b--> B',
        '    about b',
      );
      const tasks = [
        task('a', 'A'),
        task('b', 'B', { notes: 'about b' }),
        task('c', 'C', { parentId: 'b', notes: 'about c' }),
      ];

      expect(updateMarkdown(note, tasks)).toBe(
        lines(
          '- [ ] <!--a--> A',
          '- [ ] <!--b--> B',
          '    - [ ] <!--c--> C',
          '        about c',
          '    about b',
        ),
      );
    });
  });

  describe('rows that cannot be read', () => {
    it('stay as they are', () => {
      const note = lines(
        '- [-] <!--a--> Cancelled',
        '  about a',
        '- [ ] <!--b-->',
        '- [ ] ',
        '- [ ] <!--c--> C',
      );
      const tasks = [
        task('a', 'A', { isDone: true, notes: 'new' }),
        task('b', 'B'),
        task('c', 'C', { isDone: true }),
      ];

      expect(updateMarkdown(note, tasks)).toBe(
        note.replace('[ ] <!--c-->', '[x] <!--c-->'),
      );
    });
  });

  it('gives up when its result keeps changing, before it fills the note with copies', () => {
    jest.isolateModules(() => {
      // Then nothing that it has written below a task is found there again.
      jest.doMock('./indentation', () => ({
        ...jest.requireActual<object>('./indentation'),
        getIndentColumns: () => 0,
      }));
      const { updateMarkdown: updateWithoutNesting } =
        jest.requireActual<typeof import('./update-markdown')>('./update-markdown');

      expect(() =>
        updateWithoutNesting('- [ ] <!--a--> A', [task('a', 'A', { notes: 'about a' })]),
      ).toThrow('could not be updated');
    });
    jest.dontMock('./indentation');
  });

  describe('any note with any tasks', () => {
    // A fixed sequence, so that a failure can be repeated.
    const createRandom = (seed: number): ((max: number) => number) => {
      let state = seed + 1;
      return (max) => {
        state = (state * 48271) % 2147483647;
        return state % max;
      };
    };
    const INDENTS = [
      ...['', '', '', ' ', '  ', '  ', '    ', '    ', '\t', '\t\t', '      '],
      // Not indentation for markdown, but it looks the same.
      ...['\u00A0', '  \u3000', '\uFEFF'],
    ];
    const TEXTS = [
      '',
      '',
      '# Heading',
      'Text',
      '- item',
      '* [ ] star',
      '```',
      '- [ ]',
      '- [ ] New',
      '- [-] Cancelled',
    ];
    const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'gone'];
    const NOTES = [
      undefined,
      '',
      'one line',
      'two\n\nparagraphs',
      '- [ ] list\n  - [x] nested',
      '\n    code\ntext\n',
      '# Heading\n\tcode',
    ];

    const createNote = (random: (max: number) => number): string => {
      const unusedIds = IDS.map((id) => ({ id, position: random(1000) }))
        .sort((a, b) => a.position - b.position)
        .map(({ id }) => id);
      return Array.from({ length: random(14) }, () => {
        const id = (random(8) && unusedIds.pop()) || IDS[random(IDS.length)];
        const checkbox = ['[ ]', '[x]', '[ ]', '[x]', '[-]'][random(5)];
        const text =
          id && random(3)
            ? `- ${checkbox} <!--${id}--> ${random(9) ? id.toUpperCase() : ''}`
            : TEXTS[random(TEXTS.length)];
        return INDENTS[random(INDENTS.length)] + text;
      }).join(random(5) ? '\n' : '\r\n');
    };

    const createTasks = (random: (max: number) => number): Task[] => {
      const ids = IDS.filter((id) => id !== 'gone' && random(5)).sort(
        () => random(3) - 1,
      );
      const mainIds = ids.filter((_, index) => !index || random(2));
      const create = (id: string, parentId: string | null): Task =>
        task(id, random(6) ? id.toUpperCase() : `${id}\n2`, {
          parentId,
          isDone: !random(2),
          notes: NOTES[random(NOTES.length)],
        });
      const subIds = ids.filter((id) => !mainIds.includes(id));
      const parentIds = subIds.map(() => mainIds[random(mainIds.length)]);
      return mainIds.flatMap((id) => {
        const children = subIds.filter((_, index) => parentIds[index] === id);
        return [
          { ...create(id, null), subTaskIds: children },
          ...children.map((child) => create(child, id)),
        ];
      });
    };

    const SEEDS = Array.from({ length: 3000 }, (_, seed) => seed);

    const readRows = (note: string, tasks: Task[]): TaskParseResult =>
      parseRows(note, new Set(tasks.map(({ id }) => id)));

    const forEachCase = (
      check: (testCase: { note: string; tasks: Task[]; result: string }) => void,
    ): void => {
      for (const seed of SEEDS) {
        const random = createRandom(seed);
        const note = createNote(random);
        const tasks = createTasks(random);
        // The import has already turned the copy of a row into a task of its own.
        const isCopy = (row: ParsedTask): boolean =>
          !row.id && row.originalLine.includes('<!--');
        if (readRows(note, tasks).tasks.some(isCopy)) {
          continue;
        }
        const result = updateMarkdown(note, tasks);
        try {
          check({ note, tasks, result });
        } catch (error) {
          throw new Error(
            `Seed ${seed}: ${JSON.stringify({ note, tasks, result }, null, 1)}\n${error}`,
          );
        }
      }
    };

    it('shows every task as it is in the app', () => {
      let count = 0;
      forEachCase(({ tasks, result }) => {
        const rows = new Map(readRows(result, tasks).tasks.map((row) => [row.id, row]));
        for (const { id, title, isDone, notes, parentId } of tasks) {
          const row = rows.get(id);
          if (!row) {
            // The row can't be read or is part of a note. Then it is still there, or that
            // applies to its parent.
            expect(result).toMatch(new RegExp(`<!--(${id}|${parentId})-->`));
            continue;
          }
          count++;
          expect(row.title).toBe(getRowTitle({ title }));
          expect(row.completed).toBe(isDone);
          expect(normalizeNotes(row.notes)).toBe(normalizeNotes(notes));
          expect(row.parentId ?? null).toBe(parentId);
        }
      });
      expect(count).toBeGreaterThan(5000);
    });

    it('has nothing left to do afterwards, in either direction', () => {
      forEachCase(({ tasks, result }) => {
        expect(updateMarkdown(result, tasks)).toBe(result);

        const { rows, removedIds } = mergeTasks({
          content: result,
          lastSynced: result,
          tasks,
          hiddenIds: new Set(),
        });
        expect(removedIds).toEqual([]);
        const known = rows.filter((row) => row.id);
        expect(generateTaskOperations(known, tasks)).toEqual([]);
      });
    });

    it('keeps all other text in its order', () => {
      const getOtherText = (text: string): string[] =>
        text.split(/\r?\n/).filter((line) => /^(# Heading|Text|- item)/.test(line));
      forEachCase(({ note, result }) => {
        expect(getOtherText(result)).toEqual(getOtherText(note));
      });
    });
  });
});
