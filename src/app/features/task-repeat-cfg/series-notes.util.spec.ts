import { DEFAULT_TASK, Task } from '../tasks/task.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { getNotesUpdatesForOpenCopies, toSeriesNotes } from './series-notes.util';

describe('series notes', () => {
  it('stores a checklist with nothing ticked', () => {
    expect(toSeriesNotes('- [x] Milk\n- [ ] Bread\n')).toBe('- [ ] Milk\n- [ ] Bread');
    expect(toSeriesNotes(undefined)).toBe('');
  });

  describe('getNotesUpdatesForOpenCopies', () => {
    const cfg = { id: 'cfg', notes: '- [ ] Milk' };
    const copy = (id: string, changes: Partial<Task> = {}): Task => ({
      ...DEFAULT_TASK,
      id,
      projectId: '',
      repeatCfgId: 'cfg',
      notes: '- [ ] Milk',
      ...changes,
    });
    const updatedIds = (tasks: Task[], notes: string | undefined): string[] =>
      getNotesUpdatesForOpenCopies(cfg, tasks, notes).map(
        ({ task }) => task.id as string,
      );

    it('updates only open copies that still have the notes of the series', () => {
      const tasks = [
        copy('untouched'),
        copy('whitespace', { notes: '- [ ] Milk\n' }),
        copy('edited', { notes: '- [ ] Milk\n- [ ] Tea' }),
        copy('ticked', { notes: '- [x] Milk' }),
        copy('done', { isDone: true }),
        copy('other', { repeatCfgId: 'other-cfg' }),
        copy('sub', { parentId: 'untouched' }),
      ];
      expect(updatedIds(tasks, '- [ ] Bread')).toEqual(['untouched', 'whitespace']);
      expect(getNotesUpdatesForOpenCopies(cfg, tasks, '- [ ] Bread')[0]).toEqual(
        TaskSharedActions.updateTask({
          task: { id: 'untouched', changes: { notes: '- [ ] Bread' } },
        }),
      );
    });

    it('gives an empty copy the first notes and clears them again', () => {
      const empty = copy('empty', { notes: undefined });
      expect(
        getNotesUpdatesForOpenCopies({ id: 'cfg', notes: undefined }, [empty], 'New'),
      ).toHaveSize(1);
      expect(
        getNotesUpdatesForOpenCopies(cfg, [copy('a')], undefined)[0].task.changes,
      ).toEqual({ notes: '' });
    });
  });
});
