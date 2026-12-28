import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';

jest.mock('../helper/file-utils');

describe('Importing and exporting keeps all tasks and notes', () => {
  const createApp = createAppSimulator();
  let app: AppSimulator;

  const lines = (...rows: string[]): string => rows.join('\n');
  const withoutIds = (file: string): string => file.replace(/<!--id\d+--> /g, '');

  const importNew = async (file: string): Promise<void> => {
    app.file = file;
    await app.importFile();
  };

  const importWithIds = async (...rows: string[]): Promise<void> => {
    await importNew(lines(...rows));
    await app.exportFile();
  };

  /** Sync the file, expect these rows, and expect more syncs to change nothing. */
  const expectSynced = async (...rows: string[]): Promise<void> => {
    await app.importFile();
    await app.exportFile();
    expect(withoutIds(app.file)).toBe(lines(...rows));

    const file = app.file;
    const tasks = app.getTasks();
    for (let i = 0; i < 2; i++) {
      await app.importFile();
      await app.exportFile();
    }
    expect(app.file).toBe(file);
    expect(app.getTasks()).toEqual(tasks);
  };

  beforeEach(() => {
    app = createApp();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  describe('file without IDs', () => {
    it('keeps subtasks with the same title under different parents', async () => {
      const rows = ['- [ ] A', '  - [ ] Review', '    a', '- [ ] B', '  - [ ] Review'];
      await importNew(lines(...rows));
      const before = app.getTasks();

      await expectSynced(...rows);

      expect(app.getTasks()).toEqual(before);
    });

    it('keeps top-level tasks and subtasks with the same title', async () => {
      const rows = ['- [ ] A', '  - [ ] Review', '- [ ] Review', '- [ ] Review'];
      await importNew(lines(...rows));
      const before = app.getTasks();

      await expectSynced(...rows);

      expect(app.getTasks()).toEqual(before);
    });

    it('keeps the subtasks of a renamed parent', async () => {
      await importNew(
        lines('- [ ] A', '  - [ ] One', '    note', '  - [ ] Two', '- [ ] B'),
      );
      const one = app.find('One')!;
      app.setTask(one.id, { timeSpent: 5 });

      app.file = app.file.replace('A', 'A renamed');
      await expectSynced(
        '- [ ] A renamed',
        '  - [ ] One',
        '    note',
        '  - [ ] Two',
        '- [ ] B',
      );

      expect(app.find('One', 'A renamed')).toMatchObject({ id: one.id, timeSpent: 5 });
    });

    it('keeps the order when a renamed parent also gets a new subtask', async () => {
      await importNew(lines('- [ ] A', '  - [ ] One', '  - [ ] Two'));

      app.file = lines('- [ ] A2', '  - [ ] Two', '  - [ ] New', '  - [ ] One');
      await expectSynced('- [ ] A2', '  - [ ] Two', '  - [ ] New', '  - [ ] One');
    });

    it('keeps same-title subtasks when both parents are renamed', async () => {
      await importNew(lines('- [ ] A', '  - [ ] Review', '- [ ] B', '  - [ ] Review'));

      app.file = lines('- [ ] A2', '  - [ ] Review', '- [ ] B2', '  - [ ] Review');
      await expectSynced('- [ ] A2', '  - [ ] Review', '- [ ] B2', '  - [ ] Review');
    });
  });

  describe('file with IDs', () => {
    const row = (title: string): string =>
      app.file.split('\n').find((line) => line.endsWith(` ${title}`))!;

    it('keeps a subtask moved below a new parent when the old parent is removed', async () => {
      await importWithIds('- [ ] Old', '  - [ ] Sub', '    note', '- [ ] Last');
      const id = app.find('Sub')!.id;

      app.file = lines('- [ ] New', row('Sub'), '    note', row('Last'));
      await expectSynced('- [ ] New', '  - [ ] Sub', '    note', '- [ ] Last');

      expect(app.find('Sub', 'New')!.id).toBe(id);
      expect(app.find('Old')).toBeUndefined();
    });

    it('keeps a subtask moved to an existing parent when the old parent is removed', async () => {
      await importWithIds('- [ ] Old', '  - [ ] Sub', '  - [ ] Gone', '- [ ] Other');

      app.file = lines(row('Other'), row('Sub'));
      await expectSynced('- [ ] Other', '  - [ ] Sub');

      expect(app.getTasks()).toHaveLength(2);
    });

    it('keeps a subtask made top-level when its parent is removed', async () => {
      await importWithIds('- [ ] First', '- [ ] Old', '  - [ ] Sub');

      app.file = lines(row('Sub').trim(), row('First'));
      await expectSynced('- [ ] Sub', '- [ ] First');
    });

    it('does not take over a top-level task for a new subtask with its title', async () => {
      await importWithIds('- [ ] A', '- [ ] Review');
      const review = app.find('Review')!;

      app.file = lines(row('A'), '  - [ ] Review', row('Review'));
      await expectSynced('- [ ] A', '  - [ ] Review', '- [ ] Review');

      expect(app.getTasks()).toHaveLength(3);
      expect(app.getTasks().find((t) => t.id === review.id)!.parentId).toBeUndefined();
    });

    it('keeps subtasks of a parent whose ID the app does not know', async () => {
      app.file = lines('- [ ] <!--gone--> A', '  - [ ] <!--gone2--> Sub');
      await expectSynced('- [ ] A', '  - [ ] Sub');
    });

    it('lists each new or moved subtask once when the app splits a large batch', async () => {
      const titles = Array.from({ length: 60 }, (_, i) => `Task ${i}`);
      await importWithIds('- [ ] A', '- [ ] B', ...titles.map((t) => `- [ ] ${t}`));
      const added = titles.map((_, i) => `  - [ ] New ${i}`);
      const moved = titles.map((title) => `  ${row(title)}`);

      app.file = lines(
        row('A').replace(' A', ' A2'),
        ...added,
        row('B').replace(' B', ' B2'),
        ...moved,
      );
      await expectSynced('- [ ] A2', ...added, '- [ ] B2', ...moved.map(withoutIds));

      expect(app.getTasks()).toHaveLength(122);
    });

    it('sends one batch for changes that need no extra step', async () => {
      await importWithIds('- [ ] A', '  - [ ] Sub', '- [ ] B');
      const before = app.batchCount;

      app.file = lines(row('A'), row('B'), row('Sub'), '  - [ ] New', '- [ ] C');
      await app.importFile();
      expect(app.batchCount).toBe(before + 1);
    });
  });

  describe('parent notes', () => {
    it('keeps the notes of a parent with subtasks', async () => {
      const rows = ['- [ ] A', '  a', '    code', '  - [ ] Sub', '    s', '- [ ] B'];
      await importNew(lines(...rows));

      await expectSynced(...rows);

      expect(app.find('A')!.notes).toBe('a\n  code');
      expect(app.find('Sub')!.notes).toBe('s');
    });

    it('keeps checklists in the notes of parents and subtasks', async () => {
      await importWithIds('- [ ] A', '  - [ ] Sub');
      const notes = 'todo\n- [ ] x\n  - [x] y\nrest';
      app.setTask(app.find('A')!.id, { notes });
      app.setTask(app.find('Sub')!.id, { notes });
      await app.exportFile();

      await app.importFile();

      expect(app.getTasks().map((t) => t.notes)).toEqual([notes, notes]);
    });

    it('keeps unindented text below a subtask as its notes', async () => {
      await importNew(lines('- [ ] A', '  - [ ] Sub', 'text', '- [ ] B'));

      expect(app.find('Sub')!.notes).toBe('text');
    });

    it('reads parent notes below subtasks, as older versions wrote them', async () => {
      await importNew(
        lines('- [ ] A', '  - [ ] Sub', '    s', '  a', '    code', '- [ ] B'),
      );

      expect(app.find('A')!.notes).toBe('a\n  code');
      expect(app.find('Sub')!.notes).toBe('s');
    });
  });
});
