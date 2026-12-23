/**
 * Complete sync rounds against an in-memory project and a real file. Nothing
 * between the sync manager and the disk is mocked.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PluginHooks } from '@super-productivity/plugin-api';
import { initSyncManager, stopSyncManager } from '../../sync/sync-manager';
import { FakeSp, PROJECT_ID } from '../fake-sp';

let sp: FakeSp;
let dir: string;
let notePath: string;
let noteTime: number;

const runScript = (script: string, args: unknown[]): unknown =>
  new Function('require', 'args', script)(require, args);

const lines = (...items: string[]): string => items.join('\n');
const addRow = (note: string, row: string): string => `${note.trimEnd()}\n${row}\n`;
const readNote = (): string => fs.readFileSync(notePath, 'utf8');
const writeNote = (content: string): void => {
  fs.writeFileSync(notePath, content);
  // The watcher compares milliseconds, which two quick writes can share.
  noteTime += 10;
  fs.utimesSync(notePath, noteTime, noteTime);
};
const wait = (ms: number): Promise<void> => jest.advanceTimersByTimeAsync(ms);

const startApp = async (): Promise<void> => {
  initSyncManager({ filePath: notePath, projectId: PROJECT_ID });
  await wait(3000);
};
const editNote = async (edit: (note: string) => string): Promise<void> => {
  writeNote(edit(readNote()));
  await wait(20000);
};
const changeInSp = async (change: () => void): Promise<void> => {
  change();
  sp.notifyPlugin();
  await wait(5000);
};
/** @returns a function that makes the note writable again */
const refuseWrites = (): (() => void) => {
  const runNormally = sp.api.executeNodeScript.getMockImplementation()!;
  sp.api.executeNodeScript.mockImplementation(async (request) =>
    request.script.includes('writeFileSync')
      ? { success: true, result: { success: false, error: 'EROFS: read-only' } }
      : runNormally(request),
  );
  return () => sp.api.executeNodeScript.mockImplementation(runNormally);
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  localStorage.clear();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-md-'));
  notePath = path.join(dir, 'Note.md');
  noteTime = Math.floor(Date.now() / 1000);
  // Saving the settings creates it.
  writeNote('');
  sp = new FakeSp(runScript);
  (global as unknown as { PluginAPI: unknown }).PluginAPI = sp.api;
});

