import { PluginHooks, Task } from '@super-productivity/plugin-api';
import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';
import {
  ensureDirectoryExists,
  getFileStats,
  readTasksFile,
  writeTasksFile,
} from '../helper/file-utils';
import { SYNC_DEBOUNCE_MS, SYNC_DEBOUNCE_MS_MD_TO_SP } from '../config.const';
import { startFileWatcher } from './file-watcher';
import { initSyncManager } from './sync-manager';

jest.mock('../helper/file-utils');
jest.mock('./file-watcher');
jest.mock('../../shared/logger', () => ({ log: { debug: jest.fn(), error: jest.fn() } }));

// Longer than any wait after a change in the app
const SYNC_WAIT_MS = 2000;

describe('Changes in the app and in the file', () => {
  const createApp = createAppSimulator();
  let app: AppSimulator;
  let hooks: Map<string, () => void>;
  let onFileChange: () => void;

  const config = { filePath: '/test/tasks.md', projectId: 'project1' };
  const lines = (...rows: string[]): string => rows.join('\n');
  const row = (title: string, parentTitle?: string): string =>
    `- [ ] <!--${app.find(title, parentTitle)!.id}--> ${title}`;
  const rowsOf = (text: string): string => text.replace(/<!--id\d+--> /g, '');

  const start = async (): Promise<void> => {
    initSyncManager(config);
    await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS + 1);
  };
  const startWith = async (...rows: string[]): Promise<void> => {
    app.file = lines(...rows);
    await start();
    jest.mocked(writeTasksFile).mockClear();
  };
  /** The user saves the file; the plugin waits, as the app isn't focused. */
  const editFile = (edit: (file: string) => string): void => {
    app.file = edit(app.file);
    onFileChange();
  };
  const syncFile = async (edit: (file: string) => string): Promise<void> => {
    editFile(edit);
    await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS_MD_TO_SP + 1);
  };
  const editWhileClosed = async (edit: (file: string) => string): Promise<void> => {
    app.file = edit(app.file);
    await start();
  };
  const waysToEdit = [
    ['while the app is running', syncFile],
    ['while the app was closed', editWhileClosed],
  ] as const;
  /** The app reports each change of its tasks and projects, wherever it comes from. */
  const reportChange = (): void => hooks.get('dataChanged')?.();
  const syncApp = async (): Promise<void> => {
    reportChange();
    await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS + 1);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    app = createApp();
    hooks = new Map();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.mocked(writeTasksFile).mockClear();
    jest.mocked(getFileStats).mockResolvedValue({ mtime: new Date(0) });
    jest.mocked(startFileWatcher).mockImplementation((_path, onChange) => {
      onFileChange = onChange;
    });
    Object.assign(PluginAPI, {
      registerHook: (hook: string, handler: () => void) => hooks.set(hook, handler),
      showSnack: jest.fn(),
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('the app changed without the plugin noticing', () => {
    it('keeps a task from another device when the file is imported', async () => {
      await startWith('- [ ] A', '- [ ] B');
      app.addTask({ id: 'id901', title: 'Remote', notes: 'text' });
      app.addTask({ id: 'id902', title: 'Remote sub', parentId: app.find('A')!.id });

      await syncFile((file) => file.replace('> B', '> B edited'));

      expect(rowsOf(app.file)).toBe(
        lines(
          '- [ ] A',
          '  - [ ] Remote sub',
          '- [ ] B edited',
          '- [ ] Remote',
          '  text',
        ),
      );
      expect(app.getTasks()).toHaveLength(4);
      expect(app.find('Remote sub', 'A')!.id).toBe('id902');
    });

    it('keeps edits, order and structure from another device', async () => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C', '  - [ ] Sub', '- [ ] D');
      const [a, b, c, d, sub] = ['A', 'B', 'C', 'D', 'Sub'].map((t) => app.find(t)!.id);
      app.setTask(a, { title: 'A2', isDone: true, notes: 'new' });
      app.moveTask(sub, null);
      app.moveTask(b, c);
      app.setRootOrder([d, sub, c, a]);

      await syncFile((file) => file.replace('> D', '> D edited'));

      const expected = lines(
        '- [ ] D edited',
        '- [ ] Sub',
        '- [ ] C',
        '  - [ ] B',
        '- [x] A2',
        '  new',
      );
      expect(rowsOf(app.file)).toBe(expected);
      expect(app.getProject().taskIds).toEqual([d, sub, c, a]);
    });

    it('does not create a task again that was archived or deleted', async () => {
      await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub', '- [ ] C');
      app.removeTask(app.find('B')!.id);

      await syncFile((file) => file.replace('> C', '> C edited'));

      expect(rowsOf(app.file)).toBe(lines('- [ ] A', '- [ ] C edited'));
      expect(app.getTasks()).toHaveLength(2);
    });

    it('keeps rows edited or added below a task that was deleted', async () => {
      await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub', '- [ ] C');
      app.removeTask(app.find('B')!.id);

      await syncFile((file) =>
        file.replace('> Sub', '> Sub edited').replace('- [ ] <!--id4', '  - [ ] New\n$&'),
      );

      expect(app.getTasks().map((task) => task.title)).toEqual(
        expect.arrayContaining(['A', 'Sub edited', 'New', 'C']),
      );
      expect(app.file).toContain('Sub edited');
      expect(app.file).toContain('New');
    });

    it.each(['- [ ] A', '- [ ] <!--altid--> A'])(
      'keeps a subtask deleted when its parent %s is matched by title',
      async (parent) => {
        await startWith('- [ ] A', '  - [ ] Sub', '    note', '- [ ] B');
        app.removeTask(app.find('Sub')!.id);

        await syncFile((file) => file.replace(row('A'), parent));

        expect(app.file).not.toContain('Sub');
        expect(app.getTasks().map((task) => task.title)).toEqual(['A', 'B']);
        expect(app.find('Sub')).toBeUndefined();
      },
    );

    it.each([
      ['under another parent', '  '],
      ['to the top level', ''],
    ])('keeps a row moved %s when its old parent was deleted', async (_move, indent) => {
      await startWith('- [ ] A', '  - [ ] Sub', '    note', '- [ ] B');
      const moved = lines(`${indent}${row('Sub')}`, `${indent}  note`);
      const file = lines(row('A'), row('B'), moved);
      app.removeTask(app.find('A')!.id);

      await syncFile(() => file);

      expect(app.find('Sub')?.notes).toBe('note');
      expect(app.find('Sub')?.parentId ?? null).toBe(indent ? app.find('B')!.id : null);
      expect(rowsOf(app.file)).toBe(rowsOf(lines(row('B'), moved)));
    });

    it('writes them into the file on their own', async () => {
      await startWith('- [ ] A', '- [ ] B');
      app.addTask({ id: 'id901', title: 'Remote' });
      app.removeTask(app.find('A')!.id);

      await syncApp();

      expect(rowsOf(app.file)).toBe(lines('- [ ] B', '- [ ] Remote'));
    });

    it('writes them into the file on the next start', async () => {
      await startWith('- [ ] A', '- [ ] B');
      app.addTask({ id: 'id901', title: 'Remote' });
      app.removeTask(app.find('A')!.id);

      await start();

      expect(rowsOf(app.file)).toBe(lines('- [ ] B', '- [ ] Remote'));
      expect(app.getTasks()).toHaveLength(2);
    });
  });

  describe('both sides changed', () => {
    it('keeps a different field of the same task from each side', async () => {
      await startWith('- [ ] A', '  note');
      app.setTask(app.find('A')!.id, { isDone: true, notes: 'note\nfrom the app' });

      await syncFile((file) => file.replace('> A', '> A edited'));

      expect(rowsOf(app.file)).toBe(lines('- [x] A edited', '  note', '  from the app'));
      expect(app.getTasks()).toMatchObject([
        { title: 'A edited', isDone: true, notes: 'note\nfrom the app' },
      ]);
    });

    it('keeps new tasks and the order of both sides', async () => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C');
      const [a, b, c] = ['A', 'B', 'C'].map((title) => app.find(title)!.id);
      app.addTask({ id: 'id901', title: 'Remote' });
      app.setRootOrder([a, 'id901', b, c]);

      await syncFile(() => lines(row('C'), row('A'), '- [ ] New', row('B')));

      expect(rowsOf(app.file)).toBe(
        lines('- [ ] C', '- [ ] A', '- [ ] Remote', '- [ ] New', '- [ ] B'),
      );
    });

    it('deletes a task whose row was removed, but not if the app changed it', async () => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C');
      app.setTask(app.find('B')!.id, { notes: 'important' });

      await syncFile(() => row('C'));

      expect(rowsOf(app.file)).toBe(lines('- [ ] B', '  important', '- [ ] C'));
      expect(app.getTasks()).toHaveLength(2);
    });

    it('keeps the notes of two new tasks with the same title', async () => {
      await startWith('- [ ] A');
      app.addTask({ id: 'id901', title: 'Call', notes: 'office number' });

      await syncFile((file) => file + '\n- [ ] Call\n  mobile number');

      expect(app.getTasks()).toHaveLength(3);
      expect(app.file).toContain('office number');
      expect(app.file).toContain('mobile number');
      const file = app.file;
      await syncApp();
      await start();
      expect(app.file).toBe(file);
      expect(app.getTasks()).toHaveLength(3);
    });

    it('takes a new task with the same title and notes on both sides for one', async () => {
      await startWith('- [ ] A');
      app.addTask({ id: 'id901', title: 'Call', notes: 'number' });

      await syncFile((file) => file + '\n- [ ] Call\n  number');

      expect(app.getTasks()).toHaveLength(2);
    });

    it('nests no deeper than two levels', async () => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C');
      app.moveTask(app.find('B')!.id, app.find('A')!.id);

      await syncFile(() => lines(row('C'), `  ${row('A')}`, row('B')));

      expect(app.getTasks()).toHaveLength(3);
      expect(app.file.match(/^ {2}- /gm)?.length).toBeGreaterThan(0);
      expect(app.file).not.toMatch(/^ {4}/m);
    });
  });

  describe('a task is moved below a new row', () => {
    const structured = lines('- [ ] Group', '  - [ ] A', '- [ ] B');
    const group = (file: string): string => file.replace(/^(.*A)$/m, '- [ ] Group\n  $1');

    it('keeps the new structure', async () => {
      await startWith('- [ ] A', '- [ ] B');

      await syncFile(group);

      expect(rowsOf(app.file)).toBe(structured);
      expect(app.find('A', 'Group')).toBeDefined();
      expect(app.getTasks()).toHaveLength(3);
    });

    it('keeps the new structure when it was edited while the app was closed', async () => {
      await startWith('- [ ] A', '- [ ] B');

      app.file = group(app.file);
      await start();
      await syncApp();

      expect(rowsOf(app.file)).toBe(structured);
      expect(app.find('A', 'Group')).toBeDefined();
      expect(app.getTasks()).toHaveLength(3);
    });
  });

  describe('timing', () => {
    it('does not overwrite a file edit that waits for its import', async () => {
      await startWith('- [ ] A', '- [ ] B');
      editFile((file) => `${file}\n- [ ] Typed`);
      app.setTask(app.find('A')!.id, { title: 'A renamed' });

      hooks.get(PluginHooks.DATA_CHANGED)!();
      await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS_MD_TO_SP + 1);

      expect(rowsOf(app.file)).toBe(lines('- [ ] A renamed', '- [ ] B', '- [ ] Typed'));
      expect(app.getTasks()).toHaveLength(3);
    });

    it('writes an app change made right after an import a little later', async () => {
      await startWith('- [ ] A');
      await syncFile((file) => file.replace('> A', '> A edited'));
      app.setTask(app.find('A edited')!.id, { isDone: true });

      hooks.get(PluginHooks.DATA_CHANGED)!();
      await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS + 1);

      expect(rowsOf(app.file)).toBe('- [x] A edited');
    });

    it('writes an app change made while a sync runs', async () => {
      await startWith('- [ ] A');
      const batchUpdate = PluginAPI.batchUpdateForProject;
      PluginAPI.batchUpdateForProject = jest.fn(async (request) => {
        const result = await batchUpdate(request);
        app.addTask({ id: 'id901', title: 'Remote' });
        reportChange();
        return result;
      });

      await syncFile((file) => file.replace('> A', '> A edited'));
      await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS + 1);

      expect(rowsOf(app.file)).toBe(lines('- [ ] A edited', '- [ ] Remote'));
      expect(app.getTasks()).toHaveLength(2);
    });

    it('imports a file edit made while the app change is written', async () => {
      await startWith('- [ ] A');
      const write = jest.mocked(writeTasksFile).getMockImplementation()!;
      jest.mocked(writeTasksFile).mockImplementationOnce(async (path, content) => {
        await write(path, content);
        app.file += '\n- [ ] Typed';
      });
      app.setTask(app.find('A')!.id, { title: 'A renamed' });

      await syncApp();

      expect(rowsOf(app.file)).toBe(lines('- [ ] A renamed', '- [ ] Typed'));
      expect(app.find('Typed')).toBeDefined();
    });

    it('leaves the file alone when nothing in it changed', async () => {
      await startWith('# Mine', '', '- [ ] A', '', '- [ ] B', '', 'end');
      const file = app.file;
      const batchCount = app.batchCount;

      await syncApp();
      hooks.get(PluginHooks.DATA_CHANGED)!();
      await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS + 1);
      await start();

      expect(app.file).toBe(file);
      expect(writeTasksFile).not.toHaveBeenCalled();
      expect(app.batchCount).toBe(batchCount);
    });
  });

  describe('without a record of the last sync', () => {
    it('keeps the tasks of a project that is connected to an existing file', async () => {
      app.addTask({ id: 'id903', title: 'Only in the app', notes: 'text' });
      app.addTask({ id: 'id904', title: 'In both', notes: 'app note' });

      await startWith('- [ ] In both', '- [ ] Only in the file');

      expect(app.getTasks()).toHaveLength(3);
      expect(rowsOf(app.file)).toBe(
        lines(
          '- [ ] Only in the app',
          '  text',
          '- [ ] In both',
          '  app note',
          '- [ ] Only in the file',
        ),
      );
      expect(app.find('In both')!.id).toBe('id904');
    });

    it('keeps blank lines in notes that an older version left out of the file', async () => {
      app.addTask({ id: 'id903', title: 'A', notes: 'one\n\ntwo' });

      await startWith('- [ ] <!--id903--> A', '  one', '  two');

      expect(app.find('A')!.notes).toBe('one\n\ntwo');
      expect(app.file).toBe(lines('- [ ] <!--id903--> A', '  one', '', '  two'));
    });

    it('leaves the text between the tasks of the file alone', async () => {
      const file = lines(
        '# House',
        '',
        '- [ ] A',
        '',
        '## Kitchen',
        'Blue.',
        '',
        '- [ ] B',
      );
      app.addTask({ id: 'id901', title: 'In the app', notes: 'text' });

      await startWith(file);
      expect(rowsOf(app.file)).toBe(lines(file, '- [ ] In the app', '  text'));

      app.setTask(app.find('A')!.id, { isDone: true });
      await syncApp();
      await syncFile((content) =>
        content.replace('Blue.', 'Green.').replace('> B', '> C'),
      );

      expect(rowsOf(app.file)).toBe(
        lines(
          '# House',
          '',
          '- [x] A',
          '',
          '## Kitchen',
          'Green.',
          '',
          '- [ ] C',
          '- [ ] In the app',
          '  text',
        ),
      );
      expect(app.getTasks().map(({ title, notes }) => [title, notes || ''])).toEqual([
        ['In the app', 'text'],
        ['A', ''],
        ['C', ''],
      ]);
    });

    it('lets the user move text back that an older version made a note', async () => {
      app.addTask({ id: 'id901', title: 'A', notes: '## Kitchen\nBlue.' });
      app.addTask({ id: 'id902', title: 'B' });
      const indented = lines('  ## Kitchen', '  Blue.');
      const file = lines('- [ ] <!--id901--> A', indented, '- [ ] <!--id902--> B');
      await startWith(file);
      expect(app.file).toBe(file);
      const text = lines('', '## Kitchen', 'Blue.', '');

      await syncFile((content) => content.replace(indented, text));

      expect(app.file).toBe(file.replace(indented, text));
      expect(app.find('A')!.notes).toBe('');
    });

    it('starts over when another file is connected', async () => {
      await startWith('- [ ] A', '- [ ] B');
      app.file = '- [ ] Other';

      initSyncManager({ ...config, filePath: '/test/other.md' });
      await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS + 1);

      expect(app.getTasks()).toHaveLength(3);
      expect(app.file).toContain('Other');
      expect(app.file).toContain('> B');
    });
  });

  describe('the text of the file was replaced', () => {
    const text = lines('# Something else', '', 'One sentence.', '');

    it.each(waysToEdit)(
      'keeps all tasks and puts their rows below the text %s',
      async (_when, edit) => {
        await startWith('# House', '', '- [ ] A', '  note', '- [ ] B', '  - [ ] Sub');
        app.addTask({ id: 'id901', title: 'Remote' });
        await syncApp();
        const rows = app.file.slice(app.file.indexOf('- ['));

        await edit(() => text);

        expect(app.file).toBe(lines(text, rows));
        expect(app.getTasks()).toHaveLength(4);
        await syncFile((file) => file.replace('> A', '> A edited'));
        expect(app.file).toBe(lines(text, rows.replace('> A', '> A edited')));
      },
    );

    it('keeps the tasks when only a checkbox without a title is left', async () => {
      await startWith('- [ ] A', '- [ ] B');

      await syncFile(() => '- [ ] ');

      expect(app.getTasks()).toHaveLength(2);
      expect(rowsOf(app.file)).toContain(lines('- [ ] A', '- [ ] B'));
    });
  });

  describe('rows were removed from the file', () => {
    const titlesOf = (tasks: Task[]): string[] => tasks.map(({ title }) => title);
    const messages = (): unknown[] =>
      jest.mocked(PluginAPI.showSnack).mock.calls.map(([{ msg }]) => msg);

    it('deletes the task with its subtasks so that both can be restored', async () => {
      await startWith('- [ ] A', '- [ ] B', '  note', '  - [ ] Sub', '- [ ] C');
      const { batchCount, file } = app;

      await syncFile(() => lines(row('A'), row('C')));

      expect(titlesOf(app.getTasks())).toEqual(['A', 'C']);
      expect(titlesOf(app.restorable)).toEqual(['B', 'Sub']);
      // One change to sync to other devices, not two
      expect(PluginAPI.deleteTask).toHaveBeenCalledTimes(1);
      expect(app.batchCount).toBe(batchCount);

      app.undoDelete();
      await syncApp();
      expect(app.file).toBe(file);
    });

    it('deletes a subtask while it is one, so that Undo brings it back as one', async () => {
      await startWith('- [ ] A', '  - [ ] Sub 1', '  - [ ] Sub 2', '- [ ] B');
      const { batchCount } = app;

      await syncFile((file) => file.replace(/^.*Sub 1\n/m, ''));

      expect(rowsOf(app.file)).toBe(lines('- [ ] A', '  - [ ] Sub 2', '- [ ] B'));
      expect(app.restorable).toMatchObject([
        { title: 'Sub 1', parentId: app.find('A')!.id },
      ]);
      expect(app.batchCount).toBe(batchCount);
    });

    it('also takes over the other edits', async () => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C', '  - [ ] Sub 1', '  - [ ] Sub 2');

      await syncFile(() =>
        lines(row('C'), `  ${row('Sub 2')} edited`, '  - [ ] New', row('A')),
      );

      const expected = ['- [ ] C', '  - [ ] Sub 2 edited', '  - [ ] New', '- [ ] A'];
      expect(rowsOf(app.file)).toBe(lines(...expected));
      expect(app.getTasks()).toHaveLength(4);
      expect(app.getProject().taskIds).toEqual([app.find('C')!.id, app.find('A')!.id]);
      expect(titlesOf(app.restorable)).toEqual(['B', 'Sub 1']);
    });

    it.each([
      ['to the top level', '- [ ] A\n- [ ] Stays', undefined],
      ['below another task', '- [ ] A\n  - [ ] Stays', 'A'],
      ['below a new task', '- [ ] A\n- [ ] New\n  - [ ] Stays', 'New'],
    ])(
      'keeps a subtask that moved %s when its parent is deleted',
      async (_where, expected, parentTitle) => {
        await startWith('- [ ] A', '- [ ] B', '  - [ ] Stays', '  - [ ] Goes');
        const id = app.find('Stays')!.id;

        await syncFile(() =>
          expected
            .replace('] A', `] <!--${app.find('A')!.id}--> A`)
            .replace('] S', `] <!--${id}--> S`),
        );

        expect(rowsOf(app.file)).toBe(expected);
        expect(app.find('Stays', parentTitle)!.id).toBe(id);
        expect(titlesOf(app.getTasks()).sort()).toEqual(expected.match(/\w+$/gm)!.sort());
        expect(titlesOf(app.restorable)).toEqual(['B', 'Goes']);
      },
    );

    it('leaves the message with which the app offers to undo it', async () => {
      await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub');
      jest.mocked(PluginAPI.showSnack).mockClear();

      await syncFile(() => row('A'));

      // The app only ever shows the last message
      expect(messages()).toEqual([]);
    });

    it.each(waysToEdit)('shows one message for all of them %s', async (_when, edit) => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C', '  - [ ] Sub', '- [ ] D');
      jest.mocked(PluginAPI.showSnack).mockClear();

      await edit(() => row('A'));

      expect(messages()).toEqual([expect.stringMatching(/Deleted 3 tasks.*restore/)]);
    });

    describe('and the app would delete the calendar event or issue of a task as well', () => {
      const link = (title: string, issueType = 'plugin:google-calendar-provider'): void =>
        app.setTask(app.find(title)!.id, { issueId: 'event1', issueType });

      it.each(waysToEdit)('keeps it and adds its rows again %s', async (_when, edit) => {
        await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub', '- [ ] C', '- [ ] D');
        link('B');

        await edit(() => lines(`${row('A')} edited`, row('D')));

        const expected = ['- [ ] A edited', '- [ ] B', '  - [ ] Sub', '- [ ] D'];
        expect(rowsOf(app.file)).toBe(lines(...expected));
        expect(app.getTasks()).toHaveLength(4);
        expect(titlesOf(app.restorable)).toEqual(['C']);
      });

      it('deletes a task whose issue the app leaves alone', async () => {
        await startWith('- [ ] A', '- [ ] Caldav', '- [ ] GitHub', '- [ ] Plainspace');
        link('Caldav', 'CALDAV');
        link('GitHub', 'GITHUB');
        link('Plainspace', 'PLAINSPACE');

        await syncFile(() => row('A'));

        const expected = ['- [ ] A', '- [ ] Caldav', '- [ ] Plainspace'];
        expect(rowsOf(app.file)).toBe(lines(...expected));
        expect(titlesOf(app.restorable)).toEqual(['GitHub']);
      });

      it.each([
        [0, /^Sync\.md: Rows were added again.* linked issue or event.* in the app/],
        // More important than the app's message with the Undo button, which it hides
        [1, /^Sync\.md: Rows were added again/],
        [2, /^Sync\.md: Deleted 2 tasks.* Rows were added again/],
      ])(
        'tells why its row is back if %i other tasks were deleted',
        async (deletedCount, message) => {
          await startWith('- [ ] Event', '- [ ] A', '- [ ] B', '- [ ] C');
          link('Event');
          jest.mocked(PluginAPI.showSnack).mockClear();

          const rows = ['A', 'B', 'C'].map((title) => row(title));
          await syncFile(() => lines(...rows.slice(deletedCount)));

          expect(app.restorable).toHaveLength(deletedCount);
          expect(messages()).toEqual([expect.stringMatching(message)]);
        },
      );

      it('keeps a linked subtask', async () => {
        await startWith('- [ ] A', '  - [ ] Sub 1', '  - [ ] Sub 2');
        link('Sub 1');
        const { file } = app;

        await syncFile(() => row('A'));

        expect(app.file).toBe(file.replace(/\n.*Sub 2/, ''));
        expect(titlesOf(app.restorable)).toEqual(['Sub 2']);
      });

      it('deletes a linked subtask with its parent, which keeps the issue', async () => {
        await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub');
        link('Sub');

        await syncFile(() => row('A'));

        expect(titlesOf(app.getTasks())).toEqual(['A']);
        expect(titlesOf(app.restorable)).toEqual(['B', 'Sub']);
        expect(PluginAPI.deleteTask).toHaveBeenCalledTimes(1);
      });

      it('keeps a linked subtask with a parent that changed in the app', async () => {
        await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub');
        link('Sub');
        app.setTask(app.find('B')!.id, { title: 'B edited' });

        await syncFile(() => row('A'));

        expect(rowsOf(app.file)).toBe(lines('- [ ] A', '- [ ] B edited', '  - [ ] Sub'));
        expect(app.restorable).toEqual([]);
      });

      it('lets a subtask move out of it', async () => {
        await startWith('- [ ] A', '- [ ] B', '  - [ ] Moves', '  - [ ] Stays');
        link('B');

        await syncFile(() => lines(row('A'), row('Moves')));

        const expected = ['- [ ] A', '- [ ] Moves', '- [ ] B', '  - [ ] Stays'];
        expect(rowsOf(app.file)).toBe(lines(...expected));
        expect(app.getTasks()).toHaveLength(4);
      });
    });

    it('does not move backlog tasks to the regular list', async () => {
      await startWith('- [ ] A', '- [ ] B', '- [ ] C');
      app.moveToBacklog(app.find('C')!.id);
      await syncApp();

      await syncFile(() => `${row('A')} edited`);

      expect(app.getProject()).toMatchObject({
        taskIds: [app.find('A edited')!.id],
        backlogTaskIds: [app.find('C')!.id],
      });
      expect(titlesOf(app.restorable)).toEqual(['B']);
    });
  });

  describe('something goes wrong or happens at the same time', () => {
    /** Run `action` once, just before the next batch reaches the app. */
    const duringNextImport = (action: () => void | Promise<void>): void => {
      const original = PluginAPI.batchUpdateForProject;
      PluginAPI.batchUpdateForProject = async (request) => {
        PluginAPI.batchUpdateForProject = original;
        const result = await original(request);
        await action();
        return result;
      };
    };

    it('takes over a second save of the file made during the import', async () => {
      await startWith('- [ ] A');
      const a = row('A');
      duringNextImport(() => {
        app.file = lines(a, '- [ ] N2');
      });

      await syncFile(() => lines(a.replace('[ ]', '[x]'), '- [ ] N'));

      expect(app.find('A')!.isDone).toBe(false);
      expect(rowsOf(app.file)).toBe(lines('- [ ] A', '- [ ] N2'));
      expect(app.getTasks()).toHaveLength(2);
    });

    it.each([
      // As when another device deleted the task in the same moment
      ['deleting', 'deleteTask', 0],
      ['the batch after the deletions', 'batchUpdateForProject', 2],
    ] as const)(
      'takes over all edits with the next sync if %s fails',
      async (_what, method, deletedCount) => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await startWith('- [ ] A', '- [ ] B', '- [ ] C');
        const original = PluginAPI[method];
        PluginAPI[method] = jest.fn().mockRejectedValue(new Error('Oh no'));

        await syncFile(() => lines(`${row('A')} edited`, '- [ ] New'));

        expect(PluginAPI.showSnack).toHaveBeenCalledWith({
          msg: 'Sync.md: Failed to sync markdown to SP. Oh no',
          type: 'ERROR',
        });
        expect(app.find('A')).toBeTruthy();
        expect(app.restorable).toHaveLength(deletedCount);

        Object.assign(PluginAPI, { [method]: original });
        await syncFile((file) => file + '\n- [ ] Newer');

        const expected = ['- [ ] A edited', '- [ ] New', '- [ ] Newer'];
        expect(rowsOf(app.file)).toBe(lines(...expected));
        expect(app.getTasks()).toHaveLength(3);
        expect(app.restorable).toMatchObject([{ title: 'B' }, { title: 'C' }]);
      },
    );

    it('does not create a task again that was deleted before a second save', async () => {
      await startWith('- [ ] A', '- [ ] B');
      const file = app.file;
      app.removeTask(app.find('B')!.id);
      duringNextImport(() => {
        app.file = file + '\n- [ ] N\n- [ ] M';
      });

      await syncFile(() => file + '\n- [ ] N');

      expect(rowsOf(app.file)).toBe(lines('- [ ] A', '- [ ] N', '- [ ] M'));
      expect(app.getTasks()).toHaveLength(3);
    });

    it('does not import the file again and again when it can not be written', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      await startWith('- [ ] A');
      const write = jest.mocked(writeTasksFile).getMockImplementation()!;
      jest.mocked(writeTasksFile).mockRejectedValue(new Error('read-only'));
      await syncFile((file) => file.replace('[ ]', '[x]') + '\n- [ ] N');

      app.setTask(app.find('N')!.id, { title: 'N renamed' });
      app.setTask(app.find('A')!.id, { isDone: false });
      await syncApp();

      expect(app.getTasks()).toHaveLength(2);
      expect(app.find('A')!.isDone).toBe(false);

      jest.mocked(writeTasksFile).mockImplementation(write);
      app.setTask(app.find('A')!.id, { title: 'A renamed' });
      await syncApp();
      expect(rowsOf(app.file)).toBe(lines('- [ ] A renamed', '- [ ] N renamed'));
    });

    it('keeps app changes to a task whose row has no ID yet', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      jest.mocked(writeTasksFile).mockRejectedValueOnce(new Error('locked'));
      await startWith('- [ ] A', '- [ ] B', '  - [ ] Sub', '- [ ] C', '- [ ] D');
      expect(app.file).not.toContain('<!--');

      app.setTask(app.find('A')!.id, { title: 'A2', isDone: true, notes: 'note' });
      app.setTask(app.find('Sub')!.id, { notes: 'sub note' });
      app.removeTask(app.find('C')!.id);
      await syncFile((file) => file.replace('- [ ] D', '- [x] D'));

      expect(rowsOf(app.file)).toBe(
        lines('- [x] A2', '  note', '- [ ] B', '  - [ ] Sub', '    sub note', '- [x] D'),
      );
      expect(app.getTasks()).toHaveLength(4);
    });

    it('does not write the file when its content stays the same', async () => {
      await startWith('- [ ] A');
      const file = app.file;
      app.setTask(app.find('A')!.id, { title: 'Other' });
      app.file = file.replace(' A', ' Other');

      await syncApp();

      expect(writeTasksFile).not.toHaveBeenCalled();
    });

    it('writes a move in the app made during the first import', async () => {
      duringNextImport(() => app.moveTask(app.find('B')!.id, app.find('A')!.id));

      await startWith('- [ ] A', '- [ ] B');

      expect(rowsOf(app.file)).toBe(lines('- [ ] A', '  - [ ] B'));
    });

    it('writes an app change made during the first import', async () => {
      duringNextImport(() =>
        app.setTask(app.find('A')!.id, { isDone: true, notes: 'note' }),
      );

      await startWith('- [ ] A', '- [ ] B');

      expect(rowsOf(app.file)).toBe(lines('- [x] A', '  note', '- [ ] B'));
    });

    it('does not overwrite a file that was missing and comes back', async () => {
      await startWith('- [ ] A');
      const file = app.file;
      app.setTask(app.find('A')!.id, { isDone: true });
      jest.mocked(readTasksFile).mockResolvedValueOnce(null);
      jest.mocked(ensureDirectoryExists).mockImplementationOnce(async () => {
        app.file = file + '\n- [ ] New';
      });

      await syncApp();

      expect(rowsOf(app.file)).toBe(lines('- [x] A', '- [ ] New'));
      expect(app.find('New')).toBeDefined();
    });

    it('names the cause when the file can not be written after an edit', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      await startWith('- [ ] A');
      jest.mocked(PluginAPI.showSnack).mockClear();
      jest.mocked(writeTasksFile).mockRejectedValueOnce(new Error('read-only'));

      await syncFile((file) => file + '\n- [ ] New');

      expect(jest.mocked(PluginAPI.showSnack).mock.calls).toEqual([
        [
          {
            msg: expect.stringContaining('Could not update /test/tasks.md'),
            type: 'ERROR',
          },
        ],
      ]);
    });

    it('keeps app changes when the record can not be stored', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota');
      });
      await startWith('- [ ] A');

      app.setTask(app.find('A')!.id, { title: 'A renamed' });
      await syncApp();
      setItem.mockRestore();

      expect(rowsOf(app.file)).toBe('- [ ] A renamed');
      expect(app.getTasks()).toHaveLength(1);
      // Store the record again, so that the next tests don't use the one in memory
      app.setTask(app.find('A renamed')!.id, { title: 'A' });
      await syncApp();
      expect(localStorage).toHaveLength(1);
    });

    it('removes the row of a task that was deleted during the first import', async () => {
      duringNextImport(() => app.removeTask(app.find('B')!.id));

      await startWith('- [ ] A', '- [ ] B');
      expect(rowsOf(app.file)).toBe('- [ ] A');
      await syncFile((file) => file + '\n- [ ] C');

      expect(app.find('B')).toBeUndefined();
    });

    it('waits for a running sync when the settings are saved', async () => {
      await startWith('- [ ] A');
      const original = PluginAPI.batchUpdateForProject;
      let release = (): void => {};
      PluginAPI.batchUpdateForProject = async (request) => {
        PluginAPI.batchUpdateForProject = original;
        await new Promise<void>((resolve) => (release = resolve));
        return original(request);
      };
      await syncFile((file) => file + '\n- [ ] N');

      initSyncManager({ ...config });
      await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS);
      release();
      await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS);

      expect(app.getTasks()).toHaveLength(2);
      expect(rowsOf(app.file)).toBe(lines('- [ ] A', '- [ ] N'));
    });
  });

  describe('an older version took text between the tasks for notes', () => {
    const TEXT = ['', '## Kitchen', '', 'We chose blue.', '', '- [ ] B'];
    // As these versions read the files. 20.4 also cuts off the indentation of notes there.
    const oldNotes: Array<[string, string, string[], string]> = [
      ['20.4', 'A', ['- [ ] A', ...TEXT], ' Kitchen\n chose blue.'],
      ['20.4', 'A', ['- [ ] A', '  an oak', ...TEXT], 'an oak\n Kitchen\n chose blue.'],
      ['20.4', 'A1', ['- [ ] A', '  - [ ] A1', ...TEXT], 'itchen\nhose blue.'],
      [
        '20.4',
        'A',
        [' - [ ] A', ...TEXT, '  - [ ] B1', '  - [ ] B2'],
        ' Kitchen\n chose blue.',
      ],
      ['#12826', 'A', ['- [ ] A', ...TEXT], '## Kitchen\n\nWe chose blue.'],
      ['#12826', 'A', ['- [ ] A', '', 'Line  ', 'break', '- [ ] B'], 'Line  \nbreak'],
    ];

    it.each(oldNotes)(
      'and is still used for the file on another device (%s, %s)',
      async (_version, title, rows, notes) => {
        await startWith(...rows);
        // The app would write this row differently
        await syncFile((text) => text.replace(/\[ \](.* B)$/m, '[X]$1'));
        const { file } = app;

        app.setTask(app.find(title)!.id, { notes });
        await syncApp();

        // Such a version would take a copy of the text for even more notes, and so on
        expect(app.file).toBe(file);
        expect(app.find(title)!.notes).toBe(notes);
      },
    );

    it.each(oldNotes)('before it was updated (%s, %s)', async (_, title, rows, notes) => {
      await startWith(...rows);
      const { file } = app;
      app.setTask(app.find(title)!.id, { notes });
      localStorage.clear();

      await start();

      expect(app.file).toBe(file);
    });

    it('and has not written the IDs of the tasks yet', async () => {
      const file = lines('- [ ] A', ...TEXT);
      app.addTask({ id: 'id901', title: 'A', notes: ' Kitchen\n chose blue.' });
      app.addTask({ id: 'id902', title: 'B' });

      await startWith(file);

      expect(rowsOf(app.file)).toBe(file);
    });

    it('in a file with Windows line breaks', async () => {
      await startWith(lines('- [ ] A', ...TEXT).replace(/\n/g, '\r\n'));
      const { file } = app;

      app.setTask(app.find('A')!.id, { notes: '## Kitchen\n\nWe chose blue.' });
      await syncApp();

      expect(app.file).toBe(file);
    });

    const otherNotes = [
      'Kitch',
      'Kitchen',
      'Kitchen\nblue.',
      'We chose blue.',
      '## Kitchen\nWe chose blue.\nB',
    ];
    it.each(otherNotes)(
      'but still writes a note that only occurs somewhere in the text (%j)',
      async (notes) => {
        await startWith('- [ ] A', ...TEXT);

        app.setTask(app.find('A')!.id, { notes });
        await syncApp();

        const noteLines = notes.split('\n').map((line) => `  ${line}`);
        expect(rowsOf(app.file)).toBe(lines('- [ ] A', ...noteLines, ...TEXT));
      },
    );

    it('and the user changes these notes in the app', async () => {
      await startWith('- [ ] A', ...TEXT);
      app.setTask(app.find('A')!.id, { notes: ' Kitchen\n chose blue.' });
      await syncApp();

      app.setTask(app.find('A')!.id, { notes: ' Kitchen\n chose red.' });
      await syncApp();

      const notes = ['   Kitchen', '   chose red.'];
      expect(rowsOf(app.file)).toBe(lines('- [ ] A', ...notes, ...TEXT));
    });

    it('and the user deletes these notes in the app', async () => {
      await startWith('- [ ] A', ...TEXT);
      const { file } = app;
      app.setTask(app.find('A')!.id, { notes: ' Kitchen\n chose blue.' });
      await syncApp();

      app.setTask(app.find('A')!.id, { notes: '' });
      await syncApp();

      expect(app.file).toBe(file);
      expect(app.find('A')!.notes).toBe('');
    });
  });

  it('fills an app that lost its data from the file instead of emptying the file', async () => {
    await startWith('- [ ] A', '  note', '- [ ] B');
    ['A', 'B'].forEach((title) => app.removeTask(app.find(title)!.id));

    await start();

    expect(rowsOf(app.file)).toBe(lines('- [ ] A', '  note', '- [ ] B'));
    expect(app.getTasks()).toHaveLength(2);
  });

  it.each([
    [
      'another project has tasks',
      () => app.addTask({ id: 'id903', title: 'X', projectId: 'p2' }),
    ],
    ['the backlog has tasks', () => app.moveToBacklog(app.find('B')!.id)],
    [
      'the tasks are in the archive',
      () => (PluginAPI.getArchivedTasks = async () => [app.find('A')!]),
    ],
  ])('empties the file of an empty project when %s', async (_case, change) => {
    await startWith('- [ ] A', '- [ ] B');
    change();
    const archived = await PluginAPI.getArchivedTasks();
    PluginAPI.getArchivedTasks = async () => archived;
    app.removeTask(app.find('A')!.id);
    if (!app.getProject().backlogTaskIds?.length) app.removeTask(app.find('B')!.id);
    const count = app.getTasks().length;

    await start();

    expect(app.file).not.toContain('- [');
    expect(app.getTasks()).toHaveLength(count);
  });

  it('does not empty the file when the project is deleted', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await startWith('- [ ] A');
    const file = app.file;
    PluginAPI.getAllProjects = async () => [];
    app.removeTask(app.find('A')!.id);

    await syncApp();
    await start();

    expect(app.file).toBe(file);
  });
});
