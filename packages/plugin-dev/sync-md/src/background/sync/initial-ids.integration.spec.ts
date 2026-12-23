import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';
import { getFileStats, writeTasksFile } from '../helper/file-utils';
import { startFileWatcher, stopFileWatcher } from './file-watcher';
import { initSyncManager } from './sync-manager';

jest.mock('../helper/file-utils');
jest.mock('./file-watcher');
jest.mock('../../shared/logger', () => ({ log: { debug: jest.fn(), error: jest.fn() } }));

describe('Writing IDs into the file after the first import', () => {
  const createApp = createAppSimulator();
  let app: AppSimulator;
  let isWatching: boolean;

  const lines = (...rows: string[]): string => rows.join('\n');

  const start = async (): Promise<void> => {
    initSyncManager({ filePath: '/test/tasks.md', projectId: 'project1' });
    // All file and app calls are mocked, so the whole sync ends within this wait
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  beforeEach(() => {
    app = createApp();
    isWatching = false;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.mocked(writeTasksFile).mockClear();
    jest.mocked(getFileStats).mockResolvedValue({ mtime: new Date(0) });
    jest.mocked(startFileWatcher).mockImplementation(() => {
      isWatching = true;
    });
    jest.mocked(stopFileWatcher).mockImplementation(() => {
      isWatching = false;
    });
    Object.assign(PluginAPI, { registerHook: jest.fn(), showSnack: jest.fn() });
  });

  it('adds the IDs and keeps the rest of the file', async () => {
    app.file = lines(
      '# Mine',
      '- [ ] A',
      '  - [x] Sub',
      '    note',
      '- [ ] B',
      '',
      'end',
    );

    await start();

    expect(app.file).toBe(
      lines(
        '# Mine',
        `- [ ] <!--${app.find('A')!.id}--> A`,
        `  - [x] <!--${app.find('Sub')!.id}--> Sub`,
        '    note',
        `- [ ] <!--${app.find('B')!.id}--> B`,
        '',
        'end',
      ),
    );
  });

  it('changes nothing but the IDs', async () => {
    const rows = [
      '# Mine',
      '- [ ] A',
      '',
      '  note',
      '  - [ ] A1',
      '',
      '## Home',
      '- [ ]   B  ',
      '- [ ] ',
      '- [X] <!--unknown--> C',
      '    - [ ] C1',
      '* [ ] D',
      '',
      'id: 1',
      '',
    ];
    for (const newline of ['\n', '\r\n']) {
      app = createApp();
      app.file = rows.join(newline);
      await start();

      expect(app.file.replace(/<!--id\d+--> ?/g, '')).toBe(
        rows.join(newline).replace('<!--unknown--> ', ''),
      );
      const ids = [...app.file.matchAll(/<!--(.*?)-->/g)].map((match) => match[1]);
      expect(ids.sort()).toEqual(
        app
          .getTasks()
          .map((task) => task.id)
          .sort(),
      );
    }
  });

  it('gives rows with the same title the ID of their own task', async () => {
    app.file = lines('- [ ] A', '  one', '- [ ] A', '  two', '  - [ ] A', '    three');
    await start();
    const before = app.getTasks();

    await app.importFile();

    expect(app.getTasks()).toEqual(before);
  });

  it('keeps a row it can not read and writes nothing on later starts', async () => {
    app.file = lines('- [ ] A', '- [ ] B');
    await start();
    app.file = app.file.replace(/- \[ \](.*B)/, '- [-]$1') + '\n- [ ] New';
    await start();
    expect(app.file).toMatch(/^- \[-\] <!--.*--> B$/m);
    expect(app.file).toMatch(/^- \[ \] <!--.*--> New$/m);

    jest.mocked(writeTasksFile).mockClear();
    await start();

    expect(writeTasksFile).not.toHaveBeenCalled();
    expect(app.getTasks()).toHaveLength(3);
  });

  it('keeps the task of a row renamed after the first import', async () => {
    app.file = lines('- [ ] A', '  - [ ] Sub');
    await start();
    const id = app.find('A')!.id;
    app.setTask(id, { timeSpent: 5 });

    app.file = app.file.replace(' A', ' A renamed');
    await app.importFile();

    expect(app.find('A renamed')).toMatchObject({ id, timeSpent: 5 });
    expect(app.getTasks()).toHaveLength(2);
  });

  it('does not write the file when all tasks have their ID in it', async () => {
    app.file = lines('- [ ] A', '  - [ ] Sub');
    await start();
    jest.mocked(writeTasksFile).mockClear();
    // Other formatting than the export's own
    app.file = app.file.replace('\n', '\n\n');
    const file = app.file;

    await start();

    expect(writeTasksFile).not.toHaveBeenCalled();
    expect(app.file).toBe(file);
  });

  it('pauses the file watcher while writing', async () => {
    app.file = '- [ ] A';
    const watchingDuringWrite: boolean[] = [];
    jest.mocked(writeTasksFile).mockImplementation(async () => {
      watchingDuringWrite.push(isWatching);
    });

    await start();

    expect(watchingDuringWrite).toEqual([false]);
    expect(isWatching).toBe(true);
  });

  it('watches the file again when writing fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    app.file = '- [ ] A';
    jest.mocked(writeTasksFile).mockRejectedValue(new Error('read-only'));

    await start();

    expect(isWatching).toBe(true);
    expect(PluginAPI.showSnack).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ERROR' }),
    );
  });

  it('keeps watching the new file when the path changes during the write', async () => {
    app.file = '- [ ] A';
    const write = jest.mocked(writeTasksFile).getMockImplementation()!;
    jest.mocked(writeTasksFile).mockImplementationOnce(async (path, content) => {
      await write(path, content);
      initSyncManager({ filePath: '/test/new.md', projectId: 'project1' });
    });

    await start();

    expect(writeTasksFile).toHaveBeenCalledTimes(1);
    expect(jest.mocked(startFileWatcher).mock.lastCall![0]).toBe('/test/new.md');
    expect(isWatching).toBe(true);
  });

  it('watches the new file when an older sync ends after the path changed', async () => {
    app.file = '- [ ] A';
    const newConfig = { filePath: '/test/new.md', projectId: 'project1' };
    let isPathChanged = false;
    jest.mocked(stopFileWatcher).mockImplementation(() => {
      isWatching = false;
      // The first stop is the start itself, the second one comes before the write
      if (jest.mocked(stopFileWatcher).mock.calls.length === 2 && !isPathChanged) {
        isPathChanged = true;
        initSyncManager(newConfig);
        isWatching = false;
      }
    });
    jest.mocked(stopFileWatcher).mockClear();

    await start();

    expect(isPathChanged).toBe(true);
    expect(jest.mocked(startFileWatcher).mock.lastCall![0]).toBe('/test/new.md');
    expect(isWatching).toBe(true);
  });

  it('keeps a comment before the title', async () => {
    const titles = ['<!-- a > b --> Foo', '<!-- due: may --> Bar', '<!-- only this -->'];
    app.file = lines(...titles.map((title) => `- [ ] ${title}`));
    await start();
    expect(app.file).toBe(
      lines(...titles.map((title) => `- [ ] <!--${app.find(title)?.id}--> ${title}`)),
    );
    const before = app.file;

    await app.importFile();
    await app.exportFile();

    expect(app.file.trimEnd()).toBe(before);
    expect(app.getTasks().map((task) => task.title)).toEqual(titles);
  });

  it.each([
    [
      'an empty nested checkbox',
      ['- [ ] A', '  - [ ] one', '    - [ ] ', '    - [ ] deep', '- [ ] B'],
    ],
    [
      'a nested row with a comment',
      ['- [ ] A', '  - [ ] s1', '  - [ ] s2', '      - [ ] <!-- due: may --> deep'],
    ],
  ])('changes no task on the second start with %s', async (_name, rows) => {
    app.file = lines(...rows);
    await start();
    const before = app.getTasks();
    const file = app.file;

    await start();

    expect(app.getTasks()).toEqual(before);
    expect(app.file).toBe(file);
  });

  it('does not write IDs that would change which rows are subtasks', async () => {
    // Only the row with the unknown ID sets the indent size here, until others have one
    app.file = lines('- [ ] A', '   - [ ] A1', '- [ ] B', '    - [ ] <!--old--> B1');
    const file = app.file;

    await start();

    expect(app.getTasks()).toHaveLength(4);
    expect(app.file).toBe(file);
  });

  it('keeps an indented checkbox above the first task', async () => {
    const header = lines('# H', '    - [ ] code sample');
    app.file = lines(header, '- [ ] A', '  - [ ] A1', '  - [ ] A2');
    await start();

    await app.exportFile();
    await app.importFile();
    await app.exportFile();

    expect(app.file.startsWith(header + '\n')).toBe(true);
    expect(app.getTasks()).toHaveLength(3);
  });

  it('adds a new subtask below its parent when another task has a checklist note', async () => {
    app.file = lines('- [ ] A', '- [ ] B');
    await start();
    app.setTask(app.find('A')!.id, { notes: '- [ ] milk\n- [ ] eggs' });
    await app.exportFile();

    app.file = app.file.trimEnd() + '\n  - [ ] sub';
    await app.importFile();

    expect(app.find('sub', 'B')).toBeDefined();
    expect(app.find('A')!.notes).toBe('- [ ] milk\n- [ ] eggs');
    expect(app.getTasks()).toHaveLength(3);
  });

  it('does not write the file when the import fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    app.file = '- [ ] A';
    PluginAPI.batchUpdateForProject = jest.fn().mockRejectedValue(new Error('failed'));

    await start();

    expect(writeTasksFile).not.toHaveBeenCalled();
    expect(app.file).toBe('- [ ] A');
  });

  it('keeps an edit made while the first import runs', async () => {
    app.file = '- [ ] A';
    const batchUpdate = PluginAPI.batchUpdateForProject;
    PluginAPI.batchUpdateForProject = jest.fn(async (request) => {
      const result = await batchUpdate(request);
      if (!app.file.includes('Typed')) {
        app.file += '\n- [ ] Typed meanwhile';
      }
      return result;
    });

    await start();

    expect(app.getTasks().map((task) => task.title)).toEqual(['A', 'Typed meanwhile']);
    expect(app.file).toBe(
      lines(
        `- [ ] <!--${app.find('A')!.id}--> A`,
        `- [ ] <!--${app.find('Typed meanwhile')!.id}--> Typed meanwhile`,
      ),
    );
  });

  it('keeps a Joplin note complete through edits on both sides', async () => {
    const footer = ['', 'id: 0123abcd', 'parent_id: 4567ef', 'type_: 1'];
    app.file = lines(
      'My note',
      '',
      '- [ ] A',
      '  - [ ] Review',
      '    check a',
      '- [ ] B',
      '  notes of B',
      '  - [ ] Review',
      ...footer,
    );
    await start();
    const b = app.find('B')!;

    app.file = app.file.replace('    check a', '    check a\n  - [ ] Added in file');
    await app.importFile();
    app.setTask(b.id, { title: 'B renamed' });
    await app.exportFile();
    await app.importFile();
    await app.exportFile();

    expect(app.file.replace(/<!--.*?--> /g, '')).toBe(
      lines(
        'My note',
        '',
        '- [ ] A',
        '  - [ ] Review',
        '    check a',
        '  - [ ] Added in file',
        '- [ ] B renamed',
        '  notes of B',
        '  - [ ] Review',
        ...footer,
      ),
    );
    expect(app.getTasks()).toHaveLength(5);
    expect(app.find('B renamed')!.notes).toBe('notes of B');
  });
});
