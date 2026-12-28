import { Task } from '@super-productivity/plugin-api';
import { spToMd } from '../../sync/sp-to-md';
import { mdToSp } from '../../sync/md-to-sp';
import { verifySyncState } from '../../sync/verify-sync';
import { LocalUserCfg } from '../../local-config';
import * as fileUtils from '../../helper/file-utils';

jest.mock('../../helper/file-utils');

const config: LocalUserCfg = { filePath: '/test/tasks.md', projectId: 'p1' };

const createTask = (id: string): Task =>
  ({ id, title: id, isDone: false, projectId: 'p1', parentId: null }) as Task;

describe('backlog tasks', () => {
  const batchUpdateForProject = jest.fn();
  let file = '';
  let taskIds: string[];

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation();
    batchUpdateForProject.mockReset().mockResolvedValue({ success: true });
    file = '';
    taskIds = ['now'];
    (fileUtils.readTasksFile as jest.Mock).mockImplementation(async () => file);
    (fileUtils.writeTasksFile as jest.Mock).mockImplementation(
      async (_path: string, content: string) => {
        file = content;
      },
    );
    (global as any).PluginAPI = {
      getTasks: async () => [createTask('later'), createTask('now')],
      getAllProjects: async () => [
        { id: 'p1', title: 'P', taskIds, backlogTaskIds: ['later'] },
      ],
      batchUpdateForProject,
      showSnack: jest.fn(),
    };
  });

  afterEach(() => jest.restoreAllMocks());

  it('should be written to the file, below the regular tasks', async () => {
    await spToMd(config);

    expect(file).toBe('- [ ] <!--now--> now\n- [ ] <!--later--> later');
  });

  // Up to v20.4 every batch update added the backlog tasks to the regular list.
  // A second line with the same ID comes back as a new task.
  it('should be written once when the regular list has them too', async () => {
    taskIds = ['now', 'later'];

    await spToMd(config);

    expect(file).toBe('- [ ] <!--now--> now\n- [ ] <!--later--> later');
  });

  // The sync back deletes every project task that the file does not have.
  it('should not be deleted by the next edit of the file', async () => {
    await spToMd(config);
    await mdToSp(file.replace('> now', '> now, edited'), 'p1');

    const { operations } = batchUpdateForProject.mock.calls[0][0];
    expect(operations).toContainEqual({
      type: 'update',
      taskId: 'now',
      updates: { title: 'now, edited' },
    });
    expect(operations.filter((op: { type: string }) => op.type === 'delete')).toEqual([]);
  });

  it('should count as in sync after they are written', async () => {
    await spToMd(config);

    expect(await verifySyncState(config)).toEqual({ isInSync: true, differences: [] });
  });
});
