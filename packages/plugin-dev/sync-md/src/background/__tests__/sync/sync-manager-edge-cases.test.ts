import { initSyncManager } from '../../sync/sync-manager';
import { LocalUserCfg } from '../../local-config';
import * as fileWatcher from '../../sync/file-watcher';
import * as fileUtils from '../../helper/file-utils';
import { spToMd } from '../../sync/sp-to-md';
import { mdToSp } from '../../sync/md-to-sp';

// Mock dependencies
jest.mock('../../sync/file-watcher');
jest.mock('../../helper/file-utils');
jest.mock('../../sync/sp-to-md');
jest.mock('../../sync/md-to-sp');

describe('Sync Manager - Edge Cases', () => {
  const mockConfig: LocalUserCfg = {
    filePath: '/test/tasks.md',
    projectId: 'test-project',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();

    // Setup basic mocks
    localStorage.clear();
    (fileUtils.readTasksFile as jest.Mock).mockResolvedValue('- [ ] Test task');
    (spToMd as jest.Mock).mockResolvedValue('- [ ] Test task');
    (mdToSp as jest.Mock).mockResolvedValue(undefined);
    (fileWatcher.startFileWatcher as jest.Mock).mockImplementation(() => {});
    (fileWatcher.stopFileWatcher as jest.Mock).mockImplementation(() => {});

    // Mock PluginAPI
    (global as any).PluginAPI = {
      registerHook: jest.fn(),
      onWindowFocusChange: jest.fn(),
      getTasks: jest.fn().mockResolvedValue([]),
      getAllProjects: jest
        .fn()
        .mockResolvedValue([{ id: 'test-project', title: 'Test Project' }]),
      batchUpdateForProject: jest.fn().mockResolvedValue(undefined),
      showSnack: jest.fn(),
    };
  });

  afterEach(async () => {
    // The next test can only sync once the sync of this one has ended.
    await jest.runAllTimersAsync();
    jest.useRealTimers();
  });

  describe('Basic Functionality', () => {
    it('should initialize sync manager components', () => {
      initSyncManager(mockConfig);

      // Should set up file watcher
      expect(fileWatcher.startFileWatcher).toHaveBeenCalledWith(
        mockConfig.filePath,
        expect.any(Function),
      );

      // Should register SP hooks
      expect(PluginAPI.registerHook).toHaveBeenCalled();
    });

    it('should handle missing onWindowFocusChange API', () => {
      delete (global as any).PluginAPI.onWindowFocusChange;

      // Should not throw
      expect(() => initSyncManager(mockConfig)).not.toThrow();
    });

    it('should handle readTasksFile returning null', async () => {
      (fileUtils.readTasksFile as jest.Mock).mockResolvedValue(null);

      initSyncManager(mockConfig);

      // Let async operations settle
      await jest.runAllTimersAsync();

      // The note may only be out of reach, so nothing is imported or created
      expect(mdToSp).not.toHaveBeenCalled();
      expect(spToMd).not.toHaveBeenCalled();
    });
  });
});