afterEach(() => {
  expect(sp.inconsistencies()).toEqual([]);
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('linking a note for the first time', () => {
  it('keeps every task when the note has no checkboxes', async () => {
    sp.add({ id: 'a', title: 'Call Anna', timeSpent: 5400000 });
    sp.add({ id: 'b', title: 'Write report' });
    writeNote(lines('# Plan', '', 'Some text.', ''));

    await startApp();

    expect(sp.outline()).toEqual(['- Call Anna', '- Write report']);
    expect(sp.get('a').timeSpent).toBe(5400000);
    expect(readNote()).toBe(
      lines(
        '# Plan',
        '',
        'Some text.',
        '',
        '- [ ] <!--a--> Call Anna',
        '- [ ] <!--b--> Write report',
        '',
      ),
    );
  });

  it('keeps every task when the note has other checkboxes', async () => {
    sp.add({ id: 'a', title: 'Call Anna' });
    sp.add({ id: 'b', title: 'Write report' });
    writeNote(lines('# House', '', '- [ ] Buy paint', ''));

    await startApp();

    expect(sp.outline()).toEqual(['- Buy paint', '- Call Anna', '- Write report']);
    expect(readNote()).toBe(
      lines(
        '# House',
        '',
        '- [ ] <!--new1--> Buy paint',
        '- [ ] <!--a--> Call Anna',
        '- [ ] <!--b--> Write report',
        '',
      ),
    );
  });

  it('writes the project into an empty note', async () => {
    sp.add({ id: 'a', title: 'Call Anna' });
    writeNote('');

    await startApp();

    expect(readNote()).toBe(lines('- [ ] <!--a--> Call Anna'));
  });

  it('writes everything only once below a row that starts with unusual space', async () => {
    sp.add({ id: 'a', title: 'Order tiles', notes: 'Size 20x20' });
    writeNote('\uFEFF\u00A0- [ ] Order tiles');

    await startApp();
    await changeInSp(() => sp.change('a', { isDone: true }));

    expect(readNote()).toBe(
      lines('\uFEFF\u00A0- [x] <!--a--> Order tiles', '  Size 20x20'),
    );
  });

  it('keeps the notes of a task that is linked by its title', async () => {
    sp.add({ id: 'a', title: 'Order tiles', notes: 'Size 20x20' });
    writeNote(lines('- [ ] Order tiles', '', 'Footer', ''));

    await startApp();

    expect(sp.get('a').notes).toBe('Size 20x20');
    expect(readNote()).toBe(
      lines('- [ ] <!--a--> Order tiles', '  Size 20x20', '', 'Footer', ''),
    );
  });
});

describe('a note that an earlier version of the plugin has written', () => {
  it('gets the blank lines back that are missing in its task notes', async () => {
    sp.add({ id: 'a', title: 'Order tiles', notes: 'Size 20x20\n\nAsk Tom' });
    writeNote(lines('- [ ] <!--a--> Order tiles', '  Size 20x20', '  Ask Tom'));

    await startApp();

    expect(sp.batches).toEqual([]);
    expect(readNote()).toBe(
      lines('- [ ] <!--a--> Order tiles', '  Size 20x20', '', '  Ask Tom'),
    );
  });

  it('deletes nothing when it is missing at the first start and back later', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Added on the phone' });
    fs.unlinkSync(notePath);

    await startApp();
    expect(fs.existsSync(notePath)).toBe(false);
    expect(sp.snacks.at(-1)?.type).toBe('WARNING');

    writeNote(lines('- [x] <!--a--> Order tiles', ''));
    await wait(20000);

    expect(sp.outline()).toEqual(['x Order tiles', '- Added on the phone']);
    expect(readNote()).toBe(
      lines('- [x] <!--a--> Order tiles', '- [ ] <!--b--> Added on the phone', ''),
    );
  });

  it('loses no task notes that were changed on another device before the update', async () => {
    sp.add({ id: 'a', title: 'Order tiles', notes: 'From the phone' });
    writeNote(lines('- [ ] <!--a--> Order tiles', '  From the note'));

    await startApp();

    expect(sp.get('a').notes).toBe('From the note\n\nFrom the phone');
    expect(readNote()).toBe(
      lines('- [ ] <!--a--> Order tiles', '  From the note', '', '  From the phone'),
    );
  });

  it('does not bring back tasks that were archived before the update', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'p', title: 'Kitchen', isDone: true });
    sp.add({ id: 'c', title: 'Paint the wall', isDone: true, parentId: 'p' });
    sp.archiveTask('p');
    writeNote(
      lines(
        '- [x] <!--p--> Kitchen',
        '  - [x] <!--c--> Paint the wall',
        '- [ ] <!--a--> Order tiles',
      ),
    );

    await startApp();

    expect(sp.outline()).toEqual(['- Order tiles']);
    expect(readNote()).toBe(lines('- [ ] <!--a--> Order tiles'));
  });

  it('adds nothing for tasks that were moved to the backlog before the update', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'p', title: 'Kitchen' }, true);
    sp.add({ id: 'c', title: 'Paint the wall', parentId: 'p' });
    writeNote(
      lines(
        '- [ ] <!--p--> Kitchen',
        '  - [ ] <!--c--> Paint the wall',
        '- [ ] <!--a--> Order tiles',
      ),
    );

    await startApp();

    expect([...sp.tasks.keys()]).toEqual(['a', 'p', 'c']);
    expect(readNote()).toBe(lines('- [ ] <!--a--> Order tiles'));
  });
});

describe('changes made on another device', () => {
  beforeEach(async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    await startApp();
  });

  it('keeps a task that was added there', async () => {
    sp.add({ id: 'c', title: 'From the phone' });

    await startApp();

    expect(sp.outline()).toEqual([
      '- Order tiles',
      '- Paint the wall',
      '- From the phone',
    ]);
    expect(readNote()).toContain('- [ ] <!--c--> From the phone');
  });

  it('keeps a tick, a new title and new notes', async () => {
    sp.change('a', { isDone: true, notes: 'Size 20x20' });
    sp.change('b', { title: 'Paint both walls' });

    await startApp();

    expect(sp.outline()).toEqual(['x Order tiles', '- Paint both walls']);
    expect(sp.get('a').notes).toBe('Size 20x20');
    expect(readNote()).toBe(
      lines(
        '- [x] <!--a--> Order tiles',
        '  Size 20x20',
        '- [ ] <!--b--> Paint both walls',
      ),
    );
  });

  it('combines them with an edit in the note', async () => {
    sp.change('a', { isDone: true });
    sp.project.taskIds = ['b', 'a'];

    await editNote((note) => note.replace('Order tiles', 'Order blue tiles'));

    expect(sp.outline()).toEqual(['- Paint the wall', 'x Order blue tiles']);
    expect(readNote()).toBe(
      lines('- [ ] <!--b--> Paint the wall', '- [x] <!--a--> Order blue tiles'),
    );
  });

  it('gives way to the note when both changed the same title', async () => {
    sp.change('a', { title: 'Order red tiles' });

    await editNote((note) => note.replace('Order tiles', 'Order blue tiles'));

    expect(sp.outline()).toEqual(['- Order blue tiles', '- Paint the wall']);
    expect(readNote()).toBe(
      lines('- [ ] <!--a--> Order blue tiles', '- [ ] <!--b--> Paint the wall'),
    );
  });

  it('does not bring back a task that was archived there', async () => {
    sp.change('a', { isDone: true });
    await startApp();
    sp.archiveTask('a');

    await startApp();

    expect(sp.outline()).toEqual(['- Paint the wall']);
    expect(readNote()).toBe(lines('- [ ] <!--b--> Paint the wall'));
  });
});

