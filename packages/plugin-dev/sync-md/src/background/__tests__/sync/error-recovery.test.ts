import { mdToSp } from '../../sync/md-to-sp';

describe('Error Recovery Integration', () => {
  beforeEach(() => {
    // Mock PluginAPI
    global.PluginAPI = {
      showSnack: jest.fn(),
      getTasks: jest.fn().mockResolvedValue([]),
      getArchivedTasks: jest.fn().mockResolvedValue([]),
      getAllProjects: jest
        .fn()
        .mockResolvedValue([{ id: 'test-project', title: 'Test Project' }]),
      batchUpdateForProject: jest.fn().mockResolvedValue({
        success: true,
        createdTaskIds: {},
      }),
    } as any;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should not crash on valid markdown with subtasks', async () => {
    const markdown = `- [ ] <!--parent--> Parent Task
  - [ ] <!--child--> Child Task`;

    // Should not throw and should sync successfully
    await expect(mdToSp(markdown, 'test-project')).resolves.not.toThrow();

    // Should NOT show error notifications for valid markdown
    expect(global.PluginAPI.showSnack).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ERROR' }),
    );
  });

  it('should tell what went wrong when a batch operation fails', async () => {
    (global.PluginAPI.batchUpdateForProject as jest.Mock).mockResolvedValue({
      success: false,
      errors: [{ operationIndex: 0, type: 'TASK_NOT_FOUND', message: 'Task not found' }],
    });

    const markdown = `- [ ] Task`;

    // The sync manager shows this message to the user
    await expect(mdToSp(markdown, 'test-project')).rejects.toThrow(
      'Batch operations failed: Op 0: Task not found',
    );
  });

  it('should continue plugin operation even after sync errors', async () => {
    const markdown = `- [ ] <!--invalid--> Task with issue`;

    // First call fails
    (global.PluginAPI.batchUpdateForProject as jest.Mock).mockRejectedValueOnce(
      new Error('Network error'),
    );

    await expect(mdToSp(markdown, 'test-project')).rejects.toThrow('Network error');

    // Plugin should still be functional - second call succeeds
    (global.PluginAPI.batchUpdateForProject as jest.Mock).mockResolvedValueOnce({
      success: true,
      createdTaskIds: {},
    });

    await expect(mdToSp(markdown, 'test-project')).resolves.not.toThrow();
  });
});
