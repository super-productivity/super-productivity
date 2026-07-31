import type { PluginAPI, Tag } from '@super-productivity/plugin-api';
import { describe, expect, it, vi } from 'vitest';
import type { VantaManagerItem } from '../domain/vanta-item';
import { TaskImportService } from './task-import.service';

type TaskImportApi = Pick<
  PluginAPI,
  | 'addTag'
  | 'addTask'
  | 'getAllTags'
  | 'getArchivedTasks'
  | 'getTasks'
  | 'selectTask'
  | 'showSnack'
  | 'updateTask'
>;

describe('TaskImportService', () => {
  it('sets Vanta due dates as task deadlines instead of planned dates', async () => {
    const api = createApi();
    const service = new TaskImportService(api as unknown as PluginAPI);

    await service.createTaskFromVantaItem(createVantaItem());

    const addTaskArg = api.addTask.mock.calls[0]?.[0];
    expect(addTaskArg).toEqual({
      title: '[Vanta] Default security group in VPC has no inbound or outbound rules (AWS)',
      notes: expect.stringContaining('Deadline: 2026-08-25'),
      tagIds: ['tag-vanta'],
    });
    expect(addTaskArg).not.toHaveProperty('dueDay');
    expect(addTaskArg).not.toHaveProperty('deadlineDay');
    expect(api.updateTask).toHaveBeenCalledWith('created-task', {
      deadlineDay: '2026-08-25',
    });
  });
});

const createApi = () =>
  ({
    addTag: vi.fn<TaskImportApi['addTag']>().mockResolvedValue('tag-vanta'),
    addTask: vi.fn<TaskImportApi['addTask']>().mockResolvedValue('created-task'),
    getAllTags: vi.fn<TaskImportApi['getAllTags']>().mockResolvedValue([createVantaTag()]),
    getArchivedTasks: vi.fn<TaskImportApi['getArchivedTasks']>().mockResolvedValue([]),
    getTasks: vi.fn<TaskImportApi['getTasks']>().mockResolvedValue([]),
    selectTask: vi.fn<TaskImportApi['selectTask']>().mockResolvedValue(undefined),
    showSnack: vi.fn<TaskImportApi['showSnack']>(),
    updateTask: vi.fn<TaskImportApi['updateTask']>().mockResolvedValue(undefined),
  }) satisfies TaskImportApi;

const createVantaTag = (): Tag => ({
  id: 'tag-vanta',
  title: 'Vanta',
  color: null,
  created: 0,
  taskIds: [],
  theme: null,
  advancedCfg: null,
});

const createVantaItem = (): VantaManagerItem => ({
  externalId: 'test-default-sg',
  kind: 'test',
  title: 'Default security group in VPC has no inbound or outbound rules (AWS)',
  description: 'Default security groups should block all traffic.',
  status: 'NEEDS_ATTENTION',
  severity: 'medium',
  dueAt: '2026-08-25',
  externalUrl: 'https://app.vanta.com/tests/test-default-sg',
  owner: 'Engineering',
  testMode: 'Automated',
  failingEntityCount: 2,
  failingEntityLabel: 'AWS Security Groups',
  isOpen: true,
});