describe('tasks the note does not show', () => {
  it('leaves backlog tasks alone', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'k', title: 'Some day' }, true);
    await startApp();

    await editNote((note) => addRow(note, '- [ ] Buy paint'));

    expect(sp.outline()).toEqual(['- Order tiles', '- Buy paint']);
    expect(sp.project.backlogTaskIds).toEqual(['k']);
    expect(sp.get('k').title).toBe('Some day');
    expect(readNote()).not.toContain('Some day');
  });
});

describe('removing rows from the note', () => {
  beforeEach(async () => {
    sp.add({ id: 'p', title: 'Kitchen' });
    sp.add({ id: 'c', title: 'Order tiles', parentId: 'p' });
    sp.add({ id: 'd', title: 'Paint the wall', parentId: 'p' });
    sp.add({ id: 'q', title: 'Garden' });
    await startApp();
  });

  it('deletes the task so that it can be restored', async () => {
    await editNote((note) => note.replace('\n- [ ] <!--q--> Garden', ''));

    expect(sp.outline()).toEqual(['- Kitchen', '  - Order tiles', '  - Paint the wall']);
    expect(sp.restorableIds).toEqual(['q']);
  });

  it('deletes a parent together with its subtasks', async () => {
    await editNote(() => lines('- [ ] <!--q--> Garden'));

    expect(sp.outline()).toEqual(['- Garden']);
    expect(sp.restorableIds.sort()).toEqual(['c', 'd', 'p']);
  });

  it('keeps a subtask that is moved out of its deleted parent', async () => {
    await editNote(() =>
      lines('- [ ] <!--c--> Order tiles', '', '- [ ] <!--q--> Garden'),
    );

    expect(sp.outline()).toEqual(['- Order tiles', '- Garden']);
    expect(sp.restorableIds.sort()).toEqual(['d', 'p']);
  });

  it('keeps all tasks when the whole list is gone', async () => {
    await editNote(() => lines('# Something else'));

    expect(sp.outline()).toHaveLength(4);
    expect(readNote()).toBe(
      lines(
        '# Something else',
        '',
        '- [ ] <!--p--> Kitchen',
        '  - [ ] <!--c--> Order tiles',
        '  - [ ] <!--d--> Paint the wall',
        '- [ ] <!--q--> Garden',
      ),
    );
  });

  it('keeps all tasks when the note is missing, and does not create it again', async () => {
    fs.unlinkSync(notePath);

    await startApp();

    expect(sp.outline()).toHaveLength(4);
    expect(fs.existsSync(notePath)).toBe(false);
    expect(sp.snacks.at(-1)?.type).toBe('WARNING');
  });
});

describe('text around the tasks', () => {
  const NOTE = lines(
    '---',
    'tags: [project]',
    '---',
    '# Kitchen',
    '',
    '- [ ] <!--a--> Order tiles',
    '',
    '## Decisions',
    '',
    'We chose blue, see [[Colours]].',
    '',
    '| Room | Colour |',
    '| ---- | ------ |',
    '| Hall | white  |',
    '',
    '- [ ] <!--b--> Paint the wall',
    '- plain bullet',
    '',
    'Footer',
    '',
  );

  beforeEach(async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    writeNote(NOTE);
    await startApp();
  });

  it('is not taken over as task notes', () => {
    expect(sp.get('a').notes).toBe('');
    expect(sp.get('b').notes).toBe('');
    expect(readNote()).toBe(NOTE);
  });

  it('stays as it is when a task is ticked', async () => {
    await changeInSp(() => sp.change('b', { isDone: true }));

    expect(readNote()).toBe(NOTE.replace('[ ] <!--b-->', '[x] <!--b-->'));
  });

  it('causes no change in the project when it is edited', async () => {
    await editNote((note) => note.replace('Footer', 'New footer'));

    expect(sp.batches).toEqual([]);
    expect(readNote()).toBe(NOTE.replace('Footer', 'New footer'));
  });
});

