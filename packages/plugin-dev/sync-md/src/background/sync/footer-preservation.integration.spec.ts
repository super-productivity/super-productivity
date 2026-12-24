import { Task } from '@super-productivity/plugin-api';
import { TaskBuilder } from '../__tests__/test-utils';
import { readTasksFile, writeTasksFile } from '../helper/file-utils';
import { parseMarkdownWithHeader } from './markdown-parser';
import { importContent } from '../__tests__/import-content';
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

      await importContent(file, CONFIG.projectId);
      await spToMd(CONFIG);

      expect(task.notes).toBe('');
      expect(file).toBe(`Title\n\n${TASK_LINE}\n${footer}`);
    },
  );

  it('keeps the footer when the last task is an unparsed row or a subtask', async () => {
    for (const row of ['- [-] <!--task-2--> Broken', '  - [ ] <!--task-2--> Sub']) {
      const { footer, tasks } = parseMarkdownWithHeader(
        `${TASK_LINE}\n${row}\n    note\n\nFooter\n  indented\n`,
      );
      expect(footer).toBe('\nFooter\n  indented\n');
      expect(tasks[0].notes).toBeUndefined();
    }
  });

  it('keeps indented text below the last task as its notes', () => {
    const { footer, tasks } = parseMarkdownWithHeader(`${TASK_LINE}\n  <!-- note -->\n`);
    expect(footer).toBeUndefined();
    expect(tasks[0].notes).toBe('<!-- note -->');
  });

  it('keeps every character of under-indented notes between tasks', () => {
    const { tasks } = parseMarkdownWithHeader(
      `${TASK_LINE}\nKeep this\n and this\n- [ ] Task 2`,
    );
    expect(tasks[0].notes).toBe('Keep this\nand this');
  });

  it('keeps the footer when all tasks are removed', async () => {
    file = `Title\n\n${TASK_LINE}\n\nFooter\n`;
    PluginAPI.getTasks = jest.fn(async () => []);

    await spToMd(CONFIG);
    await spToMd(CONFIG);

    expect(file).toBe('Title\n\n\nFooter\n');
  });

  it('keeps a footer with an empty checkbox when all tasks are removed', async () => {
    file = `${TASK_LINE}\n\n## Template\n- [ ]\n\nbye\n`;
    PluginAPI.getTasks = jest.fn(async () => []);

    await spToMd(CONFIG);
    await spToMd(CONFIG);

    expect(file).toBe('\n## Template\n- [ ]\n\nbye\n');
  });

  it('keeps an empty checkbox and the text below it in the header', async () => {
    const original = `Intro\n- [ ]\nmore\n${TASK_LINE}`;
    file = original;

    await spToMd(CONFIG);

    expect(file).toBe(original);
  });

  it('reads and writes files with Windows line endings', async () => {
    const original = `Title\r\n\r\n${TASK_LINE}\r\n  note\r\n\r\nFooter\r\n`;
    file = original;

    await importContent(file, CONFIG.projectId);
    await spToMd(CONFIG);

    expect(task.notes).toBe('note');
    expect(file).toBe(original);
  });

  it('does not double line endings of notes in files with Windows line endings', async () => {
    file = `${TASK_LINE}\r\n`;
    task = { ...task, notes: 'one\r\ntwo' } as Task;

    await spToMd(CONFIG);

    expect(file).toBe(`${TASK_LINE}\r\n  one\r\n  two`);
  });

  it('does not grow the file when a title contains a line break', async () => {
    file = `${TASK_LINE}\n\nFooter\n`;
    task = { ...task, title: 'Task 1\nmore' } as Task;

    await spToMd(CONFIG);
    await spToMd(CONFIG);

    expect(file).toBe(`${TASK_LINE} more\n\nFooter\n`);
  });

  it('keeps an empty checkbox and the text above it in the footer', async () => {
    const original = `${TASK_LINE}\n\n## Template\nfill in:\n- [ ]\n\nbye\n`;
    file = original;

    await importContent(file, CONFIG.projectId);
    await spToMd(CONFIG);

    expect(task.notes).toBe('');
    expect(file).toBe(original);
  });

  it('does not write the file when reading it fails', async () => {
    (readTasksFile as jest.Mock).mockRejectedValue(new Error('EACCES'));
    (writeTasksFile as jest.Mock).mockClear();

    await expect(spToMd(CONFIG)).rejects.toThrow('EACCES');

    expect(writeTasksFile).not.toHaveBeenCalled();
  });
});
