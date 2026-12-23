import { Task } from '@super-productivity/plugin-api';
import { TaskBuilder } from '../__tests__/test-utils';
import { readTasksFile, writeTasksFile } from '../helper/file-utils';
import { mdToSp } from './md-to-sp';
import { spToMd } from './sp-to-md';

jest.mock('../helper/file-utils');

const CONFIG = { filePath: '/test/tasks.md', projectId: 'test-project' };
const TASK_LINE = '- [ ] <!--task-1--> Task 1';

describe('Footer preservation (#4751)', () => {
  let task: Task;
  let file: string;

  beforeEach(() => {
    task = new TaskBuilder().withId('task-1').withTitle('Task 1').build();
    (readTasksFile as jest.Mock).mockImplementation(async () => file);
    (writeTasksFile as jest.Mock).mockImplementation(async (_path, content) => {
      file = content;
    });
    PluginAPI.getTasks = jest.fn(async () => [task]);
    PluginAPI.getAllProjects = jest.fn(async () => [
      { id: 'test-project', title: 'Test', taskIds: ['task-1'] },
    ]) as unknown as typeof PluginAPI.getAllProjects;
    PluginAPI.batchUpdateForProject = jest.fn(async ({ operations }) => {
      for (const op of operations) {
        if (op.type === 'update') {
          task = { ...task, ...op.updates } as Task;
        }
      }
      return { success: true, createdTaskIds: {} };
    });
  });

  it.each([
    ['HTML comments', '\n<!-- Local Variables: -->\n<!-- End: -->\n'],
    ['plain text', '\n## Reference\n\nSee the wiki.\n'],
  ])(
    'keeps %s below the task list out of the tasks and in the file',
    async (_, footer) => {
      file = `Title\n\n${TASK_LINE}\n${footer}`;

      await mdToSp(file, CONFIG.projectId);
      await spToMd(CONFIG);

      expect(task.notes).toBe('');
      expect(file).toBe(`Title\n\n${TASK_LINE}\n${footer}`);
    },
  );
});