describe('fenced code', () => {
  const NOTE = lines('# How to', '', '```md', '- [ ] Example', '* [ ] Star', '```', '');

  it('stays as it is and gets no tasks', async () => {
    sp.add({ id: 'a', title: 'A' });
    writeNote(NOTE);
    await startApp();
    await editNote((note) => addRow(note, '- [ ] New'));
    await changeInSp(() => sp.add({ id: 'b', title: 'B' }));

    expect(sp.outline()).toEqual(['- A', '- New', '- B']);
    expect(readNote().startsWith(NOTE)).toBe(true);
  });

  it('belongs to the notes of the task above', async () => {
    const note = lines('- [ ] <!--a--> A', '  ```', '  - [ ] Example', '  ```', '');
    sp.add({ id: 'a', title: 'A', notes: lines('```', '- [ ] Example', '```') });
    writeNote(note);
    await startApp();

    expect(sp.batches).toEqual([]);
    expect(readNote()).toBe(note);
  });
});

describe('task notes', () => {
  const roundTrip = async (): Promise<void> => {
    await startApp();
    await editNote((note) => addRow(note, '- [ ] Something new'));
  };

  it.each([
    ['several lines', 'First line\nSecond line'],
    ['paragraphs', 'First paragraph\n\nSecond paragraph'],
    ['a checklist', '- [ ] foo\n- [x] bar'],
    ['a nested list', '- foo\n  - bar\n    - baz'],
    ['a heading', '## Heading\ntext'],
  ])('survive on a main task with a subtask: %s', async (_name, notes) => {
    sp.add({ id: 'p', title: 'Kitchen', notes });
    sp.add({ id: 'c', title: 'Order tiles', parentId: 'p' });

    await roundTrip();

    expect(sp.outline()).toEqual(['- Kitchen', '  - Order tiles', '- Something new']);
    expect(sp.get('p').notes).toBe(notes);
    expect(sp.get('c').notes).toBe('');
  });

  it.each([
    ['several lines', 'First line\nSecond line'],
    ['paragraphs', 'First paragraph\n\nSecond paragraph'],
    ['a checklist', '- [ ] foo\n- [x] bar\n- [ ] baz'],
  ])('survive on a subtask: %s', async (_name, notes) => {
    sp.add({ id: 'p', title: 'Kitchen' });
    sp.add({ id: 'c', title: 'Order tiles', parentId: 'p', notes });
    sp.add({ id: 'd', title: 'Paint the wall', parentId: 'p' });

    await roundTrip();

    expect(sp.outline()).toEqual([
      '- Kitchen',
      '  - Order tiles',
      '  - Paint the wall',
      '- Something new',
    ]);
    expect(sp.get('c').notes).toBe(notes);
    expect(sp.get('d').notes).toBe('');
  });

  it('are removed when their lines are removed', async () => {
    sp.add({ id: 'p', title: 'Kitchen', notes: 'First line' });
    await startApp();

    await editNote((note) => note.replace('\n  First line', ''));

    expect(sp.get('p').notes).toBe('');
  });
});

describe('Windows line endings', () => {
  it('are understood and kept', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    writeNote(
      'Intro\r\n\r\n- [ ] <!--a--> Order tiles\r\n- [ ] <!--b--> Paint the wall\r\n',
    );
    await startApp();

    await editNote((note) => note.replace('[ ] <!--a-->', '[x] <!--a-->'));
    await changeInSp(() => sp.change('b', { isDone: true }));

    expect(sp.outline()).toEqual(['x Order tiles', 'x Paint the wall']);
    expect(readNote()).toBe(
      'Intro\r\n\r\n- [x] <!--a--> Order tiles\r\n- [x] <!--b--> Paint the wall\r\n',
    );
  });
});

