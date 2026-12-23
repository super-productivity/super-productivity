import { initSyncManager } from '../../sync/sync-manager';
import { LocalUserCfg } from '../../local-config';
import * as fileWatcher from '../../sync/file-watcher';
import { SYNC_DEBOUNCE_MS } from '../../config.const';
import { PluginHooks } from '@super-productivity/plugin-api';

// Mock dependencies
jest.mock('../../sync/file-watcher');
jest.mock('../../sync/sp-to-md');
jest.mock('../../sync/md-to-sp');
jest.mock('../../helper/file-utils');

// Import after mocking
import { spToMd } from '../../sync/sp-to-md';
import { mdToSp } from '../../sync/md-to-sp';
import { readTasksFile } from '../../helper/file-utils';

// Suppress console noise
beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => {
  jest.restoreAllMocks();
});

/**
 * Tests for issue #6021: Sync oscillation prevention.
 *
 * The core problem: MD→SP sync creates tasks → SP hooks fire → SP→MD sync
 * writes file → file watcher detects → MD→SP again → crash from rapid loop.
 *
 * The loop ends because a note that is the same as after the last sync isn't imported.
 */
describe('Sync Oscillation Prevention (#6021)', () => {
  const mockConfig: LocalUserCfg = {
    filePath: '/test/tasks.md',
    projectId: 'test-project',
  };

  let note: string;
  let mockFileChangeCallback: () => void;
  let mockWindowFocusCallback: (isFocused: boolean) => void;
  const mockSpHooks: Map<string, () => void> = new Map();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    localStorage.clear();
    mockSpHooks.clear();

    // Default mocks: file exists with content that needs no write-back
    note = '- [ ] <!--parent-1--> Parent Task\n  - [ ] <!--sub-1--> Existing Subtask';
    (readTasksFile as jest.Mock).mockImplementation(async () => note);
    (spToMd as jest.Mock).mockImplementation(async (_config, content) => content);
    (mdToSp as jest.Mock).mockResolvedValue(undefined);

    // Capture file watcher callback
    (fileWatcher.startFileWatcher as jest.Mock).mockImplementation(
      (_path: string, callback: () => void) => {
        mockFileChangeCallback = callback;
      },
    );

    // Mock PluginAPI
    (global as any).PluginAPI = {
      registerHook: jest.fn((hook: string, callback: () => void) => {
        mockSpHooks.set(hook, callback);
      }),
      onWindowFocusChange: jest.fn((cb: (focused: boolean) => void) => {
        mockWindowFocusCallback = cb;
      }),
      showSnack: jest.fn(),
    };
  });

  // Helper to set up sync manager with focused window (for immediate file change handling)
  const initWithFocus = async (): Promise<void> => {
    initSyncManager(mockConfig);
    // Set window as focused so file changes trigger immediate sync
    mockWindowFocusCallback(true);
    await jest.runAllTimersAsync();
  };

  const changeFile = async (content: string): Promise<void> => {
    note = content;
    mockFileChangeCallback();
    await jest.runAllTimersAsync();
  };

  const triggerSpHook = async (): Promise<void> => {
    const spHook = mockSpHooks.get(PluginHooks.ANY_TASK_UPDATE);
    expect(spHook).toBeDefined();
    spHook!();
    await jest.advanceTimersByTimeAsync(SYNC_DEBOUNCE_MS + 100);
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('file watcher lifecycle during MD→SP sync', () => {
    it('should keep watching, so that no edit is missed', async () => {
      await initWithFocus();
      jest.clearAllMocks();

      await changeFile('- [ ] First edit');
      await changeFile('- [ ] Second edit');

      expect(fileWatcher.stopFileWatcher).not.toHaveBeenCalled();
      expect((mdToSp as jest.Mock).mock.calls.map(([content]) => content)).toEqual([
        '- [ ] First edit',
        '- [ ] Second edit',
      ]);
    });

    it('should go on after a failed MD→SP sync', async () => {
      await initWithFocus();
      jest.clearAllMocks();

      (mdToSp as jest.Mock).mockRejectedValueOnce(new Error('sync error'));
      await changeFile('- [ ] First edit');

      // The note isn't written over while its changes haven't reached the app
      expect(spToMd).not.toHaveBeenCalled();

      await changeFile('- [ ] Second edit');

      expect(mdToSp).toHaveBeenCalledTimes(2);
      expect(spToMd).toHaveBeenCalledTimes(1);
    });
  });

  describe('SP hooks after MD→SP sync', () => {
    it('should not import again when the import itself triggers SP hooks', async () => {
      await initWithFocus();
      jest.clearAllMocks();

      await changeFile('- [ ] Edited');
      expect(mdToSp).toHaveBeenCalledTimes(1);
      expect(spToMd).toHaveBeenCalledTimes(1);
      jest.clearAllMocks();

      // Immediately trigger SP hook (simulates ANY_TASK_UPDATE from batch update)
      await triggerSpHook();
      await jest.advanceTimersByTimeAsync(60_000);

      // One look at the note, because the hook can also stand for a change by the user
      expect(spToMd).toHaveBeenCalledTimes(1);
      expect(mdToSp).not.toHaveBeenCalled();
    });
  });

  describe('changes on both sides at the same time', () => {
    it('should handle them in a single sync', async () => {
      await initWithFocus();
      jest.clearAllMocks();

      // Trigger SP hook (sets up 500ms debounce)
      mockSpHooks.get(PluginHooks.ANY_TASK_UPDATE)!();

      // Immediately trigger file change (before SP debounce fires)
      await changeFile('- [ ] Edited');

      expect(mdToSp).toHaveBeenCalledTimes(1);
      expect(spToMd).toHaveBeenCalledTimes(1);
      expect((mdToSp as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        (spToMd as jest.Mock).mock.invocationCallOrder[0],
      );
    });
  });

  describe('full scenario: adding subtask from file', () => {
    it('should handle the complete flow without oscillation', async () => {
      // Step 1: Initialize with existing tasks
      note = '- [ ] <!--p1--> Parent\n  - [ ] <!--s1--> Sub1';
      await initWithFocus();
      jest.clearAllMocks();

      // Step 2: User adds a subtask; the write-back assigns its ID
      const noteWithId =
        '- [ ] <!--p1--> Parent\n  - [ ] <!--s1--> Sub1\n  - [ ] <!--s2--> New Sub';
      (spToMd as jest.Mock).mockImplementationOnce(async () => (note = noteWithId));
      await changeFile('- [ ] <!--p1--> Parent\n  - [ ] <!--s1--> Sub1\n  - [ ] New Sub');

      expect(mdToSp).toHaveBeenCalledTimes(1);
      expect(spToMd).toHaveBeenCalledTimes(1);
      jest.clearAllMocks();

      // Step 3: The hook fires from the batch update and the watcher sees our own write
      mockFileChangeCallback();
      await triggerSpHook();
      await jest.advanceTimersByTimeAsync(60_000);

      // Nothing is imported again and nothing is left to write
      expect(mdToSp).not.toHaveBeenCalled();
      for (const [, content] of (spToMd as jest.Mock).mock.calls) {
        expect(content).toBe(noteWithId);
      }
      expect((spToMd as jest.Mock).mock.calls.length).toBeLessThanOrEqual(2);
    });
  });

  describe('initSyncManager state reset', () => {
    it('should sync again right after it is re-initialized', async () => {
      await initWithFocus();
      await changeFile('- [ ] Edited');

      await initWithFocus();
      jest.clearAllMocks();

      await triggerSpHook();

      expect(spToMd).toHaveBeenCalledTimes(1);
    });
  });
});
