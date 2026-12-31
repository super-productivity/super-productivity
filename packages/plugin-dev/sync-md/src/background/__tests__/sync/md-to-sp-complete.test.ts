import { importContent } from '../import-content';
import { parseMarkdownWithHeader } from '../../sync/markdown-parser';
import { generateTaskOperations } from '../../sync/generate-task-operations';
import { Task } from '@super-productivity/plugin-api';

// Mock dependencies
jest.mock('../../sync/markdown-parser');
jest.mock('../../sync/generate-task-operations');

// Mock PluginAPI
const mockPluginAPI = {
  getTasks: jest.fn(),
  batchUpdateForProject: jest.fn(),
  getAllProjects: jest.fn(),
  log: {
    critical: jest.fn(),
    err: jest.fn(),
    error: jest.fn(),
    log: jest.fn(),
    normal: jest.fn(),
    info: jest.fn(),
    verbose: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
  },
  persistDataSynced: jest.fn(),
  loadSyncedData: jest.fn(),
  showSnack: jest.fn(),
};

(global as any).PluginAPI = mockPluginAPI;

describe('MD to SP Sync - Complete Tests', () => {
  const mockProjectId = 'test-project';
  const mockMarkdownContent = `- [ ] Task 1
  - [ ] Subtask 1
- [x] Task 2`;

  beforeEach(() => {
    jest.clearAllMocks();

    // Setup default mocks
    mockPluginAPI.getTasks.mockResolvedValue([]);
    mockPluginAPI.batchUpdateForProject.mockResolvedValue({
      success: true,
      createdTaskIds: {},
    });
    mockPluginAPI.getAllProjects.mockResolvedValue([
      { id: mockProjectId, title: 'Test Project' },
    ]);
  });

  describe('mdToSp', () => {
    it('should successfully sync markdown to SP', async () => {
      const mockParsedTasks = [
        {
          id: 'task1',
          title: 'Task 1',
          completed: false,
          isSubtask: false,
          parentId: null,
        },
        {
          id: 'subtask1',
          title: 'Subtask 1',
          completed: false,
          isSubtask: true,
          parentId: 'task1',
        },
        {
          id: 'task2',
          title: 'Task 2',
          completed: true,
          isSubtask: false,
          parentId: null,
        },
      ];

      const mockOperations = [
        { type: 'create', data: { title: 'Task 1', projectId: mockProjectId } },
        {
          type: 'create',
          data: { title: 'Subtask 1', projectId: mockProjectId, parentId: 'task1' },
        },
        {
          type: 'create',
          data: { title: 'Task 2', projectId: mockProjectId, isDone: true },
        },
      ];

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: mockParsedTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue(mockOperations);

      await importContent(mockMarkdownContent, mockProjectId);

      expect(parseMarkdownWithHeader).toHaveBeenCalledWith(mockMarkdownContent, []);
      expect(mockPluginAPI.getTasks).toHaveBeenCalledWith();
      expect(generateTaskOperations).toHaveBeenCalledWith(
        mockParsedTasks,
        [],
        mockProjectId,
      );
      expect(mockPluginAPI.batchUpdateForProject).toHaveBeenCalledWith({
        projectId: mockProjectId,
        operations: mockOperations,
      });
    });

    it('should handle empty markdown content', async () => {
      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: [],
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([]);

      await importContent('', mockProjectId);

      expect(parseMarkdownWithHeader).toHaveBeenCalledWith('', []);
      // batchUpdateForProject won't be called with empty operations
      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle markdown with only whitespace', async () => {
      const whitespaceContent = '   \n\n   \t   ';

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: [],
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([]);

      await importContent(whitespaceContent, mockProjectId);

      expect(parseMarkdownWithHeader).toHaveBeenCalledWith(whitespaceContent, []);
      // batchUpdateForProject won't be called with empty operations
      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle existing tasks in SP', async () => {
      const existingTasks: Task[] = [
        {
          id: 'existing1',
          title: 'Existing Task',
          isDone: false,
          projectId: mockProjectId,
        } as Task,
      ];

      const mockParsedTasks = [
        {
          id: 'existing1',
          title: 'Updated Task',
          completed: true,
          isSubtask: false,
          parentId: null,
        },
        {
          id: 'new1',
          title: 'New Task',
          completed: false,
          isSubtask: false,
          parentId: null,
        },
      ];

      const mockOperations = [
        {
          type: 'update',
          taskId: 'existing1',
          updates: { title: 'Updated Task', isDone: true },
        },
        { type: 'create', data: { title: 'New Task', projectId: mockProjectId } },
      ];

      mockPluginAPI.getTasks.mockResolvedValue(existingTasks);
      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: mockParsedTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue(mockOperations);

      await importContent(mockMarkdownContent, mockProjectId);

      expect(generateTaskOperations).toHaveBeenCalledWith(
        mockParsedTasks,
        existingTasks,
        mockProjectId,
      );
    });

    it('should handle project not found', async () => {
      mockPluginAPI.getAllProjects.mockResolvedValue([]);

      await expect(importContent(mockMarkdownContent, mockProjectId)).rejects.toThrow(
        'Project test-project not found',
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
      expect(mockPluginAPI.showSnack).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ERROR',
          msg: expect.stringContaining('Project test-project not found'),
        }),
      );
    });

    it('should handle getTasks error', async () => {
      const error = new Error('Failed to get tasks');

      mockPluginAPI.getTasks.mockRejectedValue(error);

      await expect(importContent(mockMarkdownContent, mockProjectId)).rejects.toThrow(
        error,
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle parseMarkdown error', async () => {
      const error = new Error('Parse error');

      (parseMarkdownWithHeader as jest.Mock).mockImplementation(() => {
        throw error;
      });

      await expect(importContent(mockMarkdownContent, mockProjectId)).rejects.toThrow(
        error,
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle batchUpdateForProject error', async () => {
      const error = new Error('Update failed');
      const parsedTasks = [
        {
          id: 'task1',
          title: 'Task 1',
          completed: false,
          isSubtask: false,
          parentId: null,
        },
      ];

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: parsedTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([
        { type: 'create', data: { title: 'test' } },
      ]);
      mockPluginAPI.batchUpdateForProject.mockRejectedValue(error);

      await expect(importContent(mockMarkdownContent, mockProjectId)).rejects.toThrow(
        error,
      );
    });

    it('should handle very large markdown content', async () => {
      const largeTasks = Array.from({ length: 1000 }, (_, i) => ({
        id: `task${i}`,
        title: `Task ${i}`,
        completed: i % 2 === 0,
        isSubtask: false,
        parentId: null,
      }));

      const largeOperations = largeTasks.map((task) => ({
        type: 'create' as const,
        data: {
          title: task.title,
          projectId: mockProjectId,
          isDone: task.completed,
        },
      }));

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: largeTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue(largeOperations);

      await importContent('large content', mockProjectId);

      expect(mockPluginAPI.batchUpdateForProject).toHaveBeenCalledWith({
        projectId: mockProjectId,
        operations: largeOperations,
      });
    });

    it('should preserve task order from markdown', async () => {
      const orderedTasks = [
        {
          id: 'task3',
          title: 'Third',
          completed: false,
          isSubtask: false,
          parentId: null,
          line: 2,
        },
        {
          id: 'task1',
          title: 'First',
          completed: false,
          isSubtask: false,
          parentId: null,
          line: 0,
        },
        {
          id: 'task2',
          title: 'Second',
          completed: false,
          isSubtask: false,
          parentId: null,
          line: 1,
        },
      ];

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: orderedTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockImplementation((tasks) => {
        // Verify tasks are passed in the correct order
        expect(tasks).toEqual(orderedTasks);
        return [];
      });

      await importContent(mockMarkdownContent, mockProjectId);

      expect(generateTaskOperations).toHaveBeenCalled();
    });

    it('should handle tasks with special characters', async () => {
      const specialTasks = [
        {
          id: 'task1',
          title: 'Task with "quotes"',
          completed: false,
          isSubtask: false,
          parentId: null,
        },
        {
          id: 'task2',
          title: 'Task with <html> tags',
          completed: false,
          isSubtask: false,
          parentId: null,
        },
        {
          id: 'task3',
          title: 'Task with emoji 🚀',
          completed: false,
          isSubtask: false,
          parentId: null,
        },
      ];

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: specialTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([]);

      await importContent(mockMarkdownContent, mockProjectId);

      expect(generateTaskOperations).toHaveBeenCalledWith(
        specialTasks,
        [],
        mockProjectId,
      );
    });

    // The app knows two levels, so a third one must not get a subtask as its parent
    it('should make a task below a subtask a top-level task', async () => {
      const nestedTasks = [
        { id: 'root', title: 'Root', completed: false, isSubtask: false, parentId: null },
        {
          id: 'child1',
          title: 'Child 1',
          completed: false,
          isSubtask: true,
          parentId: 'root',
        },
        {
          id: 'child2',
          title: 'Child 2',
          completed: false,
          isSubtask: true,
          parentId: 'root',
        },
        {
          id: 'grandchild',
          title: 'Grandchild',
          completed: false,
          isSubtask: true,
          parentId: 'child1',
        },
      ];

      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: nestedTasks,
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([]);

      await importContent(mockMarkdownContent, mockProjectId);

      expect(generateTaskOperations).toHaveBeenCalledWith(
        [
          ...nestedTasks.slice(0, 3),
          expect.objectContaining({
            id: 'grandchild',
            isSubtask: false,
            parentId: null,
          }),
        ],
        [],
        mockProjectId,
      );
    });

    it('should keep the task of an unparsed row', async () => {
      const unparsedRows = [{ id: 'task1', title: '', line: 0 }];
      const task = { id: 'task1', title: 'Kept', isDone: true, projectId: mockProjectId };
      mockPluginAPI.getTasks.mockResolvedValue([task]);
      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: [],
        unparsedRows,
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([]);

      await importContent(mockMarkdownContent, mockProjectId);

      expect(generateTaskOperations).toHaveBeenCalledWith(
        [expect.objectContaining({ id: 'task1', title: 'Kept', completed: true })],
        [task],
        mockProjectId,
      );
    });

    it('should skip sync when no operations are needed', async () => {
      (parseMarkdownWithHeader as jest.Mock).mockReturnValue({
        tasks: [],
        unparsedRows: [],
        errors: [],
      });
      (generateTaskOperations as jest.Mock).mockReturnValue([]);

      await importContent(mockMarkdownContent, mockProjectId);

      // batchUpdateForProject should not be called with empty operations
      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
    });

    it('should handle null projectId gracefully', async () => {
      await expect(importContent(mockMarkdownContent, null as any)).rejects.toThrow(
        'Project null not found',
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
      expect(mockPluginAPI.showSnack).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ERROR',
          msg: expect.stringContaining('Project null not found'),
        }),
      );
    });

    it('should handle undefined projectId gracefully', async () => {
      await expect(importContent(mockMarkdownContent, undefined as any)).rejects.toThrow(
        'Project undefined not found',
      );

      expect(mockPluginAPI.batchUpdateForProject).not.toHaveBeenCalled();
      expect(mockPluginAPI.showSnack).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ERROR',
          msg: expect.stringContaining('Project undefined not found'),
        }),
      );
    });
  });
});