describe('edits in the note', () => {
  beforeEach(async () => {
    sp.add({ id: 'p', title: 'Kitchen' });
    sp.add({ id: 'c', title: 'Order tiles', parentId: 'p' });
    sp.add({ id: 'q', title: 'Garden' });
    await startApp();
  });

  it('send nothing to the project when nothing changed', async () => {
    await startApp();

    expect(sp.batches).toEqual([]);
  });

  it('give new rows the ID of their task', async () => {
    await editNote((note) => addRow(note, '- [ ] Buy paint'));

    expect(readNote().split('\n').at(-2)).toBe('- [ ] <!--new1--> Buy paint');
  });

  it('keep a comment that is not an ID', async () => {
    await editNote((note) => addRow(note, '- [ ] <!-- ask Bob --> Buy paint'));

    expect(readNote().split('\n').at(-2)).toBe(
      '- [ ] <!--new1--> <!-- ask Bob --> Buy paint',
    );
  });

  it('create a second task with the title of an existing one', async () => {
    await editNote((note) =>
      addRow(
        note.replace('  - [ ] <!--c--> Order tiles', '  - [ ] Order tiles\n$&'),
        '- [ ] Garden',
      ),
    );

    expect(sp.outline()).toEqual([
      '- Kitchen',
      '  - Order tiles',
      '  - Order tiles',
      '- Garden',
      '- Garden',
    ]);
    expect(sp.get('p').subTaskIds).toContain('c');
  });

  it('give a copied row its own task next to the old row of a removed one', async () => {
    await changeInSp(() => sp.add({ id: 'r', title: 'Garden' }));
    sp.remove('q');

    await editNote((note) => addRow(note, '- [ ] <!--r--> Garden'));

    expect(sp.outline()).toEqual([
      '- Kitchen',
      '  - Order tiles',
      '- Garden',
      '- Garden',
    ]);
    expect(readNote().match(/<!--\w+--> Garden/g)).toEqual([
      '<!--r--> Garden',
      '<!--new1--> Garden',
    ]);
  });

  it('move a subtask below a new parent that also has a new subtask', async () => {
    await editNote(() =>
      lines(
        '- [ ] <!--p--> Kitchen',
        '- [ ] Bathroom',
        '  - [ ] Buy mirror',
        '  - [ ] <!--c--> Order tiles',
        '- [ ] <!--q--> Garden',
      ),
    );

    expect(sp.outline()).toEqual([
      '- Kitchen',
      '- Bathroom',
      '  - Buy mirror',
      '  - Order tiles',
      '- Garden',
    ]);
  });

  it('turn subtasks into main tasks while their parent is a subtask itself', async () => {
    const note = readNote();

    await editNote(() =>
      lines(
        '- [ ] <!--q--> Garden',
        '  - [ ] <!--p--> Kitchen',
        '    - [ ] <!--c--> Order tiles',
      ),
    );
    expect(sp.outline()).toEqual(['- Garden', '  - Kitchen', '- Order tiles']);

    await editNote(() => note);
    expect(sp.outline()).toEqual(['- Kitchen', '  - Order tiles', '- Garden']);
    expect(sp.get('p').notes).toBe('');
  });

  it('are not overwritten by a change in the app that comes shortly after', async () => {
    writeNote(addRow(readNote(), '- [ ] Buy paint'));
    await wait(3000);
    await changeInSp(() => sp.change('q', { isDone: true }));

    expect(readNote()).toContain('Buy paint');
    await wait(20000);

    expect(sp.outline()).toEqual([
      '- Kitchen',
      '  - Order tiles',
      'x Garden',
      '- Buy paint',
    ]);
    expect(readNote()).toContain('- [x] <!--q--> Garden\n');
  });

  it('are not overwritten when they are saved while the plugin is writing', async () => {
    const runNormally = sp.api.executeNodeScript.getMockImplementation()!;
    let isSaved = false;
    sp.api.executeNodeScript.mockImplementation(async (request) => {
      if (request.script.includes('writeFileSync') && !isSaved) {
        isSaved = true;
        writeNote(addRow(readNote(), '- [ ] Buy paint'));
      }
      return runNormally(request);
    });

    await changeInSp(() => sp.change('q', { isDone: true }));
    await wait(20000);

    expect(isSaved).toBe(true);
    expect(sp.outline()).toContain('- Buy paint');
    expect(sp.outline()).toContain('x Garden');
    expect(readNote()).toContain('- [x] <!--q--> Garden\n');
  });
});

describe('a note that another program is still saving', () => {
  it('is not read before it is complete', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    sp.add({ id: 'c', title: 'Call Anna' });
    await startApp();
    sp.onWindowFocusChange!(true);
    const note = addRow(readNote(), '- [ ] Buy paint');

    // It ends in the middle of a row most of the time.
    for (const share of [0, 0.3, 0.5, 0.7, 1]) {
      writeNote(note.slice(0, note.length * share));
      await wait(700);
    }
    await wait(20000);

    expect(sp.restorableIds).toEqual([]);
    expect(sp.outline()).toEqual([
      '- Order tiles',
      '- Paint the wall',
      '- Call Anna',
      '- Buy paint',
    ]);
    expect(readNote()).toBe(note.replace('Buy paint', '<!--new1--> Buy paint'));
  });

  it('is not called missing when the program replaces it', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    await startApp();
    const note = readNote();

    fs.rmSync(notePath);
    sp.notifyPlugin();
    await wait(1000);
    writeNote(note);
    await wait(20000);

    expect(sp.snacks).toEqual([]);
  });
});

