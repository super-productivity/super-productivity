import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';
import { writeTasksFile } from '../helper/file-utils';

jest.mock('../helper/file-utils');

const lines = (...rows: string[]): string => rows.join('\n');

const HOUSE = lines(
  '# House',
  '',
  '## Garden',
  '',
  '- [ ] Mow lawn',
  '- [ ] Plant tree',
  '',
  '## Kitchen',
  '',
  'We chose blue, see [[Colours]].',
  '',
  '- Shops',
  '  - Miller',
  '',
  '- [ ] Order tiles',
  '- [ ] Paint wall',
  '',
);

describe('Text between the tasks', () => {
  const createApp = createAppSimulator();
  let app: AppSimulator;

  const idOf = (title: string): string => app.find(title)!.id;
  /** The file without IDs, which depend on the order in which the app creates tasks. */
  const readFile = (): string => app.file.replace(/<!--id\d+--> /g, '');
  const sync = async (content: string): Promise<void> => {
    app.file = content;
    await app.importFile();
    await app.exportFile();
  };
  /** Also checks that the file is then read as the same tasks. */
  const changeApp = async (change: () => void): Promise<void> => {
    change();
    await app.exportFile();
    const { file } = app;
    const state = [app.getTasks(), app.getProject()];
    await sync(file);
    expect([app.getTasks(), app.getProject()]).toEqual(state);
    expect(app.file).toBe(file);
  };

  beforeEach(() => {
    app = createApp();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('stays where it is and does not become notes', async () => {
    await sync(HOUSE);

    expect(readFile()).toBe(HOUSE);
    expect(app.getTasks().map(({ title, notes }) => [title, notes || ''])).toEqual([
      ['Mow lawn', ''],
      ['Plant tree', ''],
      ['Order tiles', ''],
      ['Paint wall', ''],
    ]);
  });

  it('can be edited without any effect on the app', async () => {
    await sync(HOUSE);
    const tasks = app.getTasks();
    const project = app.getProject();
    jest.mocked(writeTasksFile).mockClear();

    await sync(app.file.replace('blue', 'green').replace('## Garden', '## Yard\n\nText'));

    expect(app.getTasks()).toEqual(tasks);
    expect(app.getProject()).toEqual(project);
    expect(writeTasksFile).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, string, string]>([
    [
      'ticked',
      () => app.setTask(idOf('Order tiles'), { isDone: true }),
      '- [ ] Order tiles',
      '- [x] Order tiles',
    ],
    [
      'renamed',
      () => app.setTask(idOf('Order tiles'), { title: 'Order blue tiles' }),
      '- [ ] Order tiles',
      '- [ ] Order blue tiles',
    ],
    [
      'given notes',
      () => app.setTask(idOf('Plant tree'), { notes: 'an oak\n\n- [ ] dig' }),
      '- [ ] Plant tree\n',
      '- [ ] Plant tree\n  an oak\n\n    - [ ] dig\n',
    ],
    [
      'given a subtask',
      () => app.addTask({ id: 'id901', title: 'Dig', parentId: idOf('Plant tree') }),
      '- [ ] Plant tree\n',
      '- [ ] Plant tree\n  - [ ] Dig\n',
    ],
    ['removed', () => app.removeTask(idOf('Order tiles')), '- [ ] Order tiles\n', ''],
  ])('changes only the lines of a task that is %s', async (_, change, from, to) => {
    await sync(HOUSE);

    await changeApp(change);

    expect(readFile()).toBe(HOUSE.replace(from, to));
  });

  describe('order', () => {
    const moveTo = (title: string, index: number): void => {
      const ids = app.getProject().taskIds.filter((id) => id !== idOf(title));
      app.setRootOrder([...ids.slice(0, index), idOf(title), ...ids.slice(index)]);
    };

    it.each([
      ['first', 0, '- [ ] Mow lawn', '- [ ] Water roses\n- [ ] Mow lawn'],
      ['below another one', 2, '- [ ] Plant tree', '- [ ] Plant tree\n- [ ] Water roses'],
      ['last', 4, '- [ ] Paint wall', '- [ ] Paint wall\n- [ ] Water roses'],
    ])('puts a new task that is %s next to its neighbor', async (_, index, from, to) => {
      await sync(HOUSE);

      await changeApp(() => {
        app.addTask({ id: 'id901', title: 'Water roses' });
        moveTo('Water roses', index);
      });

      expect(readFile().trimEnd()).toBe(HOUSE.replace(from, to).trimEnd());
    });

    it('moves no other row when the last task becomes the first', async () => {
      await sync(HOUSE);

      await changeApp(() => moveTo('Paint wall', 0));

      expect(readFile()).toBe(
        HOUSE.replace('- [ ] Paint wall\n', '').replace(
          '- [ ] Mow lawn\n',
          '- [ ] Paint wall\n- [ ] Mow lawn\n',
        ),
      );
    });

    it('moves only the lines of the moved task', async () => {
      const block = '- [ ] Mow lawn\n  short\n  - [ ] Rake\n  - [ ] Water\n';
      await sync(HOUSE.replace('- [ ] Mow lawn\n', block));

      await changeApp(() => moveTo('Mow lawn', 2));

      expect(readFile()).toBe(
        HOUSE.replace('- [ ] Mow lawn\n', '').replace(
          '- [ ] Order tiles\n',
          `- [ ] Order tiles\n${block}`,
        ),
      );
    });

    it('moves a task to another place in the app when its row moves', async () => {
      await sync(HOUSE);
      const row = `- [ ] <!--${idOf('Mow lawn')}--> Mow lawn\n`;

      await sync(app.file.replace(row, '').replace('## Kitchen\n', `## Kitchen\n${row}`));

      expect(app.getProject().taskIds).toEqual(
        ['Plant tree', 'Mow lawn', 'Order tiles', 'Paint wall'].map(idOf),
      );
      expect(readFile()).toContain('## Kitchen\n- [ ] Mow lawn\n\nWe chose blue');
    });
  });

  it('stays when no task is left, and new tasks are added below it', async () => {
    await sync(HOUSE);

    await changeApp(() => app.getTasks().forEach(({ id }) => app.removeTask(id)));

    const text = HOUSE.replace(/- \[ \].*\n/g, '');
    expect(readFile()).toBe(text);
    await changeApp(() => app.addTask({ id: 'id901', title: 'New' }));
    expect(readFile()).toBe(`${text}\n- [ ] New`);
  });

  it('may contain a checkbox without a title', async () => {
    const file = lines('- [ ] A', '', 'Template:', '- [ ]', '', '- [ ] B');

    await sync(file);

    expect(readFile()).toBe(file);
    expect(app.getTasks().map(({ title }) => title)).toEqual(['A', 'B']);
  });

  it('does not include a checkbox without a title that is indented below a task', async () => {
    await sync(lines('- [ ] A', '  - [ ]', '- [ ] B'));

    await changeApp(() => app.removeTask(idOf('A')));

    expect(readFile()).toBe('- [ ] B');
  });

  it('does not take the notes from a task while a new row is typed above them', async () => {
    await sync(lines('- [ ] A', '  note', '- [ ] B'));
    const file = app.file.replace('  note', '- [ ] \n  note');

    await sync(file);
    expect(app.file).toBe(file);
    expect(app.find('A')!.notes).toBe('note');

    await changeApp(() => app.setTask(idOf('A'), { notes: 'new' }));
    expect(app.file).toBe(file.replace('note', 'new'));
    await changeApp(() => app.removeTask(idOf('A')));
    expect(readFile()).toBe(lines('- [ ] ', '- [ ] B'));
  });

  it.each([
    ['A', lines('- [ ] B', '', '- [ ] C', '', 'Text', '')],
    ['B', lines('- [ ] A', '', '- [ ] C', '', 'Text', '')],
    ['C', lines('- [ ] A', '', '- [ ] B', '', 'Text', '')],
  ])('leaves no gap where the row of %s was', async (title, expected) => {
    await sync(lines('- [ ] A', '', '- [ ] B', '', '- [ ] C', '', 'Text', ''));

    await changeApp(() => app.removeTask(idOf(title)));

    expect(readFile()).toBe(expected);
  });

  it('replaces the blank lines in notes together with them', async () => {
    const file = lines('- [ ] A', '  one', '', '  two', '', '## Text', '', '- [ ] B');
    await sync(file);

    await changeApp(() => app.setTask(idOf('A'), { notes: 'three' }));

    expect(readFile()).toBe(file.replace('  one\n\n  two', '  three'));
  });

  it('does not double the notes below a checkbox that the app does not know', async () => {
    const file = lines('- [ ] A', '  note', '', '## Text', '', '- [ ] B');
    await sync(file);

    await sync(app.file.replace('- [ ]', '- [-]'));

    expect(readFile()).toBe(file);
    expect(app.find('A')!.notes).toBe('note');
  });

  it('does not get an unindented note when the row below that is removed', async () => {
    await sync(lines('- [ ] A', 'note', '- [ ] B'));

    await changeApp(() => app.removeTask(idOf('B')));

    expect(readFile()).toBe(lines('- [ ] A', '  note'));
    expect(app.find('A')!.notes).toBe('note');
  });

  describe('that is a list with the tasks indented below its items', () => {
    const LIST = lines(
      '- Shopping',
      '    - [ ] milk',
      '    - [ ] eggs',
      '',
      '- Home',
      '    - [ ] mop',
    );

    it.each<[string, () => void, string, string]>([
      [
        'a changed',
        () => app.setTask(idOf('milk'), { isDone: true, notes: 'fresh\n- [ ] oat' }),
        '- [ ] milk',
        '- [x] milk\n        fresh\n        - [ ] oat',
      ],
      [
        'a new first',
        () => {
          app.addTask({ id: 'id901', title: 'bread', notes: 'sliced' });
          app.setRootOrder(['id901', ...['milk', 'eggs', 'mop'].map(idOf)]);
        },
        '    - [ ] milk',
        '    - [ ] bread\n        sliced\n    - [ ] milk',
      ],
      [
        'a new last',
        () => app.addTask({ id: 'id901', title: 'dust' }),
        '- [ ] mop',
        '- [ ] mop\n    - [ ] dust',
      ],
    ])('keeps the indentation next to %s task', async (_, change, from, to) => {
      await sync(LIST);

      await changeApp(change);

      expect(readFile()).toBe(LIST.replace(from, to));
    });

    it.each([
      ['a list item', '- Shopping', '  '],
      ['a list item', '- Shopping', '    '],
      ['a list item', '- Shopping', '\t'],
      ['a heading', '## Shopping', '  '],
      ['a heading', '## Shopping', '\t'],
    ])('gets a subtask below %s without any other change', async (_, first, indent) => {
      await sync(lines(first, `${indent}- [ ] milk`, `${indent}- [ ] eggs`, '- Home'));
      await changeApp(() => app.setTask(idOf('eggs'), { notes: 'brown\n- [ ] six' }));
      const file = readFile();

      await changeApp(() =>
        app.addTask({ id: 'id901', title: 'oat', parentId: idOf('milk') }),
      );

      expect(readFile()).toBe(
        file.replace('- [ ] milk', `- [ ] milk\n${indent}${indent}- [ ] oat`),
      );
    });

    it('takes a row that is typed beside such a subtask as a subtask, too', async () => {
      await sync(LIST);
      await changeApp(() =>
        app.addTask({ id: 'id901', title: 'oat', parentId: idOf('milk'), notes: 'n' }),
      );

      await sync(app.file.replace(/( +)(.* oat\n.*\n)/, '$1$2$1- [ ] rice\n'));

      expect(app.find('rice', 'milk')).toBeDefined();
      expect(
        app
          .getTasks()
          .map(({ notes }) => notes || '')
          .join(''),
      ).toBe('n');
    });

    describe('with items inside other items', () => {
      const ROOMS = lines(
        '- [ ] Paint wall',
        '  - [ ] buy paint',
        '  - [ ] buy brush',
        '',
        '- House',
        '  - [ ] lock door',
        '  - Kitchen',
        '    - [ ] mop',
        '    - [ ] dust',
        '  - Bath',
        '    - shelf',
        '    - [ ] clean sink',
        '    - mirror',
        '- [ ] Call Anna',
      );
      const SUBTASKS = [
        'buy paint',
        'buy brush',
        'lock door',
        'mop',
        'dust',
        'clean sink',
      ];

      it('stays as it is, and only its checkboxes become tasks', async () => {
        await sync(ROOMS);

        expect(readFile()).toBe(ROOMS);
        expect(app.getTasks().every(({ notes }) => !notes)).toBe(true);
        SUBTASKS.forEach((title) => expect(app.find(title, 'Paint wall')).toBeDefined());
        expect(app.getTasks()).toHaveLength(SUBTASKS.length + 2);
      });

      it.each<[string, () => void, string, string]>([
        [
          'a changed subtask',
          () => app.setTask(idOf('mop'), { isDone: true, notes: 'fresh\n- [ ] water' }),
          '- [ ] mop',
          '- [x] mop\n      fresh\n      - [ ] water',
        ],
        [
          'a new subtask',
          () => app.addTask({ id: 'id901', title: 'wipe', parentId: idOf('Paint wall') }),
          '- [ ] clean sink',
          '- [ ] clean sink\n    - [ ] wipe',
        ],
        [
          'a new task',
          () => {
            app.addTask({ id: 'id901', title: 'Rest' });
            app.setRootOrder([idOf('Paint wall'), 'id901', idOf('Call Anna')]);
          },
          '- [ ] Call Anna',
          '- [ ] Rest\n- [ ] Call Anna',
        ],
        ['a deleted subtask', () => app.removeTask(idOf('dust')), '    - [ ] dust\n', ''],
      ])('gets %s from the app without any other change', async (_, change, from, to) => {
        await sync(ROOMS);

        await changeApp(change);

        expect(readFile()).toBe(ROOMS.replace(from, to));
      });

      it.each([['buy brush'], ['buy paint|buy brush']])(
        'is read the same without the subtasks above it (%s)',
        async (removed) => {
          await sync(ROOMS);
          await changeApp(() =>
            app.setTask(idOf('Paint wall'), { notes: '- blue\n  - light\n- red' }),
          );
          const isKept = (text: string): boolean => !text.match(removed);
          const readTasks = (): unknown[] =>
            app.getTasks().map(({ title, notes, parentId }) => [title, notes, parentId]);
          const tasks = readTasks().filter((task) => isKept(String(task)));
          const file = app.file.split('\n').filter(isKept).join('\n');

          await sync(file);

          expect(readTasks()).toEqual(tasks);
          expect(app.file).toBe(file);
        },
      );

      it('keeps a task whose row is marked with another sign', async () => {
        await sync(ROOMS);
        const tasks = app.getTasks();

        await sync(app.file.replace(/- \[ \] (<.*> mop)/, '- [-] $1'));

        expect(app.getTasks()).toEqual(tasks);
        expect(readFile()).toBe(ROOMS);
      });

      it('keeps text directly below a row in the notes of that row', async () => {
        const file = lines('- [ ] Paint wall', '- House', '  - [ ] mop', '  twice');

        await sync(file);

        expect(readFile()).toBe(file);
        expect(app.find('mop')!.notes).toBe('twice');
        const tasks = app.getTasks();

        await sync(app.file.replace(/- \[ \] (<.*> mop)/, '- [-] $1'));

        expect(app.getTasks()).toEqual(tasks);
      });

      it('has no tasks that are missed below a heading after it', async () => {
        const file = lines('- House', '  - [ ] mop', '', '## Garden', '    - [ ] water');

        await sync(file);

        expect(readFile()).toBe(file);
        expect(app.getTasks().map(({ title }) => title)).toEqual(['mop', 'water']);
      });

      it('has no tasks that are missed above the first task', async () => {
        const file = lines(
          '- House',
          '  - Kitchen',
          '    - [ ] mop',
          '- Garden',
          '  - [ ] water',
          '- [ ] Call Anna',
          '  - [ ] find number',
        );

        await sync(file);

        expect(readFile()).toBe(file);
        expect(app.getTasks().map(({ title }) => title)).toEqual([
          'mop',
          'water',
          'Call Anna',
          'find number',
        ]);
        expect(app.find('find number', 'Call Anna')).toBeDefined();
      });

      it.each<[string, string, string | undefined]>([
        ['below a task', '- [ ] Paint wall\n', 'Paint wall'],
        ['above the first task', '', undefined],
      ])(
        'keeps the tasks of an item %s that becomes a checkbox',
        async (_, above, parent) => {
          const file = lines(
            `${above}- House`,
            '  - Kitchen',
            '    - [ ] mop',
            '    - [ ] dust',
            '- [ ] Call Anna',
          );
          const newFile = file.replace('- Kitchen', '- [ ] Kitchen');
          await sync(file);
          const tasks = app.getTasks().map(({ id }) => id);

          await sync(app.file.replace('- Kitchen', '- [ ] Kitchen'));

          expect(readFile()).toBe(newFile);
          expect(app.getTasks().every(({ notes }) => !notes)).toBe(true);
          expect(app.getTasks()).toHaveLength(tasks.length + 1);
          ['Kitchen', 'mop', 'dust'].forEach((title) =>
            expect(app.find(title, parent)).toBeDefined(),
          );
          expect(tasks).toEqual(expect.arrayContaining(['mop', 'dust'].map(idOf)));

          await changeApp(() => app.setTask(idOf('Kitchen'), { notes: 'blue' }));
          const fileWithNotes = readFile();
          await changeApp(() => app.removeTask(idOf('mop')));
          expect(readFile()).toBe(fileWithNotes.replace('    - [ ] mop\n', ''));
        },
      );
    });

    describe('below a task with a checklist in its notes', () => {
      const addChecklist = (): void => app.setTask(idOf('A'), { notes: '- [ ] item' });

      it.each(['  ', '    ', '\t'])(
        'imports the tasks if the list replaces the checklist (indent %j)',
        async (indent) => {
          const file = lines('- [ ] A', '- Home', `${indent}- [ ] mop`, '- [ ] B');
          await sync(lines('- [ ] A', '- [ ] B'));
          await changeApp(addChecklist);

          await sync(app.file.replace('    - [ ] item', `- Home\n${indent}- [ ] mop`));
          expect(readFile()).toBe(file);
          expect(app.find('mop', 'A')).toBeDefined();

          await changeApp(() => app.setTask(idOf('B'), { isDone: true }));
          expect(readFile()).toBe(file.replace('- [ ] B', '- [x] B'));
        },
      );

      it.each(['  ', '    ', '\t'])(
        'gets the checklist without any other change (indent %j)',
        async (indent) => {
          const file = lines('- [ ] A', '- Home', `${indent}- [ ] mop`, '- [ ] B');
          await sync(file);

          await changeApp(() =>
            app.setTask(idOf('A'), { notes: 'list\n- [ ] item\n  - [ ] part' }),
          );

          const deep = indent + indent;
          const notes = lines(
            `${indent}list`,
            `${deep}- [ ] item`,
            `${deep}  - [ ] part`,
          );
          expect(readFile()).toBe(file.replace('A', `A\n${notes}`));
        },
      );

      it('imports the tasks if the list is added below the checklist', async () => {
        await sync(lines('- [ ] A', '- [ ] B'));
        await changeApp(addChecklist);

        await sync(app.file.replace(/(item\n)/, '$1\n- Home\n    - [ ] mop\n'));
        expect(app.find('A')!.notes).toBe('- [ ] item');
        expect(app.find('mop', 'A')).toBeDefined();

        await changeApp(() => app.setTask(idOf('A'), { notes: 'text' }));
        expect(readFile()).toBe(
          lines('- [ ] A', '    text', '', '- Home', '    - [ ] mop', '- [ ] B'),
        );
      });

      it('imports a task that is added below a heading above it', async () => {
        await sync(lines('- [ ] A', '- [ ] B'));
        await changeApp(addChecklist);

        await sync(lines('## Home', '    - [ ] mop', app.file));
        expect(app.find('mop')).toBeDefined();

        await changeApp(() => app.setTask(idOf('A'), { notes: 'text' }));
        expect(readFile()).toBe(
          lines('## Home', '    - [ ] mop', '- [ ] A', '    text', '- [ ] B'),
        );
      });

      it('stays when it is no task and the checklist is replaced', async () => {
        await sync(lines('- [ ] A', '- Garden', '  - [ ] water'));
        await changeApp(addChecklist);
        await sync(lines('## Sample', '    - [ ] code', app.file));
        expect(app.find('code')).toBeUndefined();

        await changeApp(() => app.setTask(idOf('A'), { notes: 'text' }));

        expect(readFile()).toBe(
          lines(
            '## Sample',
            '    - [ ] code',
            '- [ ] A',
            '  text',
            '- Garden',
            '  - [ ] water',
          ),
        );
      });

      it('removes the row of a deleted task', async () => {
        await sync(lines('- [ ] A', '- Home', '    - [ ] mop'));

        await changeApp(() => {
          addChecklist();
          app.removeTask(idOf('mop'));
        });

        expect(readFile()).toBe(lines('- [ ] A', '        - [ ] item', '- Home'));
      });
    });
  });

  describe('in a file that the user formats differently than the app', () => {
    it('leaves the rows and notes of unchanged tasks alone', async () => {
      await sync(lines('- [ ] A', '- [ ] B'));
      const file = app.file.replace(/- \[ \] (<.*>) A/, '- [X]   $1  A\n\n  note\n');

      await sync(file);
      expect(app.find('A')).toMatchObject({ isDone: true, notes: 'note' });
      await changeApp(() => app.setTask(idOf('B'), { isDone: true }));

      expect(app.file).toBe(file.replace(/- \[ \] (<.*>) B/, '- [x] $1 B'));
    });

    it('keeps the indentation of a row that changes', async () => {
      const file = lines('- [ ] A', '  - [ ] A1', '- [ ] B', '   - [ ] B1', '     note');
      await sync(file);

      await changeApp(() => app.setTask(idOf('B1'), { isDone: true }));

      expect(readFile()).toBe(file.replace('- [ ] B1', '- [x] B1'));
    });

    it('leaves the other rows alone when it has to rewrite an unknown checkbox', async () => {
      await sync(lines('- [ ] A', '- [ ] B'));
      const rowOfB = `- [X]   <!--${idOf('B')}-->  B`;

      await sync(lines(`- [-] <!--${idOf('A')}--> A`, '  typed', rowOfB));

      expect(app.file.split('\n')).toContain(rowOfB);
    });

    it('leaves the other rows alone when notes cannot be written without an error', async () => {
      await sync(lines('- [ ] A', '- House', '  - [ ] mop', '- [ ] B'));
      const rowOfB = `- [X]   <!--${idOf('B')}-->  B`;
      await sync(app.file.replace(/.* B$/, rowOfB));

      // In the user's own list, a row with an ID is always read as a task
      app.setTask(idOf('mop'), { notes: '- [ ] <!--copied--> row' });
      await app.exportFile();

      expect(app.file.split('\n')).toContain(rowOfB);
    });

    it('changes no other task when one is marked with another sign', async () => {
      await sync(
        lines('- [ ] A', '  - [ ] A1', '- [ ] B', '    - [ ] B1', '    - [ ] B2'),
      );
      const [tasks, file] = [app.getTasks(), app.file];

      await sync(file.replace(/- \[ \] (<.*> B)$/m, '- [-] $1'));

      expect(app.getTasks()).toEqual(tasks);
      expect(app.file).toBe(file);
    });

    it('adds tasks next to one that is marked with another sign', async () => {
      const file = lines('- [ ] A', '', 'Text', '', '- [ ] B', '  note');
      await sync(file);
      app.file = app.file.replace(/- \[ \] (<.*> A)/, '- [-] $1');
      await app.importFile();

      await changeApp(() => {
        app.addTask({ id: 'id901', title: 'First' });
        app.setRootOrder(['id901', idOf('A'), idOf('B')]);
        app.addTask({ id: 'id902', title: 'Last', parentId: idOf('B') });
      });

      expect(readFile()).toBe(lines('- [ ] First', file, '  - [ ] Last'));
    });

    it('indents a new row like the other tasks and not like those in a list', async () => {
      const file = lines(
        '- House',
        '   - [ ] mop',
        '- [ ] A',
        '- Garden',
        '   - [ ] water',
        '- [ ] B',
        '    - [ ] B1',
        '- [ ] C',
      );
      await sync(file);

      await changeApp(() => {
        app.addTask({ id: 'id901', title: 'New sub', parentId: idOf('C') });
        app.addTask({ id: 'id902', title: 'New' });
      });

      expect(readFile()).toBe(lines(file, '    - [ ] New sub', '- [ ] New'));
    });

    it('puts a task in a list below the task above, even if that is indented', async () => {
      const file = lines(
        '- [ ] A',
        '  - [ ] A1',
        '  - [ ] A2',
        '- [ ] B',
        ' - [ ] C',
        '- House',
        '  - [ ] mop',
      );
      await sync(file);
      expect(readFile()).toBe(file);
      expect(app.find('mop', 'C')).toBeDefined();
      expect(app.find('C')!.parentId).toBeUndefined();
    });

    it('makes no subtask of a task below a heading if all tasks are indented', async () => {
      const file = lines(
        '## Garden',
        '',
        '  - [ ] Mow lawn',
        '    - [ ] edges',
        '    - [ ] corners',
        '    - [ ] paths',
        '',
        '## Kitchen',
        '',
        '  - [ ] Paint wall',
      );
      await sync(file);
      expect(readFile()).toBe(file);
      expect(app.find('Paint wall')!.parentId).toBeUndefined();
    });

    it('keeps the tasks if the rows left without a subtask would be read wrongly', async () => {
      await sync(
        lines(
          '- [ ] A',
          '      - [ ] A1',
          ' - [ ] B',
          '    - [ ] C',
          '',
          '- House',
          '    - [ ] mop',
          '',
          '- [ ] D',
        ),
      );

      await changeApp(() => app.removeTask(idOf('A1')));

      expect(readFile()).toBe(
        lines(
          '- [ ] A',
          '- [ ] B',
          '- [ ] C',
          '',
          '- House',
          '      - [ ] mop',
          '',
          '- [ ] D',
        ),
      );
    });

    it.each(['B', 'New title'])(
      'moves a task above one that is indented less than a subtask (%s)',
      async (title) => {
        const file = lines('- [ ] A', '    - [ ] A1', '    - [ ] A2', '  - [ ] B');
        await sync(lines(file, '- [ ] C'));

        await changeApp(() => {
          app.setRootOrder(['A', 'C', 'B'].map(idOf));
          app.setTask(idOf('B'), { title });
        });

        expect(readFile()).toBe(file.replace('  - [ ] B', `- [ ] C\n  - [ ] ${title}`));
      },
    );

    describe('with a task that is indented less than a subtask above a list', () => {
      const FILE = ['- [ ] B', '    - [ ] C', '- House', '        - [ ] mop'];

      it('changes no other row when one changes', async () => {
        await sync(lines(...FILE));

        await changeApp(() => app.setTask(idOf('B'), { title: 'New title' }));

        expect(readFile()).toBe(lines(...FILE).replace('B', 'New title'));
      });

      it('does not take it for a checkbox in the notes of the task above it', async () => {
        await sync(lines('- [ ] A', '        - [ ] A1', '        - [ ] A2', ...FILE));
        await changeApp(() => app.setTask(idOf('B'), { notes: '- [ ] item' }));

        ['A1', 'A2'].forEach((title) => app.removeTask(idOf(title)));
        await app.exportFile();
        await sync(app.file);

        expect(app.find('C')).toBeDefined();
        expect(app.find('B')!.notes).toBe('- [ ] item');
      });
    });

    it('keeps a task that is indented as deep as the checklist in the notes above it', async () => {
      await sync(lines('- [ ] A', '- [ ] B'));
      await changeApp(() => app.setTask(idOf('A'), { notes: '- [ ] item' }));

      await sync(app.file.replace(/^(?=- .* B$)/m, '    '));

      expect(app.find('B')?.parentId).toBe(idOf('A'));
      expect(app.find('A')!.notes).toBe('- [ ] item');
    });

    it('changes no other row for a new subtask if those are indented by a space', async () => {
      const file = lines('- [ ] A', ' - [ ] A1', ' - [ ] A2', '- [ ] B');
      await sync(file);

      await changeApp(() =>
        app.addTask({ id: 'id901', title: 'New', parentId: idOf('B') }),
      );

      expect(readFile()).toBe(`${file}\n - [ ] New`);
    });

    it('writes a checklist deep enough in a file with a subtask indented by a space', async () => {
      const file = lines(
        '- [ ] A',
        '',
        '## Garden',
        ' - [ ] A1',
        '',
        '## House',
        '- [ ] B',
      );
      await sync(file);

      await changeApp(() => app.setTask(idOf('B'), { notes: '- [ ] item' }));

      const newFile = file.replace(' - [ ] A1', '  - [ ] A1');
      expect(readFile()).toBe(`${newFile}\n    - [ ] item`);
    });

    it('indents a new subtask like the others if those would be read wrongly', async () => {
      await sync(lines('- [ ] A', '      - [ ] A1'));
      await sync(app.file.replace(/ A\n/, '$&        - [ ] New\n'));
      expect(readFile()).toBe(lines('- [ ] A', '      - [ ] New', '      - [ ] A1'));
    });

    it('also does that while a task in the app has no title yet', async () => {
      await sync(lines('- [ ] A', '      - [ ] A1'));
      await changeApp(() => app.addTask({ id: 'new', title: '' }));

      await sync(app.file.replace(/ A\n/, '$&        - [ ] New\n'));

      expect(readFile()).toContain('\n      - [ ] New\n      - [ ] A1\n');
    });

    it('adds a checklist to a task in a list that is indented less than subtasks', async () => {
      const file = lines('- House', '  - [ ] mop', '- [ ] A', '    - [ ] A1');
      await sync(file);

      await changeApp(() => app.setTask(idOf('mop'), { notes: '- [ ] item' }));

      expect(readFile()).toBe(file.replace('mop', 'mop\n        - [ ] item'));
    });

    it.each([
      ['tabs', '\t'],
      ['four spaces', '    '],
    ])('indents new lines with %s as well', async (_, indent) => {
      await sync(lines('- [ ] A', `${indent}- [ ] Sub`, '', '## Text', '', '- [ ] B'));

      await changeApp(() => {
        app.setTask(idOf('A'), { notes: 'note' });
        app.addTask({ id: 'id901', title: 'New', parentId: idOf('B'), notes: 'text' });
      });

      expect(readFile()).toBe(
        lines(
          '- [ ] A',
          `${indent}note`,
          `${indent}- [ ] Sub`,
          '',
          '## Text',
          '',
          '- [ ] B',
          `${indent}- [ ] New`,
          `${indent}${indent}text`,
        ),
      );
    });

    it('keeps a deeper task when the list item above it becomes a heading', async () => {
      await sync(lines('- House', '    - [ ] mop', '- [ ] A', '  - [ ] A1'));

      await sync(app.file.replace('- House', '## House'));

      expect(app.find('mop')).toBeDefined();
    });

    it('leaves a row alone that is indented deeper above the first task', async () => {
      const file = lines('## Head', '    - [ ] mop', '- [ ] A', '- Home', '  - [ ] dust');

      await sync(file);

      expect(readFile()).toBe(file);
      expect(app.find('mop')).toBeDefined();
    });

    it.each([
      ['tabs', '\t', '\n', ''],
      ['four spaces', '    ', '\n', ''],
      ['Windows line endings', '    ', '\r\n', ''],
      ['an indented first line', '    ', '\n', ' '],
    ])(
      'leaves notes with %s alone when the last subtask goes',
      async (_, indent, end, start) => {
        await sync(['- [ ] A', '- [ ] B', `${indent}- [ ] Sub`].join(end));
        const notes = `${start}- buy\n  - pot\n\n- [ ] item\n  - [ ] part`;
        await changeApp(() => app.setTask(idOf('A'), { notes }));
        const file = readFile();

        await changeApp(() => app.removeTask(idOf('Sub')));

        expect(readFile()).toBe(file.replace(`${end}${indent}- [ ] Sub`, ''));
      },
    );

    it('does not repeat a checklist whose task is deleted in the file', async () => {
      await sync(lines('# House', '    - [ ] mop', '    - [ ] dust', '    - [ ] iron'));
      await changeApp(() => app.setTask(idOf('mop'), { notes: '- [ ] item' }));
      await changeApp(() =>
        app.addTask({ id: 'sub', title: 'Sub', parentId: idOf('mop') }),
      );
      const file = app.file.replace(/.* mop\n/, '');

      await sync(file);

      expect(app.file).toBe(file);
    });

    it('leaves a checklist in the notes of a task in a list alone when another task goes', async () => {
      await sync(
        lines(
          '- House',
          '\t- [ ] A',
          '- Garden',
          '\t- Lawn',
          '\t\t- [ ] mow',
          '\t\t- [ ] B',
        ),
      );
      await changeApp(() => app.setTask(idOf('B'), { notes: '- [ ] item' }));
      const file = readFile();

      await changeApp(() => app.removeTask(idOf('mow')));

      expect(readFile()).toBe(file.replace('\t\t- [ ] mow\n', ''));
    });

    it('leaves the notes of a task in a list alone when a deeper task goes', async () => {
      const list = ['- House', '\t- [ ] mop', '\t- Kitchen', '\t\t- [ ] dust'];
      await sync(lines('- [ ] A', ...list, '\t\t- [ ] wash'));
      await changeApp(() => app.setTask(idOf('mop'), { notes: 'one\n\ttwo' }));
      const file = readFile();

      await changeApp(() => app.removeTask(idOf('wash')));

      expect(readFile()).toBe(file.replace('\n\t\t- [ ] wash', ''));
    });

    it.each([
      ['an item', '- b'],
      ['a checkbox', '- [ ] b'],
    ])('takes over that %s of the notes is nested in the file', async (_, item) => {
      await sync('- [ ] A');
      await changeApp(() => app.setTask(idOf('A'), { notes: `- a\n${item}` }));

      await sync(app.file.replace(item, `  ${item}`));

      expect(app.find('A')!.notes).toBe(`- a\n  ${item}`);
    });

    it('keeps the indentation when the only subtask moves to another task', async () => {
      await sync(lines('- [ ] A', '    - [ ] Sub', '- [ ] B', '    note'));

      await changeApp(() => app.moveTask(idOf('Sub'), idOf('B')));

      expect(readFile()).toBe(lines('- [ ] A', '- [ ] B', '    note', '    - [ ] Sub'));
    });

    it('adds notes below a row that is indented with a tab in a two-space file', async () => {
      const file = lines('- [ ] A', '  - [ ] A1', '- House', '\t- [ ] mop', '- [ ] B');
      await sync(file);

      await changeApp(() => app.setTask(idOf('mop'), { notes: 'text\n- [ ] item' }));

      expect(readFile()).toBe(file.replace('mop', 'mop\n\t  text\n\t  - [ ] item'));
    });

    it('keeps notes nested by tabs in a file with a task in a list', async () => {
      const list = ['- House', '\t- [ ] mop'];
      const file = lines('- [ ] A', '\t- buy', '\t\t- pot', ...list, '- [ ] B');
      await sync(file);
      expect(app.find('A')!.notes).toBe('- buy\n\t- pot');

      await changeApp(() => app.setTask(idOf('B'), { isDone: true }));

      expect(readFile()).toBe(file.replace('- [ ] B', '- [x] B'));
    });

    it('leaves the notes of other tasks alone when a checklist is replaced', async () => {
      const file = lines('- [ ] A', '\tnote', '- [ ] B');
      await sync(file);

      await changeApp(() => app.setTask(idOf('B'), { notes: '- [ ] item' }));
      expect(readFile()).toBe(lines(file, '    - [ ] item'));

      await changeApp(() => app.setTask(idOf('B'), { notes: 'text' }));
      expect(readFile()).toBe(lines(file, '  text'));
    });

    it('moves notes from below the subtasks only when they change', async () => {
      const file = lines(
        '- [ ] A',
        '  - [ ] Sub',
        '  note',
        '',
        '## Text',
        '',
        '- [ ] B',
      );
      await sync(file);

      await changeApp(() => {
        app.setTask(idOf('B'), { isDone: true });
        app.setTask(idOf('A'), { notes: 'note\n' });
      });
      expect(readFile()).toBe(file.replace('- [ ] B', '- [x] B'));

      await changeApp(() => app.setTask(idOf('A'), { notes: 'new' }));
      expect(readFile()).toBe(
        lines('- [ ] A', '  new', '  - [ ] Sub', '', '## Text', '', '- [x] B'),
      );
    });

    it('adds rows around notes that are below the subtasks', async () => {
      await sync(lines('- [ ] A', '  - [ ] Sub', '  note', '', '## Text', '', '- [ ] B'));

      await changeApp(() => {
        app.addTask({ id: 'id901', title: 'First', parentId: idOf('A') });
        app.setTask(idOf('A'), { subTaskIds: ['id901', idOf('Sub')] });
        app.addTask({ id: 'id902', title: 'Next' });
        app.setRootOrder([idOf('A'), 'id902', idOf('B')]);
      });

      expect(readFile()).toBe(
        lines(
          '- [ ] A',
          '  - [ ] First',
          '  - [ ] Sub',
          '  note',
          '- [ ] Next',
          '',
          '## Text',
          '',
          '- [ ] B',
        ),
      );
    });

    it('keeps Windows line endings', async () => {
      const file = lines('- [ ] A', '', '## Text', '', '- [ ] B', '').replace(
        /\n/g,
        '\r\n',
      );
      await sync(file);

      await changeApp(() => app.setTask(idOf('A'), { isDone: true }));

      expect(readFile()).toBe(file.replace('- [ ] A', '- [x] A'));
    });

    it('shows a subtask that is indented too deeply where the app has it', async () => {
      await sync(lines('- [ ] A', '   - [ ] A1', '     - [ ] Deep', '   - [ ] A2'));

      expect(app.find('Deep')!.parentId).toBeFalsy();
      expect(readFile()).toBe(
        lines('- [ ] A', '   - [ ] A1', '   - [ ] A2', '- [ ] Deep'),
      );
    });
  });
});
