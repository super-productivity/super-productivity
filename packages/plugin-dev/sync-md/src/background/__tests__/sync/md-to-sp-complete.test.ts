import { mdToSp } from '../../sync/md-to-sp';
import { Task } from '@super-productivity/plugin-api';

// Mock PluginAPI
const mockPluginAPI = {
  getTasks: jest.fn(),
  getArchivedTasks: jest.fn(),
  batchUpdateForProject: jest.fn(),
  getAllProjects: jest.fn(),
  deleteTask: jest.fn(),
  showSnack: jest.fn(),
};

(global as any).PluginAPI = mockPluginAPI;

describe('MD to SP Sync - Complete Tests', () => {
  const mockProjectId = 'test-project';
  const mockMarkdownContent = `- [ ] Task 1
  - [ ] Subtask 1
- [x] Task 2`;

  const setTasks = (...tasks: Partial<Task>[]): void => {
    mockPluginAPI.getTasks.mockResolvedValue(
      tasks.map((task) => ({
        title: '',
        isDone: false,
        notes: '',
        parentId: null,
        subTaskIds: [],
        projectId: mockProjectId,
        ...task,
      })),
    );
    mockPluginAPI.getAllProjects.mockResolvedValue([
      {
        id: mockProjectId,
        title: 'Test Project',
        taskIds: tasks.filter((task) => !task.parentId).map((task) => task.id),
        backlogTaskIds: [],
      },
    ]);
  };

  const getSentOperations = (): any[] => {
    expect(mockPluginAPI.batchUpdateForProject).toHaveBeenCalledTimes(1);
    const { projectId, operations } =
      mockPluginAPI.batchUpdateForProject.mock.calls[0][0];
    expect(projectId).toBe(mockProjectId);
    return operations;
  };

  beforeEach(() => {
    jest.clearAllMocks();

    // Setup default mocks
    setTasks();
    mockPluginAPI.getArchivedTasks.mockResolvedValue([]);
    mockPluginAPI.batchUpdateForProject.mockResolvedValue({
      success: true,
      createdTaskIds: {},
    });
  });

  describe('mdToSp', () => {
    it('should successfully sync markdown to SP', async () => {
      await mdToSp(mockMarkdownContent, mockProjectId);

      expect(getSentOperations()).toEqual([
        { type: 'create', tempId: 'temp_0', data: { title: 'Task 1', isDone: false } },
        {
          type: 'create',
          tempId: 'temp_1',
          data: { title: 'Subtask 1', isDone: false, parentId: 'temp_0' },
        },
        { type: 'create', tempId: 'temp_2', data: { title: 'Task 2', isDone: true } },
        { type: 'reorder', taskIds: ['temp_0', 'temp_2'] },
      ]);
      expect(mockPluginAPI.showSnack).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'SUCCESS' }),
      );
    });

    it.each([
      ['empty markdown content', ''],
      ['markdown with only whitespace', '   \n\n   \t   '],
    ])('should handle %s', async (_, content) => {
      setTasks({ id: 'existing1', title: 'Existing Task' });

      await mdToSp(content, mockProjectId);

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
      expect(mockPluginAPI.deleteTask).not.toHaveBeenCalled();
    });

    it('should handle existing tasks in SP', async () => {
      setTasks({ id: 'existing1', title: 'Existing Task' });

      await mdToSp(
        `- [x] <!--existing1--> Updated Task
- [ ] New Task`,
        mockProjectId,
      );

      expect(getSentOperations()).toEqual([
        { type: 'create', tempId: 'temp_1', data: { title: 'New Task', isDone: false } },
        {
          type: 'update',
          taskId: 'existing1',
          updates: { title: 'Updated Task', isDone: true },
        },
        { type: 'reorder', taskIds: ['existing1', 'temp_1'] },
      ]);
    });

    it('should handle project not found', async () => {
      mockPluginAPI.getAllProjects.mockResolvedValue([]);

      await expect(mdToSp(mockMarkdownContent, mockProjectId)).rejects.toThrow(
        'Project test-project not found',
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle getTasks error', async () => {
      const error = new Error('Failed to get tasks');

      mockPluginAPI.getTasks.mockRejectedValue(error);

      await expect(mdToSp(mockMarkdownContent, mockProjectId)).rejects.toThrow(error);

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle batchUpdateForProject error', async () => {
      const error = new Error('Update failed');
      setTasks({ id: 'removed1', title: 'Removed Task' });
      mockPluginAPI.batchUpdateForProject.mockRejectedValue(error);

      await expect(
        mdToSp(mockMarkdownContent, mockProjectId, '- [ ] <!--removed1--> Removed Task'),
      ).rejects.toThrow(error);

      // Nothing is deleted for a note that was only imported in part
      expect(mockPluginAPI.deleteTask).not.toHaveBeenCalled();
    });

    it('should handle very large markdown content', async () => {
      const titles = Array.from({ length: 1000 }, (_, i) => `Task ${i}`);

      await mdToSp(titles.map((title) => `- [ ] ${title}`).join('\n'), mockProjectId);

      const operations = getSentOperations();
      expect(operations).toHaveLength(1001); // One for each row and the order
      expect(operations.slice(0, -1).map((op) => op.data.title)).toEqual(titles);
      expect(operations.at(-1).taskIds).toHaveLength(1000);
    });

    it('should preserve task order from markdown', async () => {
      setTasks(
        { id: 'task1', title: 'First' },
        { id: 'task2', title: 'Second' },
        { id: 'task3', title: 'Third' },
      );

      await mdToSp(
        `- [ ] <!--task3--> Third
- [ ] <!--task1--> First
- [ ] <!--task2--> Second`,
        mockProjectId,
      );

      expect(getSentOperations()).toEqual([
        { type: 'reorder', taskIds: ['task3', 'task1', 'task2'] },
      ]);
    });

    it('should handle tasks with special characters', async () => {
      await mdToSp(
        `- [ ] Task with "quotes"
- [ ] Task with <html> tags
- [ ] Task with emoji 🚀`,
        mockProjectId,
      );

      expect(
        getSentOperations()
          .slice(0, -1)
          .map((op) => op.data.title),
      ).toEqual(['Task with "quotes"', 'Task with <html> tags', 'Task with emoji 🚀']);
    });

    it('should handle deeply nested tasks', async () => {
      await mdToSp(
        `- [ ] Root
  - [ ] Child 1
    - [ ] Grandchild
  - [ ] Child 2`,
        mockProjectId,
      );

      // The app gets two levels, the third one stays a checklist in the subtask's note
      expect(getSentOperations().slice(0, -1)).toEqual([
        { type: 'create', tempId: 'temp_0', data: { title: 'Root', isDone: false } },
        {
          type: 'create',
          tempId: 'temp_1',
          data: {
            title: 'Child 1',
            isDone: false,
            parentId: 'temp_0',
            notes: '- [ ] Grandchild',
          },
        },
        {
          type: 'create',
          tempId: 'temp_3',
          data: { title: 'Child 2', isDone: false, parentId: 'temp_0' },
        },
      ]);
    });

    it('should leave a task alone while its row has no title', async () => {
      setTasks({ id: 'task1', title: 'Task 1' });

      await mdToSp('- [ ] <!--task1-->', mockProjectId, '- [ ] <!--task1--> Task 1');

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
      expect(mockPluginAPI.deleteTask).not.toHaveBeenCalled();
      expect(mockPluginAPI.showSnack).toHaveBeenCalledWith({
        type: 'WARNING',
        msg: "Sync.md: Can't read the task in line 1. It stays as it is in the app.",
      });
    });

    it('should skip sync when no operations are needed', async () => {
      setTasks({ id: 'task1', title: 'Task 1' });

      await mdToSp('- [ ] <!--task1--> Task 1', mockProjectId);

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
      expect(mockPluginAPI.showSnack).not.toHaveBeenCalled();
    });

    it.each([null, undefined])('should handle projectId %s gracefully', async (id) => {
      await expect(mdToSp(mockMarkdownContent, id as any)).rejects.toThrow(
        `Project ${id} not found`,
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });
  });
});
