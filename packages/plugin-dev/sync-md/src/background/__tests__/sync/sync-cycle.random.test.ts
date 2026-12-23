/**
 * Random edits in the note and in the app at the same time. Whatever they are, both
 * have to show the same tasks afterwards, no task may be lost, and other text has to stay.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { initSyncManager } from '../../sync/sync-manager';
import { FakeSp, PROJECT_ID } from '../fake-sp';

const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
const ROUNDS = 6;
const PROSE = ['# Plan', 'Some text.', '| a | b |', '---'];

type Random = (max: number) => number;
type Edit = (random: Random) => void;
interface Row {
  id: string;
  parentIds: string[];
  isDone: boolean;
  title: string;
}

/** Small seeded generator (mulberry32), so that a failure can be repeated. */
const createRandom = (seed: number): Random => {
  let state = seed;
  return (max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % max;
  };
};

const ROW = /^( *)- \[([ x])\] (?:<!--(.+?)-->)?\s*(.*)$/;

describe.each(SEEDS)('random edits on both sides, seed %i', (seed) => {
  let sp: FakeSp;
  let dir: string;
  let notePath: string;
  let noteTime: number;
  let count = 0;

  const readNote = (): string => fs.readFileSync(notePath, 'utf8');
  const writeNote = (content: string): void => {
    fs.writeFileSync(notePath, content);
    noteTime += 10;
    fs.utimesSync(notePath, noteTime, noteTime);
  };
  const editLines = (edit: (lines: string[]) => void): void => {
    const lines = readNote().split('\n');
    edit(lines);
    writeNote(lines.join('\n'));
  };
  const rowIndexes = (lines: string[]): number[] =>
    lines.flatMap((line, index) => (ROW.test(line) ? [index] : []));
  const pick = <T>(items: T[], random: Random): T | undefined =>
    items[random(Math.max(items.length, 1))];
  const editRow = (
    random: Random,
    edit: (lines: string[], index: number) => void,
  ): void =>
    editLines((lines) => {
      const index = pick(rowIndexes(lines), random);
      if (index !== undefined) edit(lines, index);
    });
  const pickTask = (random: Random): string | undefined =>
    pick([...sp.tasks.keys()], random);

  const noteEdits: Edit[] = [
    (random) =>
      editRow(random, (lines, i) => {
        lines[i] = lines[i].includes('[ ]')
          ? lines[i].replace('[ ]', '[x]')
          : lines[i].replace('[x]', '[ ]');
      }),
    (random) => editRow(random, (lines, i) => (lines[i] += ` n${++count}`)),
    (random) =>
      editRow(random, (lines, i) => lines.splice(i, 0, `- [ ] Main ${++count}`)),
    (random) =>
      editRow(random, (lines, i) => lines.splice(i + 1, 0, `  - [ ] Sub ${++count}`)),
    (random) => editRow(random, (lines, i) => lines.splice(i, 1)),
    (random) =>
      editRow(random, (lines, i) => {
        const [row] = lines.splice(i, 1);
        lines.splice(random(lines.length + 1), 0, row);
      }),
    (random) =>
      editRow(random, (lines, i) => {
        lines[i] = lines[i].startsWith(' ') ? lines[i].trimStart() : `  ${lines[i]}`;
      }),
    (random) => editRow(random, (lines, i) => lines.splice(i, 0, lines[i])),
    (random) =>
      editLines((lines) =>
        lines.splice(random(lines.length + 1), 0, `Text ${++count}`, ''),
      ),
  ];
  const appEdits: Edit[] = [
    (random) => {
      const id = pickTask(random);
      if (id) sp.change(id, { isDone: !sp.get(id).isDone });
    },
    (random) => {
      const id = pickTask(random);
      if (id) sp.change(id, { title: `${sp.get(id).title} a${++count}` });
    },
    (random) => {
      const id = pickTask(random);
      if (id) sp.change(id, { notes: `Note ${++count}\n\nMore` });
    },
    () => sp.add({ id: `app${++count}`, title: `App ${count}` }),
    (random) => {
      const parentId = pick(sp.project.taskIds, random);
      if (parentId) sp.add({ id: `app${++count}`, title: `App sub ${count}`, parentId });
    },
    (random) => {
      const id = pickTask(random);
      if (id) sp.remove(id);
    },
    (random) => {
      const id = pick(sp.project.taskIds, random);
      if (id) sp.archiveTask(id);
    },
    () => sp.project.taskIds.reverse(),
  ];

  /** Read independently of the plugin's parser: the rows with the IDs of their parents. */
  const readRows = (): Row[] => {
    let parents: { indent: number; id: string }[] = [];
    return readNote()
      .split('\n')
      .flatMap((line) => {
        const indent = line.search(/\S/);
        if (indent === -1) return [];
        parents = parents.filter((parent) => indent >= parent.indent + 2);
        const [, , mark, id, title] = ROW.exec(line) ?? [];
        if (!mark) return [];
        const parentIds = parents.map((parent) => parent.id);
        parents.push({ indent, id });
        return [{ id, parentIds, isDone: mark === 'x', title }];
      });
  };
  const readAppTasks = (): Row[] =>
    sp.project.taskIds.flatMap((mainId) =>
      [mainId, ...(sp.get(mainId).subTaskIds ?? [])].map((id) => {
        const { isDone, title } = sp.get(id);
        return { id, parentIds: id === mainId ? [] : [mainId], isDone, title };
      }),
    );
  /** Without the order, because rows stay below their heading whatever the app's order is. */
  const expectSameTasks = (): void => {
    const rows = readRows();
    // Rows below a subtask are part of its notes. So their tasks have no row, and neither
    // have the subtasks that such a task gets in the app.
    const taskRows = rows.filter((row) => row.parentIds.length < 2);
    const isOnlyInNotes = (id: string): boolean =>
      rows.some((row) => row.id === id) && !taskRows.some((row) => row.id === id);
    const describeRow = (row: Row): string => JSON.stringify(row);
    expect(taskRows.map(describeRow).sort()).toEqual(
      readAppTasks()
        .filter(({ id, parentIds }) => ![id, ...parentIds].some(isOnlyInNotes))
        .map(describeRow)
        .sort(),
    );
  };

  const hasId = (note: string, id: string): boolean => note.includes(`<!--${id}-->`);
  const isRowIn = (note: string, title: string): boolean =>
    note.split('\n').some((line) => line.endsWith(title));

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    localStorage.clear();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-md-'));
    notePath = path.join(dir, 'Note.md');
    noteTime = Math.floor(Date.now() / 1000);
    fs.writeFileSync(notePath, `${PROSE.join('\n')}\n`);
    sp = new FakeSp((script, args) =>
      new Function('require', 'args', script)(require, args),
    );
    (global as unknown as { PluginAPI: unknown }).PluginAPI = sp.api;
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('end with the same tasks in the note and in the app', async () => {
    const random = createRandom(seed);
    for (const title of ['Kitchen', 'Bathroom', 'Garden']) {
      sp.add({ id: title[0], title });
      sp.add({ id: `${title[0]}1`, title: `${title} floor`, parentId: title[0] });
    }
    initSyncManager({ filePath: notePath, projectId: PROJECT_ID });
    await jest.advanceTimersByTimeAsync(3000);

    for (let round = 0; round < ROUNDS; round++) {
      const syncedNote = readNote();
      for (let i = random(4); i >= 0; i--) pick(noteEdits, random)!(random);
      for (let i = random(3); i >= 0; i--) pick(appEdits, random)!(random);
      const editedNote = readNote();
      const taskIds = [...sp.tasks.keys()];
      const texts = editedNote.match(/^Text \d+$/gm) ?? [];
      const newTitles = editedNote.match(/(?<=- \[[ x]\] )(?!<!--).+$/gm) ?? [];
      sp.notifyPlugin();
      if (random(2)) {
        // The sync starts while another program is still saving the note.
        writeNote(editedNote.slice(0, random(editedNote.length)));
        await jest.advanceTimersByTimeAsync(700);
        writeNote(editedNote);
      }
      await jest.advanceTimersByTimeAsync(20000);

      expect(sp.inconsistencies()).toEqual([]);
      // Only a row that was taken out of the note may delete its task.
      const deletedIds = taskIds.filter((id) => !sp.tasks.has(id));
      expect(
        deletedIds.filter((id) => !hasId(syncedNote, id) || hasId(editedNote, id)),
      ).toEqual([]);
      expect(newTitles.filter((title) => !isRowIn(readNote(), title))).toEqual([]);
      if (sp.tasks.size) {
        expectSameTasks();
      } else {
        expect(readNote()).toBe(editedNote);
      }
      expect(readNote().split('\n')).toEqual(expect.arrayContaining(PROSE));
      expect(readNote().match(/^Text \d+$/gm) ?? []).toEqual(texts);
    }

    const note = readNote();
    const batchCount = sp.batches.length;
    sp.notifyPlugin();
    await jest.advanceTimersByTimeAsync(60000);
    expect(readNote()).toBe(note);
    expect(sp.batches).toHaveLength(batchCount);
    expect(sp.snacks.filter((snack) => snack.type === 'ERROR')).toEqual([]);
  });
});