describe('a sync that is stopped while it is running', () => {
  beforeEach(async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    await startApp();
    sp.onWindowFocusChange!(true);
  });

  it('changes nothing in the app any more', async () => {
    const note = addRow(readNote(), '- [ ] Buy paint');
    writeNote(note);
    // Time for noticing the edit, but not for making sure that it is complete.
    await wait(1500);

    stopSyncManager();
    await wait(20000);

    expect(sp.outline()).toEqual(['- Order tiles']);
    expect(readNote()).toBe(note);
  });

  it('changes nothing in the note any more', async () => {
    const note = addRow(readNote(), '- [ ] Buy paint');
    const runBatch = sp.api.batchUpdateForProject.getMockImplementation()!;
    sp.api.batchUpdateForProject.mockImplementation(async (request) => {
      stopSyncManager();
      return runBatch(request);
    });

    await editNote(() => note);

    expect(sp.outline()).toEqual(['- Order tiles', '- Buy paint']);
    expect(readNote()).toBe(note);
  });
});

describe('changes in the app', () => {
  it('reach the note when only a subtask was added', async () => {
    sp.add({ id: 'p', title: 'Kitchen' });
    await startApp();

    sp.add({ id: 'c', title: 'Order tiles', parentId: 'p' });
    // The app reports a new subtask through no other hook.
    sp.notifyPlugin(PluginHooks.TASK_CREATED);
    await wait(5000);

    expect(readNote()).toBe(
      lines('- [ ] <!--p--> Kitchen', '  - [ ] <!--c--> Order tiles'),
    );
  });

  it('reach the note when the user leaves the app, even if it reports them to no plugin', async () => {
    sp.add({ id: 'a', title: 'Order tiles', isDone: true });
    sp.add({ id: 'b', title: 'Paint the wall' });
    await startApp();
    sp.onWindowFocusChange!(true);

    sp.archiveTask('a');
    sp.add({ id: 'c', title: 'Call Anna' });
    sp.onWindowFocusChange!(false);
    await wait(100);

    expect(readNote()).toBe(
      lines('- [ ] <!--b--> Paint the wall', '- [ ] <!--c--> Call Anna'),
    );
  });

  it('reach the note even right after an edit in the note', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    await startApp();
    writeNote(readNote().replace('Order tiles', 'Order blue tiles'));
    await wait(12500);
    expect(sp.get('a').title).toBe('Order blue tiles');

    await changeInSp(() => sp.change('b', { isDone: true }));

    expect(readNote()).toContain('- [x] <!--b--> Paint the wall');
  });

  it('move a row whose old parent is gone', async () => {
    sp.add({ id: 'p', title: 'Kitchen' });
    sp.add({ id: 'c', title: 'Order tiles', parentId: 'p' });
    sp.add({ id: 'q', title: 'Garden' });
    await startApp();

    await changeInSp(() => {
      sp.change('p', { subTaskIds: [] });
      sp.change('c', { parentId: 'q' });
      sp.change('q', { subTaskIds: ['c'] });
      sp.remove('p');
    });

    expect(readNote()).toBe(
      lines('- [ ] <!--q--> Garden', '  - [ ] <!--c--> Order tiles'),
    );
    expect(sp.outline()).toEqual(['- Garden', '  - Order tiles']);
    expect(sp.batches).toEqual([]);
  });

  it('no longer reach the old note after another one was chosen', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    await startApp();
    const oldPath = notePath;
    notePath = path.join(dir, 'Other.md');
    writeNote('');
    await startApp();

    await changeInSp(() => sp.change('a', { isDone: true }));

    expect(readNote()).toBe(lines('- [x] <!--a--> Order tiles'));
    expect(fs.readFileSync(oldPath, 'utf8')).toContain('- [ ] <!--a--> Order tiles');
  });
});

describe('a note that is chosen again', () => {
  it('gets what was changed in the app while another one was synced', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    await startApp();
    const firstPath = notePath;
    notePath = path.join(dir, 'Other.md');
    writeNote('');
    await startApp();
    await changeInSp(() => {
      sp.change('a', { title: 'Order blue tiles' });
      sp.remove('b');
    });

    notePath = firstPath;
    await startApp();

    expect(sp.outline()).toEqual(['- Order blue tiles']);
    expect(readNote()).toBe('- [ ] <!--a--> Order blue tiles');
  });
});

