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
});
