import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';
import { getFileStats, writeTasksFile } from '../helper/file-utils';
import { SYNC_DEBOUNCE_MS, SYNC_DEBOUNCE_MS_MD_TO_SP } from '../config.const';
import { startFileWatcher } from './file-watcher';
import { saveLastSync } from './last-sync';
import { initSyncManager } from './sync-manager';

jest.mock('../helper/file-utils');
jest.mock('./file-watcher');
jest.mock('../../shared/logger', () => ({ log: { debug: jest.fn(), error: jest.fn() } }));

// Longer than any wait after a change in the app
const SYNC_WAIT_MS = 2000;
const CONFIG = { filePath: '/test/tasks.md', projectId: 'project1' };
const TAB = '\t';

describe('Rows indented with a tab in a file indented with spaces', () => {
  const createApp = createAppSimulator();
  let app: AppSimulator;
  let hooks: Map<string, () => void>;
  let onFileChange: () => void;

  const lines = (...rows: string[]): string => rows.join('\n');
  const rowsOf = (text: string): string => text.replace(/<!--id\d+--> /g, '');
  /** Each task as "parent > title: notes". */
  const listTasks = (): string[] =>
    app.getTasks().map(({ title, parentId, notes }) => {
      const parent = app.getTasks().find((task) => task.id === parentId);
      return (parent ? `${parent.title} > ` : '') + title + (notes ? `: ${notes}` : '');
    });

  const start = async (): Promise<void> => {
    initSyncManager(CONFIG);
    await jest.advanceTimersByTimeAsync(SYNC_WAIT_MS + 1);
  };
  const startWith = async (...rows: string[]): Promise<void> => {
    app.file = lines(...rows);
    await start();
  };
  const syncFile = async (edit: (file: string) => string): Promise<void> => {
    app.file = edit(app.file);
    onFileChange();
    await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS_MD_TO_SP + 1);
  };
  const editWhileClosed = async (edit: (file: string) => string): Promise<void> => {
    app.file = edit(app.file);
    await start();
  };
  const syncApp = async (): Promise<void> => {
    hooks.get('dataChanged')?.();
    await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS + 1);
  };
  /** Another edit, a restart and a change in the app must leave all of it as it is. */
  const expectStable = async (): Promise<void> => {
    const [tasks, file] = [app.getTasks(), app.file];
    jest.mocked(writeTasksFile).mockClear();
    await syncFile((text) => `${text}\n`);
    await start();
    await syncApp();
    expect(app.getTasks()).toEqual(tasks);
    expect(writeTasksFile).not.toHaveBeenCalled();
    expect(app.file).toBe(`${file}\n`);
    expect(PluginAPI.deleteTask).not.toHaveBeenCalled();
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

  it.each([
    [
      'them as subtasks',
      ['- [ ] a', '  - [ ] a1', `${TAB}- [ ] a2`, '- [ ] b'],
      ['a', 'b', 'a > a1', 'a > a2'],
    ],
    [
      'the notes below them',
      [
        '- [ ] a',
        `${TAB}- [ ] a1`,
        `${TAB}  text`,
        `${TAB}${TAB}- [ ] checkbox`,
        '  - [ ] a2',
        '- [ ] b',
      ],
      ['a', 'b', 'a > a1: text\n- [ ] checkbox', 'a > a2'],
    ],
    [
      'one with spaces after the tab',
      ['- [ ] a', `${TAB}  - [ ] a1`, '    - [ ] a2', '- [ ] b'],
      ['a', 'b', 'a > a1', 'a > a2'],
    ],
    [
      'a checkbox with a tab after the spaces',
      ['- [ ] a', '  - [ ] a1', `  ${TAB}- [ ] checkbox`, '- [ ] b'],
      ['a', 'b', 'a > a1: - [ ] checkbox'],
    ],
    [
      'a file without spaces',
      ['- [ ] a', `${TAB}- [ ] a1`, `${TAB}${TAB}text`, `${TAB}- [ ] a2`, '- [ ] b'],
      ['a', 'b', 'a > a1: text', 'a > a2'],
    ],
    [
      'a list of the user with tasks in it',
      ['- House', `${TAB}- [ ] a`, `${TAB}${TAB}text`, '    - [ ] checkbox'],
      ['a: text\n  - [ ] checkbox'],
    ],
  ])('imports %s and leaves the file as it is', async (_, rows, tasks) => {
    await startWith(...rows);

    expect(listTasks()).toEqual(tasks);
    expect(rowsOf(app.file)).toBe(lines(...rows));
    app.getTasks().forEach(({ id }) => expect(app.file).toContain(`<!--${id}-->`));
    await expectStable();
  });

  describe.each([
    ['while the app is running', syncFile],
    ['while the app was closed', editWhileClosed],
  ])('%s', (_, edit) => {
    it('adds a new one', async () => {
      await startWith('- [ ] a', '  - [ ] a1', '- [ ] b');
      const ids = app.getTasks().map((task) => task.id);

      // As Obsidian writes it, for a row typed below the task
      await edit((file) => file.replace(' a\n', ` a\n${TAB}- [ ] a2\n`));

      expect(listTasks()).toEqual(['a', 'b', 'a > a1', 'a > a2']);
      expect(
        app
          .getTasks()
          .slice(0, 3)
          .map((task) => task.id),
      ).toEqual(ids);
      expect(app.find('a')!.subTaskIds).toEqual([app.find('a2')!.id, app.find('a1')!.id]);
      expect(rowsOf(app.file)).toBe(
        lines('- [ ] a', `${TAB}- [ ] a2`, '  - [ ] a1', '- [ ] b'),
      );
      await expectStable();
    });

    it.each([
      ['a task', /^(.* c)$/gm, 'a, b, b > c, a > a1, a > a2, b > b1'],
      ['a task and its subtask', /^(.* b1?)$/gm, 'a, a > b, c, a > a1, a > a2, a > b1'],
      ['a subtask', /^(.* a2)$/gm, 'a, b, c, a > a1, a > a2, b > b1'],
      ['the dash of a subtask', /(- .* a2)$/gm, 'a, b, c, a > a1, a > a2, b > b1'],
    ])('reads a tab that is put before %s', async (__, rows, tasks) => {
      const list = ['- [ ] a', '  - [ ] a1', '  - [ ] a2', '- [ ] b', '  - [ ] b1'];
      await startWith(...list, '- [ ] c');
      const ids = app.getTasks().map((task) => task.id);

      await edit((file) => file.replace(rows, `${TAB}$1`));

      expect(listTasks().join(', ')).toBe(tasks);
      expect(app.getTasks().map((task) => task.id)).toEqual(ids);
      expect(rowsOf(app.file)).toBe(lines(...list, '- [ ] c').replace(rows, `${TAB}$1`));
      await expectStable();
    });
  });

  it.each([
    ['with', () => saveLastSync(CONFIG, app.file, app.getTasks())],
    ['without', () => {}],
  ])('keeps a linked one at the top level %s a last sync', async (_, saveSync) => {
    app.addTask({ id: 'a', title: 'a' });
    app.addTask({ id: 'a1', title: 'a1', parentId: 'a' });
    app.addTask({ id: 'b', title: 'b' });
    app.file = lines(
      '- [ ] <!--a--> a',
      '  - [ ] <!--a1--> a1',
      `${TAB}- [ ] <!--b--> b`,
    );
    const tasks = app.getTasks();
    saveSync();

    await start();

    expect(app.getTasks()).toEqual(tasks);
    await expectStable();
  });

  it.each([
    [
      'the first of them',
      ['  - [ ] a1', `${TAB}- [ ] a2`, `${TAB}- [ ] a3`],
      /^(.* a2)$/gm,
    ],
    ['another one', ['  - [ ] a1', `${TAB}- [ ] a2`, `${TAB}- [ ] a3`], /^(.* a3)$/gm],
    ['most rows', ['  - [ ] a1', '  - [ ] a2', '  - [ ] a3'], /^(.* a[23])$/gm],
    ['a dash', ['  - [ ] a1', '  - [ ] a2', `${TAB}- [ ] a3`], /(- .* a2)$/gm],
  ])(
    'keeps the others without the last row with spaces, with one more tab before %s',
    async (_, rows, movedRows) => {
      await startWith('- [ ] a', ...rows, `${TAB}- [ ] a4`, '- [ ] b');
      await syncFile((file) => file.replace(movedRows, `${TAB}$1`));

      await syncFile((file) => file.replace(/^.* a1\n/m, ''));

      expect(listTasks()).toEqual(['a', 'b', 'a > a2', 'a > a3', 'a > a4']);
      expect(PluginAPI.deleteTask).toHaveBeenCalledTimes(1);
      jest.mocked(PluginAPI.deleteTask).mockClear();
      await expectStable();
    },
  );

  it('keeps all of them when the last row with spaces gets a tab instead', async () => {
    const rows = [
      `${TAB}- [ ] a2`,
      `${TAB}  text`,
      `${TAB}  - [ ] checkbox`,
      `${TAB}- [ ] a3`,
      `${TAB}${TAB}text`,
      '- [ ] b',
    ];
    await startWith('- [ ] a', '  - [ ] a1', ...rows);
    const tasks = app.getTasks();

    await syncFile((file) => file.replace(/^ {2}/m, TAB));

    expect(listTasks()).toEqual([
      'a',
      'b',
      'a > a1',
      'a > a2: text\n- [ ] checkbox',
      'a > a3: text',
    ]);
    expect(app.getTasks()).toEqual(tasks);
    expect(rowsOf(app.file)).toBe(lines('- [ ] a', `${TAB}- [ ] a1`, ...rows));
    await expectStable();
  });

  it('leaves a checkbox in notes there when its subtask has a row again', async () => {
    await startWith('- [ ] a', `${TAB}- [ ] a1`, `${TAB}- [ ] a2`, '- [ ] b');
    const { id } = app.find('a2')!;
    const { id: parentId, subTaskIds } = app.find('a')!;
    await syncFile((file) => file.replace(/^(.* a2)$/m, `${TAB}$1`));
    expect(listTasks()).toEqual(['a', 'b', `a > a1: - [ ] <!--${id}--> a2`]);
    jest.mocked(PluginAPI.deleteTask).mockClear();

    // As with Undo, and then moved to the top
    app.addTask({ id, title: 'a2', parentId });
    app.setTask(parentId, { subTaskIds: [...subTaskIds].reverse() });
    await syncApp();

    expect(rowsOf(app.file)).toBe(
      lines(
        '- [ ] a',
        `${TAB}- [ ] a2`,
        `${TAB}- [ ] a1`,
        `${TAB}${TAB}- [ ] a2`,
        '- [ ] b',
      ),
    );
    await expectStable();
  });

  it('leaves the other rows as they are when the app changes', async () => {
    await startWith(
      '- [ ] a',
      `${TAB}- [ ] a1`,
      `${TAB}  text`,
      '  - [ ] a2',
      `${TAB}- [ ] a3`,
      `${TAB}  text`,
      '- [ ] b',
    );

    app.setTask(app.find('a2')!.id, { isDone: true });
    app.setTask(app.find('a3')!.id, { notes: 'new text\n- [ ] checkbox' });
    app.addTask({ id: 'id901', title: 'b1', parentId: app.find('b')!.id });
    await syncApp();

    expect(rowsOf(app.file)).toBe(
      lines(
        '- [ ] a',
        `${TAB}- [ ] a1`,
        `${TAB}  text`,
        '  - [x] a2',
        `${TAB}- [ ] a3`,
        `${TAB}  new text`,
        `${TAB}  - [ ] checkbox`,
        '- [ ] b',
        '  - [ ] b1',
      ),
    );
    await expectStable();
  });
});
