import { Task } from '@super-productivity/plugin-api';
import { mdToSp } from './md-to-sp';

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

    await mdToSp(`${parent}\n    * [x] <!--c--> C`, projectId);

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

    await mdToSp(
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

    await mdToSp(`${parent}\n    * [x] <!--example--> Note`, projectId);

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

    await mdToSp(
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

    await mdToSp(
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

    await mdToSp(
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

      await mdToSp(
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

    await mdToSp(['* [x] <!--p--> P', parent].join('\n'), projectId);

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

    await mdToSp(parent, projectId);

    expect(batchUpdateForProject).toHaveBeenCalledWith({
      projectId,
      operations: expect.arrayContaining([{ type: 'delete', taskId: 'c' }]),
    });
  });
});
