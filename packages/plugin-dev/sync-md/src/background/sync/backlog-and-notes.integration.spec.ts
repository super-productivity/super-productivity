import { AppSimulator, createAppSimulator } from '../__tests__/app-simulator';
import { verifySyncState } from './verify-sync';

jest.mock('../helper/file-utils');

const CONFIG = { filePath: '/test/tasks.md', projectId: 'project1' };

describe('Backlog tasks and special notes', () => {
  const createApp = createAppSimulator();
  let app: AppSimulator;

  const lines = (...rows: string[]): string => rows.join('\n');
  const withoutIds = (): string => app.file.replace(/<!--id\d+--> /g, '');

  const importNew = async (...rows: string[]): Promise<void> => {
    app.file = lines(...rows);
    await app.importFile();
    await app.exportFile();
  };

  const expectStable = async (): Promise<void> => {
    await app.exportFile();
    const file = app.file;
    const tasks = app.getTasks();
    for (let i = 0; i < 2; i++) {
      await app.importFile();
      expect(app.getTasks()).toEqual(tasks);
      expect((await verifySyncState(CONFIG)).differences).toEqual([]);
      await app.exportFile();
      expect(app.file).toBe(file);
    }
  };

  beforeEach(() => {
    app = createApp();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  describe('backlog', () => {
    let backlogId: string;

    beforeEach(async () => {
      await importNew('- [ ] A', '- [ ] Later', '  - [ ] Sub', '- [ ] B');
      backlogId = app.find('Later')!.id;
      app.moveToBacklog(backlogId);
    });

    it('keeps backlog tasks and their subtasks, but not in the file', async () => {
      await expectStable();

      expect(withoutIds()).toBe(lines('- [ ] A', '- [ ] B'));
      expect(app.find('Sub', 'Later')).toBeDefined();
    });

    it('leaves the task in the backlog only', async () => {
      await app.exportFile();
      await app.importFile();

      expect(app.getProject().backlogTaskIds).toEqual([backlogId]);
      expect(app.getProject().taskIds).toEqual([app.find('A')!.id, app.find('B')!.id]);
    });

    it('keeps the task when the file still has its row', async () => {
      await app.importFile();

      expect(app.getTasks()).toHaveLength(4);
      expect(app.find('Sub', 'Later')).toBeDefined();
      expect(app.getProject().backlogTaskIds).toEqual([backlogId]);
      expect(app.getProject().taskIds).not.toContain(backlogId);
      await expectStable();
    });

    it('sends nothing to the app when nothing changed', async () => {
      await app.exportFile();
      const count = app.batchCount;
      await app.importFile();

      expect(app.batchCount).toBe(count);
    });

    it('keeps a subtask in the backlog that the outdated row does not list', async () => {
      const sub = app.find('Sub')!;
      app.file = app.file.replace(/\n.*Sub/, '');
      await app.importFile();

      expect(app.find('Sub', 'Later')?.id).toBe(sub.id);
      expect(app.getProject().taskIds).not.toContain(sub.id);
      await expectStable();
    });

    it('keeps a subtask in the backlog that the released version wrote as a task', async () => {
      const sub = app.find('Sub')!;
      await app.exportFile();
      app.file += `\n- [ ] <!--${sub.id}--> Sub`;
      await app.importFile();

      expect(app.find('Sub', 'Later')?.id).toBe(sub.id);
      expect(app.getProject().taskIds).not.toContain(sub.id);
      await expectStable();
      expect(app.file).not.toContain('Sub');
    });

    it('creates a new task for a new row with the title of a backlog task', async () => {
      await app.exportFile();
      app.file += '\n- [ ] Later';
      await app.importFile();

      expect(app.getTasks()).toHaveLength(5);
      await expectStable();
    });

    it('keeps the backlog when all tasks are in it', async () => {
      app.file = '# Mine';
      app.moveToBacklog(app.find('A')!.id);
      app.moveToBacklog(app.find('B')!.id);
      await app.exportFile();
      await app.importFile();

      expect(app.file).toBe('# Mine');
      expect(app.getTasks()).toHaveLength(4);
    });
  });

  describe('notes', () => {
    const CHECKLIST = 'buy\n- [ ] milk\n  - [x] low fat\n- [ ] eggs\nend';

    it('keeps blank lines', async () => {
      await importNew('- [ ] A', '  - [ ] A1', '- [ ] B');
      app.setTask(app.find('A')!.id, { notes: 'p1\n\np2\n\n\np3' });
      app.setTask(app.find('A1')!.id, { notes: 'q1\n\nq2' });
      app.setTask(app.find('B')!.id, { notes: 'r1\n\nr2' });

      await expectStable();

      expect(app.find('A')!.notes).toBe('p1\n\np2\n\n\np3');
      expect(app.find('A1')!.notes).toBe('q1\n\nq2');
      expect(app.find('B')!.notes).toBe('r1\n\nr2');
    });

    it('does not change notes for blank lines around them', async () => {
      await importNew('- [ ] A', '- [ ] B');
      app.setTask(app.find('A')!.id, { notes: '\np1\n  \np2\n\n' });

      await expectStable();
    });

    it('does not read blank lines between tasks as notes', async () => {
      await importNew('- [ ] A', '', '  note', '', '- [ ] B', '', '', '- [ ] C');

      expect(app.find('A')!.notes).toBe('note');
      expect(app.find('B')!.notes || '').toBe('');
    });

    it('keeps a checklist when there are no subtasks', async () => {
      await importNew('- [ ] A', '- [ ] B');
      app.setTask(app.find('A')!.id, { notes: CHECKLIST });

      await expectStable();

      expect(app.getTasks()).toHaveLength(2);
      expect(app.find('A')!.notes).toBe(CHECKLIST);
    });

    it('keeps a checklist with a comment that looks like an ID', async () => {
      await importNew('- [ ] A', '- [ ] B');
      const notes = '- [ ] <!--foo--> x\n- [ ] y';
      app.setTask(app.find('A')!.id, { notes });

      await expectStable();

      expect(app.getTasks()).toHaveLength(2);
      expect(app.find('A')!.notes).toBe(notes);
    });

    it('keeps an edited checklist in the notes', async () => {
      await importNew('- [ ] A', '- [ ] B');
      app.setTask(app.find('A')!.id, { notes: '- [ ] milk' });
      await app.exportFile();
      app.file = app.file.replace('- [ ] milk', '- [x] oat milk\n    - [ ] eggs');
      await app.importFile();

      expect(app.find('A')!.notes).toBe('- [x] oat milk\n- [ ] eggs');
      expect(app.getTasks()).toHaveLength(2);
      await expectStable();
    });

    it.each(['  ', '    '])('adds a subtask indented by "%s"', async (indent) => {
      await importNew('- [ ] A', '- [ ] B');
      app.setTask(app.find('A')!.id, { notes: CHECKLIST });
      await app.exportFile();
      app.file += `\n${indent}- [ ] sub`;
      await app.importFile();

      expect(app.find('sub', 'B')).toBeDefined();
      expect(app.find('A')!.notes).toBe(CHECKLIST);
      await expectStable();
    });

    it('keeps an empty checkbox', async () => {
      await importNew('- [ ] A', '  - [ ] A1');
      app.setTask(app.find('A')!.id, { notes: '- [ ] one\n- [ ] \n- [ ] two' });

      await expectStable();

      expect(app.find('A')!.notes).toBe('- [ ] one\n- [ ] \n- [ ] two');
    });
  });

  it.each(['    ', '\t'])(
    'keeps the indentation in notes when another task gets a subtask indented by "%s"',
    async (indent) => {
      await importNew('- [ ] A', '- [ ] B');
      const notes = lines('- a', '  - b', '    - c', '', '    code');
      app.setTask(app.find('A')!.id, { notes });
      await app.exportFile();

      app.file += `\n${indent}- [ ] Sub\n- [ ] New\n${indent}text\n${indent}- [ ] New sub`;
      await app.importFile();

      expect(app.find('A')!.notes).toBe(notes);
      expect(app.find('Sub', 'B')).toBeDefined();
      expect(app.find('New')!.notes).toBe('text');
      expect(app.find('New sub', 'New')).toBeDefined();
      await expectStable();
    },
  );

  it('keeps a task that the project does not list', async () => {
    await importNew('- [ ] A', '- [ ] Unlisted', '  - [ ] Sub');
    app.unlist(app.find('Unlisted')!.id);

    await app.exportFile();
    await app.importFile();

    expect(withoutIds()).toBe(lines('- [ ] A', '- [ ] Unlisted', '  - [ ] Sub'));
    expect(app.find('Sub', 'Unlisted')).toBeDefined();
    expect(app.getProject().taskIds).toContain(app.find('Unlisted')!.id);
    await expectStable();
  });

  it('keeps subtasks when a checklist in other notes has comments like IDs', async () => {
    await importNew('- [ ] A', '  - [ ] S1', '- [ ] B');
    const notes = lines('- [ ] <!--old1--> x', '- [ ] <!--old2--> y');
    app.setTask(app.find('B')!.id, { notes });

    await app.exportFile();
    await app.importFile();

    expect(app.find('S1', 'A')).toBeDefined();
    expect(app.find('B')!.notes).toBe(notes);
    expect(app.getTasks()).toHaveLength(3);
    await expectStable();
  });

  it('keeps a subtask that its parent does not list', async () => {
    await importNew('- [ ] A', '  - [ ] S1', '  - [ ] S2');
    app.setTask(app.find('S2')!.id, { notes: 'text' });
    app.setTask(app.find('A')!.id, { subTaskIds: [app.find('S1')!.id] });

    await app.exportFile();
    await app.importFile();

    expect(app.find('S2', 'A')!.notes).toBe('text');
    expect(app.find('A')!.subTaskIds).toHaveLength(2);
    await expectStable();
  });

  it('keeps the notes of a subtask whose parent is missing', async () => {
    await importNew('- [ ] A', '- [ ] Orphan');
    app.setTask(app.find('Orphan')!.id, { parentId: 'missing', notes: 'text' });

    await app.exportFile();
    await app.importFile();

    expect(app.find('Orphan')!.notes).toBe('text');
  });

  it.each(['', '<!--old--> '])(
    'keeps a checklist in the notes when the row of its task starts with "%s"',
    async (id) => {
      await importNew('- [ ] A', '- [ ] B');
      app.setTask(app.find('A')!.id, { notes: '- [ ] <!--foo--> x\n- [ ] y' });
      app.setTask(app.find('B')!.id, { notes: '- a\n  - b' });
      await app.exportFile();

      app.file = app.file.replace(/<!--[^>]*--> A/, `${id}A`).replace('[ ] y', '[x] y');
      await app.importFile();

      expect(app.getTasks()).toHaveLength(2);
      expect(app.find('A')!.notes).toBe('- [ ] <!--foo--> x\n- [x] y');
      expect(app.find('B')!.notes).toBe('- a\n  - b');
      await expectStable();
    },
  );

  it('keeps subtasks of a task with a checklist when no row has an ID', async () => {
    await importNew('- [ ] A', '  - [ ] S1', '  - [ ] S2');
    app.setTask(app.find('A')!.id, { notes: '- [ ] x' });

    app.file = lines('- [ ] A', '    - [ ] S1', '    - [ ] S2');
    await app.importFile();

    expect(app.find('S1', 'A')).toBeDefined();
    expect(app.find('S2', 'A')).toBeDefined();
  });

  it('keeps the task of a row with an unknown ID on every import', async () => {
    app.file = lines('- [ ] A', '   - [ ] A1', '- [ ] B', '    - [ ] <!--old--> B1');
    await app.importFile();
    const before = app.getTasks();

    await app.importFile();

    expect(app.getTasks()).toEqual(before);
  });
});