describe('a note that cannot be written', () => {
  it('is reported once, and again only after a sync has worked', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    await startApp();
    const allowWrites = refuseWrites();
    await changeInSp(() => sp.change('a', { isDone: true }));
    await changeInSp(() => sp.change('a', { title: 'Order blue tiles' }));
    expect(sp.snacks.map((snack) => snack.type)).toEqual(['ERROR']);
    expect(sp.snacks[0].msg).toContain('EROFS');

    allowWrites();
    await changeInSp(() => sp.change('a', { notes: 'Ask Tom' }));
    expect(readNote()).toBe(lines('- [x] <!--a--> Order blue tiles', '  Ask Tom'));
    refuseWrites();
    await changeInSp(() => sp.change('a', { isDone: false }));

    expect(sp.snacks.map((snack) => snack.type)).toEqual(['ERROR', 'ERROR']);
  });

  it('does not undo what is changed in the app', async () => {
    writeNote(lines('- [ ] Buy paint', '- [ ] Order tiles', ''));
    refuseWrites();
    await startApp();
    expect(sp.outline()).toEqual(['- Buy paint', '- Order tiles']);

    await changeInSp(() => sp.change('new1', { isDone: true, title: 'Buy blue paint' }));
    await startApp();

    expect(sp.outline()).toEqual(['x Buy blue paint', '- Order tiles']);
    expect(readNote()).toBe(lines('- [ ] Buy paint', '- [ ] Order tiles', ''));
  });
});

describe('a project without any task left', () => {
  beforeEach(async () => {
    sp.add({ id: 'a', title: 'Order tiles', notes: 'Size 20x20' });
    sp.add({ id: 'b', title: 'Measure the wall', parentId: 'a' });
    await startApp();
    sp.remove('a');
  });

  it('leaves the note as it is, so that it still fits to a restored backup', async () => {
    const note = lines(
      '- [ ] <!--a--> Order tiles',
      '  - [ ] <!--b--> Measure the wall',
      '  Size 20x20',
    );
    await startApp();
    expect(readNote()).toBe(note);

    sp.add({ id: 'a', title: 'Order tiles', notes: 'Size 20x20' });
    sp.add({ id: 'b', title: 'Measure the wall', parentId: 'a' });
    await startApp();

    expect(readNote()).toBe(note);
    expect(sp.outline()).toEqual(['- Order tiles', '  - Measure the wall']);
    expect(sp.batches).toEqual([]);
  });

  it('takes the old rows out of the note with its next task', async () => {
    await changeInSp(() => sp.add({ id: 'c', title: 'Paint the wall' }));

    expect(readNote()).toBe(lines('- [ ] <!--c--> Paint the wall'));
  });
});

describe('a full browser storage', () => {
  it('does not undo what is changed in the app', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    sp.add({ id: 'a', title: 'Order tiles', notes: 'Size 20x20' });
    await startApp();

    await changeInSp(() =>
      sp.change('a', { title: 'Order blue tiles', notes: 'Ask Tom' }),
    );

    expect(sp.outline()).toEqual(['- Order blue tiles']);
    expect(sp.get('a').notes).toBe('Ask Tom');
    expect(readNote()).toBe(lines('- [ ] <!--a--> Order blue tiles', '  Ask Tom'));
  });
});

describe('a missing note', () => {
  it('is synced again when it is back', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    sp.add({ id: 'b', title: 'Paint the wall' });
    await startApp();
    const note = readNote();
    fs.unlinkSync(notePath);
    await changeInSp(() => sp.change('a', { isDone: true }));
    expect(fs.existsSync(notePath)).toBe(false);

    writeNote(note.replace('Paint the wall', 'Paint the door'));
    await wait(20000);

    expect(sp.outline()).toEqual(['x Order tiles', '- Paint the door']);
    expect(readNote()).toBe(
      lines('- [x] <!--a--> Order tiles', '- [ ] <!--b--> Paint the door'),
    );
  });
});

describe('a finished sync', () => {
  it('is followed by no further change on either side', async () => {
    sp.add({ id: 'a', title: 'Order tiles' });
    writeNote(lines('- [ ] Buy paint', ''));
    await startApp();
    await editNote((note) => note.replace('Buy paint', 'Buy blue paint'));
    await changeInSp(() => sp.change('a', { isDone: true }));
    const getState = (): unknown[] => [
      readNote(),
      fs.statSync(notePath).mtimeMs,
      sp.batches.length,
      sp.snacks.length,
    ];
    const state = getState();

    await wait(60000);

    expect(getState()).toEqual(state);
  });
});

