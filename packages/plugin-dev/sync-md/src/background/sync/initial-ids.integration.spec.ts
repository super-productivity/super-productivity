import { PluginHooks } from '@super-productivity/plugin-api';
import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';
import { getFileStats, writeTasksFile } from '../helper/file-utils';
import { SYNC_DEBOUNCE_MS } from '../config.const';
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
      const ids = [...app.file.matchAll(/<!--(id\d+)-->/g)].map((match) => match[1]);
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
    app.file = app.file.replace('\n  - [ ]', '\n\n  - [ ]');
    const file = app.file;

    await start();

    expect(writeTasksFile).not.toHaveBeenCalled();
    expect(app.file).toBe(file);
  });

  it('pauses the file watcher while writing', async () => {
    app.file = '- [ ] A';
    const watchingDuringWrite: boolean[] = [];
    const write = jest.mocked(writeTasksFile).getMockImplementation()!;
    jest.mocked(writeTasksFile).mockImplementation(async (path, content) => {
      watchingDuringWrite.push(isWatching);
      await write(path, content);
    });

    await start();

    expect(watchingDuringWrite).toEqual([false]);
    expect(isWatching).toBe(true);
  });

  it('keeps the text when a top-level row stands between subtasks', async () => {
    const file = lines('- [ ] A', '', '   - [ ] B', '    - [ ] C', '   - [ ] D');
    app.file = file;

    await start();

    expect(app.file.replace(/<!--id\d+--> /g, '')).toBe(file);
  });

  it('does not write again and again when a write has no effect', async () => {
    app.file = '- [ ] A';
    jest.mocked(writeTasksFile).mockResolvedValue(undefined);

    await start();

    expect(jest.mocked(writeTasksFile).mock.calls.length).toBeLessThanOrEqual(2);
    expect(app.getTasks()).toHaveLength(1);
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

  it('writes IDs when subtasks have different indents and one has an unknown ID', async () => {
    app.file = lines('- [ ] A', '   - [ ] A1', '- [ ] B', '    - [ ] <!--old--> B1');

    await start();
    const tasks = app.getTasks();
    const file = app.file;
    await start();

    expect(tasks).toHaveLength(4);
    expect(file).toContain(`<!--${app.find('B1', 'B')!.id}--> B1`);
    expect(app.getTasks()).toEqual(tasks);
    expect(app.file).toBe(file);
  });

  it('does not write IDs that would change how notes are read', async () => {
    app.file = lines('- [ ] A', '- [ ] B');
    await start();
    app.setTask(app.find('A')!.id, { notes: '- a\n  - b' });
    await app.exportFile();
    // An ID in this row would make four spaces the indent of all notes
    app.file += '\n    - [ ] Sub';
    const file = app.file;

    await start();
    await start();

    expect(app.find('Sub', 'B')).toBeDefined();
    expect(app.find('A')!.notes).toBe('- a\n  - b');
    expect(app.getTasks()).toHaveLength(3);
    expect(app.file).toBe(file);
  });

  it('adds no second row for a task whose row has no ID', async () => {
    app.file = lines('- [ ] A', '- [ ] B');
    await start();
    app.setTask(app.find('A')!.id, { notes: '- a\n  - b' });
    await app.exportFile();
    app.file += '\n    - [ ] Sub';
    await start();
    expect(app.file).toMatch(/ {4}- \[ \] Sub$/);

    app.setTask(app.find('Sub')!.id, { isDone: true });
    await app.exportFile();

    expect(app.file.match(/Sub/g)).toHaveLength(1);
    expect(app.file).toMatch(/- \[x\] <!--.*--> Sub$/);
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

  describe('with a backlog', () => {
    const startWithHooks = async (): Promise<void> => {
      const { batchUpdateForProject } = PluginAPI;
      let onProjectUpdate = (): void => {};
      Object.assign(PluginAPI, {
        registerHook: (hook: string, handler: () => void) => {
          if (hook === PluginHooks.DATA_CHANGED) {
            onProjectUpdate = handler;
          }
        },
        batchUpdateForProject: async (
          ...args: Parameters<typeof batchUpdateForProject>
        ) => {
          const result = await batchUpdateForProject(...args);
          onProjectUpdate();
          return result;
        },
      });
      await start();
      await new Promise((resolve) => setTimeout(resolve, SYNC_DEBOUNCE_MS + 100));
    };

    beforeEach(async () => {
      app.file = '- [ ] Later';
      await app.importFile();
      await app.exportFile();
      app.moveToBacklog(app.find('Later')!.id);
    });

    it('changes only the IDs', async () => {
      app.file = lines('- [ ] A', '', '- [ ] B');

      await startWithHooks();

      expect(app.file.replace(/<!--id\d+--> /g, '')).toBe(
        lines('- [ ] A', '', '- [ ] B'),
      );
      expect(app.file).toContain(app.find('A')!.id);
      expect(app.getProject().backlogTaskIds).toEqual([app.find('Later')!.id]);
      expect(app.getProject().taskIds).toHaveLength(2);
    });

    it('removes the row of a task moved to the backlog and adds the IDs', async () => {
      app.file += '\n- [ ] New\n  - [ ] Sub';

      await startWithHooks();

      expect(app.file).toBe(
        lines(
          `- [ ] <!--${app.find('New')!.id}--> New`,
          `  - [ ] <!--${app.find('Sub')!.id}--> Sub`,
        ),
      );
      expect(app.getProject().backlogTaskIds).toEqual([app.find('Later')!.id]);
    });

    it('removes the row of a backlog subtask written by the released version', async () => {
      app.file = lines('- [ ] A', '- [ ] P', '  - [ ] Sub');
      await app.importFile();
      app.moveToBacklog(app.find('P')!.id);
      await app.exportFile();
      const file = app.file;
      app.file += `\n- [ ] <!--${app.find('Sub')!.id}--> Sub`;

      await startWithHooks();

      expect(app.file).toBe(file);
      expect(app.find('Sub', 'P')).toBeDefined();
    });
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

    expect(app.file.replace(/<!--id\d+--> /g, '')).toBe(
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
