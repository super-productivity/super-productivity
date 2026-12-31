import { Task } from '@super-productivity/plugin-api';
import { importContent } from '../__tests__/import-content';
import { convertTasksToMarkdown } from './sp-to-md';

describe('mdToSp with identified Markdown rows', () => {
  const projectId = 'p';
  const task = (id: string, extra: Partial<Task> = {}): Task => ({
    id,
    title: id.toUpperCase(),
    isDone: false,
    timeEstimate: 0,
    timeSpent: 0,
    tagIds: [],
    created: 0,
    projectId,
    subTaskIds: [],
    ...extra,
  });
  const parent = '- [ ] <!--p--> P';
  const batchUpdateForProject = jest.fn().mockResolvedValue({ success: true });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(PluginAPI.getAllProjects).mockResolvedValue([
      {
        id: projectId,
        title: 'Project',
        taskIds: ['p'],
        theme: {},
        backlogTaskIds: [],
        noteIds: [],
        advancedCfg: {},
      },
    ]);
    Object.assign(PluginAPI, { batchUpdateForProject });
  });

  it('warns without changing the parent or deleting its only four-space subtask', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([
        task('p', { subTaskIds: ['c'] }),
        task('c', { parentId: 'p' }),
      ]);

    await importContent(`${parent}\n    * [x] <!--c--> C`, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
    expect(PluginAPI.showSnack).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'WARNING' }),
    );
  });

  it('keeps multiple four-space malformed siblings under the same parent', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([
        task('p', { subTaskIds: ['c', 'd'] }),
        task('c', { parentId: 'p' }),
        task('d', { parentId: 'p' }),
      ]);

    await importContent(
      [parent, '    * [x] <!--c--> C', '    + [x] <!--d--> D'].join('\n'),
      projectId,
    );

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it('leaves deeper note lines with other comment IDs alone', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([task('p', { notes: '  * [x] <!--example--> Note' })]);

    await importContent(`${parent}\n    * [x] <!--example--> Note`, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
    expect(PluginAPI.showSnack).not.toHaveBeenCalled();
  });

  it('preserves parent notes after a malformed four-space child', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([
        task('p', { notes: 'Parent note', subTaskIds: ['c'] }),
        task('c', { parentId: 'p', notes: 'Child note' }),
      ]);

    await importContent(
      [parent, '    * [x] <!--c--> C', '      Child note', '  Parent note'].join('\n'),
      projectId,
    );

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it('preserves task-shaped parent notes with an unknown comment ID', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([
        task('p', { notes: '* [x] <!--example--> Note\nMore note text' }),
      ]);

    await importContent(
      [parent, '  * [x] <!--example--> Note', '  More note text'].join('\n'),
      projectId,
    );

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
    expect(PluginAPI.showSnack).not.toHaveBeenCalled();
  });

  it('does not use a blank-title sibling as the only four-space indentation evidence', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([
        task('p', { subTaskIds: ['c', 'd'] }),
        task('c', { parentId: 'p' }),
        task('d', { parentId: 'p' }),
      ]);

    await importContent(
      [parent, '  - [ ] <!--c-->', '    * [x] <!--d--> D'].join('\n'),
      projectId,
    );

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it.each(['* [x] <!--q--> Note', '- [ ] <!--q-->'])(
    'keeps note "%s" when another task has that ID in a valid row',
    async (note) => {
      jest
        .mocked(PluginAPI.getTasks)
        .mockResolvedValue([task('p', { notes: `${note}\nMore note text` }), task('q')]);

      await importContent(
        [parent, `  ${note}`, '  More note text', '- [ ] <!--q--> Q'].join('\n'),
        projectId,
      );

      expect(batchUpdateForProject).toHaveBeenCalledWith({
        projectId,
        operations: [{ type: 'reorder', taskIds: ['p', 'q'] }],
      });
      expect(PluginAPI.showSnack).not.toHaveBeenCalled();
    },
  );

  it('does not let an unindented malformed row shadow a valid row with the same ID', async () => {
    jest.mocked(PluginAPI.getTasks).mockResolvedValue([task('p')]);

    await importContent(['* [x] <!--p--> P', parent].join('\n'), projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it('still deletes a subtask after its identified row is removed', async () => {
    jest
      .mocked(PluginAPI.getTasks)
      .mockResolvedValue([
        task('p', { subTaskIds: ['c'] }),
        task('c', { parentId: 'p' }),
      ]);

    await importContent(parent, projectId);

    // Not with a `delete` operation, which the user could not take back
    expect(jest.mocked(PluginAPI.deleteTask).mock.calls).toEqual([['c']]);
    expect(batchUpdateForProject).not.toHaveBeenCalled();
  });

  it('does not wipe two-space-indented parent notes after a blank-title subtask', async () => {
    const spTasks = [
      task('p', { title: 'Parent', notes: '  indented parent note', subTaskIds: ['c'] }),
      task('c', { title: 'Child', parentId: 'p' }),
    ];
    jest.mocked(PluginAPI.getTasks).mockResolvedValue(spTasks);

    const markdown = convertTasksToMarkdown(spTasks).replace(
      '<!--c--> Child',
      '<!--c-->',
    );
    await importContent(markdown, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
    expect(PluginAPI.showSnack).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'WARNING' }),
    );
  });

  it('preserves multi-line parent notes when an indented line follows an unparsed subtask', async () => {
    const spTasks = [
      task('p', {
        title: 'Parent',
        notes: '  indented line\nplain line',
        subTaskIds: ['c'],
      }),
      task('c', { title: 'Child', parentId: 'p' }),
    ];
    jest.mocked(PluginAPI.getTasks).mockResolvedValue(spTasks);

    const markdown = convertTasksToMarkdown(spTasks).replace(
      '<!--c--> Child',
      '<!--c-->',
    );
    await importContent(markdown, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it('preserves both parent and subtask notes when four-space lines are ambiguous', async () => {
    const spTasks = [
      task('p', {
        title: 'Parent',
        notes: '  parent indented note',
        subTaskIds: ['c'],
      }),
      task('c', { title: 'Child', parentId: 'p', notes: 'child note' }),
    ];
    jest.mocked(PluginAPI.getTasks).mockResolvedValue(spTasks);

    const markdown = convertTasksToMarkdown(spTasks).replace(
      '<!--c--> Child',
      '<!--c-->',
    );
    await importContent(markdown, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it('does not wipe task-shaped indented parent notes after a blank-title subtask', async () => {
    const spTasks = [
      task('p', {
        title: 'Parent',
        notes: '  - [ ] nested checklist item',
        subTaskIds: ['c'],
      }),
      task('c', { title: 'Child', parentId: 'p' }),
    ];
    jest.mocked(PluginAPI.getTasks).mockResolvedValue(spTasks);

    const markdown = convertTasksToMarkdown(spTasks).replace(
      '<!--c--> Child',
      '<!--c-->',
    );
    await importContent(markdown, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [{ type: 'reorder', taskIds: ['p'] }],
    });
  });

  it('still allows clearing parent notes when no unparsed row is present', async () => {
    const spTasks = [
      task('p', { title: 'Parent', notes: '  indented parent note', subTaskIds: ['c'] }),
      task('c', { title: 'Child', parentId: 'p' }),
    ];
    jest.mocked(PluginAPI.getTasks).mockResolvedValue(spTasks);

    const markdown = convertTasksToMarkdown(spTasks)
      .split('\n')
      .filter((line) => !line.includes('indented parent note'))
      .join('\n');
    await importContent(markdown, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [
        { type: 'update', taskId: 'p', updates: { notes: '' } },
        { type: 'reorder', taskIds: ['p'] },
      ],
    });
  });

  it('still updates unambiguous two-space parent notes after a blank-title subtask', async () => {
    const spTasks = [
      task('p', { title: 'Parent', notes: 'Original note', subTaskIds: ['c'] }),
      task('c', { title: 'Child', parentId: 'p' }),
    ];
    jest.mocked(PluginAPI.getTasks).mockResolvedValue(spTasks);

    const markdown = convertTasksToMarkdown(spTasks)
      .replace('<!--c--> Child', '<!--c-->')
      .replace('Original note', 'Updated note');
    await importContent(markdown, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: [
        { type: 'update', taskId: 'p', updates: { notes: 'Updated note' } },
        { type: 'reorder', taskIds: ['p'] },
      ],
    });
  });
});