describe('long notes, which the app imports in several steps', () => {
  const range = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

  it('get every subtask of a pasted checklist once', async () => {
    sp.add({ id: 'k', title: 'Kitchen' });
    await startApp();
    const subTasks = range(60).map((i) => `  - [ ] Step ${i}`);

    await editNote((note) => addRow(note, lines(...subTasks)));

    expect(sp.outline()).toEqual(['- Kitchen', ...range(60).map((i) => `  - Step ${i}`)]);
    expect(readNote().match(/Step 7$/gm)).toHaveLength(1);
  });

  it('get a moved subtask once', async () => {
    range(49).forEach((i) => sp.add({ id: `t${i}`, title: `Task ${i}` }));
    sp.add({ id: 'b', title: 'Bathroom' });
    sp.add({ id: 'm', title: 'Buy mirror' });
    await startApp();

    await editNote((note) =>
      note.replace(/Task/g, 'Job').replace('- [ ] <!--m-->', '    - [ ] <!--m-->'),
    );

    expect(sp.outline().slice(48)).toEqual(['- Job 48', '- Bathroom', '  - Buy mirror']);
  });

  it('keep the order of new tasks and their subtasks', async () => {
    writeNote(
      lines(...range(40).flatMap((i) => [`- [ ] Room ${i}`, `    - [ ] Clean ${i}`]), ''),
    );

    await startApp();

    expect(sp.outline()).toEqual(
      range(40).flatMap((i) => [`- Room ${i}`, `  - Clean ${i}`]),
    );
  });
});

describe('tasks without a title, which have no row in the note', () => {
  it('stay below their parent when its other subtasks change', async () => {
    sp.add({ id: 'k', title: 'Kitchen' });
    sp.add({ id: 's', title: 'Order tiles', parentId: 'k' });
    await startApp();
    sp.add({ id: 'u', title: '', parentId: 'k' });

    await editNote((note) => addRow(note, '  - [ ] Paint the wall'));

    expect(sp.outline()).toEqual([
      '- Kitchen',
      '  - Order tiles',
      '  - Paint the wall',
      '  - ',
    ]);
    expect(sp.get('u').parentId).toBe('k');
  });

  it('stay in the project next to a backlog', async () => {
    sp.add({ id: 'a', title: 'Call Anna' });
    sp.add({ id: 'u', title: '' });
    sp.add({ id: 'b', title: 'Some day' }, true);
    await startApp();

    await editNote((note) => addRow(note, '- [ ] Buy paint'));

    expect(sp.outline()).toEqual(['- Call Anna', '- Buy paint', '- ']);
    expect(sp.project.backlogTaskIds).toEqual(['b']);
  });
});

describe('a removed task', () => {
  it('leaves the message with which the app offers to undo it', async () => {
    sp.add({ id: 'a', title: 'Call Anna' });
    sp.add({ id: 'b', title: 'Write report' });
    await startApp();

    await editNote(() => lines('- [x] <!--b--> Write report', ''));

    expect(sp.outline()).toEqual(['x Write report']);
    expect(sp.snacks[sp.snacks.length - 1].type).toBe('UNDO');
  });

  it('is still a subtask when it is deleted, so that it can be restored as one', async () => {
    sp.add({ id: 'k', title: 'Kitchen' });
    sp.add({ id: 's', title: 'Order tiles', parentId: 'k' });
    sp.add({ id: 't', title: 'Paint the wall', parentId: 'k' });
    await startApp();
    const deleted: (string | null | undefined)[] = [];
    const deleteNormally = sp.api.deleteTask.getMockImplementation()!;
    sp.api.deleteTask.mockImplementation(async (id) => {
      deleted.push(sp.get(id).parentId);
      await deleteNormally(id);
    });

    await editNote((note) => note.replace(/.*Order tiles\n/, ''));

    expect(sp.outline()).toEqual(['- Kitchen', '  - Paint the wall']);
    expect(deleted).toEqual(['k']);
    expect(sp.batches).toEqual([]);
  });
});

describe('rows that cannot be read', () => {
  it('are named once in a warning', async () => {
    writeNote(lines('- [ ] <!--a-->', '- [ ] <!--b-->', '- [ ] Buy paint', ''));

    await startApp();

    const warnings = sp.snacks.filter((snack) => snack.type === 'WARNING');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].msg).toContain('line 1');
  });

  it('cause no further warning when other rows are edited', async () => {
    sp.add({ id: 'a', title: 'Call Anna' });
    writeNote(lines('- [-] <!--a--> Call Anna', '- [ ] Buy paint', ''));
    await startApp();
    expect(sp.snacks.map((snack) => snack.type)).toEqual(['WARNING']);

    await editNote((note) => note.replace('Buy paint', 'Buy blue paint'));

    expect(sp.snacks.map((snack) => snack.type)).toEqual(['WARNING', 'SUCCESS']);
    expect(sp.outline()).toEqual(['- Call Anna', '- Buy blue paint']);
    expect(readNote()).toContain('- [-] <!--a--> Call Anna\n');
  });

  it('cause no warning while they are being typed', async () => {
    writeNote(lines('- [ ] Buy paint', '- [ ] ', ''));

    await startApp();

    expect(sp.snacks.map((snack) => snack.type)).toEqual(['SUCCESS']);
    expect(readNote()).toBe(lines('- [ ] <!--new1--> Buy paint', '- [ ] ', ''));
  });
});
