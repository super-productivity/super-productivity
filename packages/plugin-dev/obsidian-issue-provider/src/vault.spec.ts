import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isIdWritten, NoteTask } from './note';
import { withId } from './task-id';
import { TaskLine } from './task-line';
import { getTitle } from './task-text';
import { Clock, createClock, MINUTE } from './testing/clock';
import { runScript, writeFile } from './testing/run-script';
import { createTestVault, TestVault } from './testing/test-vault';
import { createVault, RunScript, Vault } from './vault';

let clock: Clock;
let files: TestVault;

const open = (folder = files.root, run: RunScript = runScript, hasFocus = true): Vault =>
  createVault({ folder, marker: 'sp', run, hasFocus: () => hasFocus });
const lookAgain = async (vault: Vault): Promise<void> => {
  clock.advance(MINUTE);
  await vault.refresh();
};
const titles = (vault: Vault): string[] =>
  vault
    .getTasks()
    .map((task) => getTitle(task.line, 'sp'))
    .sort();
const addId = (task: NoteTask): TaskLine => withId(task.line, task.id);

beforeEach(() => {
  clock = createClock();
  files = createTestVault(clock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  files.cleanUp();
});

describe('refresh', () => {
  it('finds the marked tasks of all notes', async () => {
    files.write('Inbox.md', '- [ ] Call Anna #sp\n- [ ] Not marked');
    files.write('Work/Projects/Website.md', '- [ ] Draft proposal #SP');
    files.write('Work/Upper.MD', '- [ ] Upper case #sp');
    files.write('Work/Empty.md', '');
    files.write('Work/data.txt', '- [ ] No note #sp');
    files.write('.trash/Old.md', '- [ ] Deleted #sp');
    const vault = open();
    await vault.refresh();
    expect(titles(vault)).toEqual(['Call Anna', 'Draft proposal', 'Upper case']);
    expect(vault.getTasks().map((task) => task.path)).toContain(
      'Work/Projects/Website.md',
    );
    expect(vault.getSettings().name).toBe(path.basename(files.root));
  });

  it('stays in the given folder, and still knows the vault around it', async () => {
    files.write('Private.md', '- [ ] Private #sp');
    files.write('Work/Plans/Website.md', '- [ ] Draft #sp');
    files.write('.obsidian/app.json', '{"userIgnoreFilters":["Work/Archive/"]}');
    files.write('Work/Archive/Old.md', '- [ ] Old #sp');
    const vault = open(path.join(files.root, 'Work'));
    await vault.refresh();
    expect(vault.getTasks().map((task) => task.path)).toEqual(['Work/Plans/Website.md']);
    expect(vault.getSettings().name).toBe(path.basename(files.root));
  });

  it.each([
    ['a slash at the end', (root: string) => `${root}/`],
    ['quotes, as copied on Windows', (root: string) => `"${root}"`],
    ['spaces around', (root: string) => ` ${root} `],
    ['the home folder as ~', (root: string) => `~/${path.basename(root)}`],
    ['no home folder at all', (root: string) => path.basename(root)],
  ])('understands a folder with %s', async (_name, toInput) => {
    vi.stubEnv('HOME', path.dirname(files.root));
    files.write('Inbox.md', '- [ ] Call Anna #sp');
    const vault = open(toInput(files.root));
    await vault.refresh();
    expect(titles(vault)).toEqual(['Call Anna']);
  });

  it('says what is wrong with a folder', async () => {
    files.write('Inbox.md', '');
    await expect(open(`${files.root}/Nowhere`).refresh()).rejects.toThrow(
      'ERROR.FOLDER_MISSING',
    );
    await expect(open(`${files.root}/Inbox.md`).refresh()).rejects.toThrow(
      'ERROR.FOLDER_MISSING',
    );
    fs.chmodSync(files.root, 0o555);
    await expect(open().refresh()).rejects.toThrow('ERROR.FOLDER_READ_ONLY');
    fs.chmodSync(files.root, 0o755);
    fs.rmdirSync(path.join(files.root, '.obsidian'));
    await expect(open().refresh()).rejects.toThrow('ERROR.NO_VAULT');
  });

  it('skips excluded notes and templates', async () => {
    files.write('.obsidian/app.json', '{"userIgnoreFilters":["Archive/"]}');
    files.write('.obsidian/templates.json', '{"folder":"Templates"}');
    files.write('.obsidian/daily-notes.json', 'not JSON');
    files.write('Archive/2025.md', '- [ ] Archived #sp');
    files.write('Templates/Meeting.md', '- [ ] Write minutes #sp');
    files.write('Meeting.md', '- [ ] Real #sp');
    const vault = open();
    await vault.refresh();
    expect(titles(vault)).toEqual(['Real']);
  });

  it('notices what has changed since the last look', async () => {
    files.write('A.md', '- [ ] One #sp');
    files.write('B.md', '- [ ] Two #sp');
    files.write('C.md', '- [ ] Three #sp');
    const vault = open();
    await vault.refresh();
    files.writeNow('A.md', '- [ ] One changed #sp');
    files.delete('B.md');
    files.writeNow('New/D.md', '- [ ] Four #sp');
    await vault.refresh();
    expect(titles(vault)).toEqual(['One', 'Three', 'Two']);
    await lookAgain(vault);
    expect(titles(vault)).toEqual(['Four', 'One changed', 'Three']);
  });

  it('reads only changed notes again', async () => {
    files.write('A.md', '- [ ] One #sp');
    files.write('B.md', 'No task');
    const read: unknown[] = [];
    const vault = open(files.root, (script, args) => {
      if (script.includes('results')) read.push(args[1]);
      return runScript(script, args);
    });
    await vault.refresh();
    files.write('A.md', '- [ ] One changed #sp');
    await lookAgain(vault);
    await lookAgain(vault);
    expect(read).toEqual([['A.md', 'B.md'], ['A.md']]);
  });

  it('goes through a large vault in small steps', async () => {
    for (let i = 0; i < 20; i++) {
      files.write(`Folder ${i}/Note.md`, `- [ ] Task ${i} #sp`);
    }
    let steps = 0;
    const vault = open(files.root, (script, args) => {
      steps++;
      // No time at all: one folder or one note for each step.
      return runScript(script, args.length > 2 ? [...args.slice(0, -1), 0] : args);
    });
    await vault.refresh();
    expect(vault.getTasks()).toHaveLength(20);
    expect(steps).toBeGreaterThan(40);
  });

  it('leaves out a note that is not UTF-8', async () => {
    files.write('Old.md', '');
    fs.writeFileSync(
      path.join(files.root, 'Old.md'),
      Buffer.from('- [ ] Caf\xe9 #sp', 'latin1'),
    );
    const vault = open();
    await vault.refresh();
    expect(vault.getTasks()).toEqual([]);
  });

  it('keeps the planned ID of a line while the note changes', async () => {
    files.write('A.md', '- [ ] One #sp');
    const vault = open();
    await vault.refresh();
    const [{ id }] = vault.getTasks();
    files.write('A.md', 'New line\n- [ ] One #sp');
    await lookAgain(vault);
    expect(vault.getTasks()[0]).toMatchObject({ id, index: 1 });
  });

  it('works after a failure', async () => {
    const vault = open();
    files.write('A.md', '- [ ] One #sp');
    fs.chmodSync(files.root, 0o555);
    await expect(vault.refresh()).rejects.toThrow();
    fs.chmodSync(files.root, 0o755);
    await vault.refresh();
    expect(titles(vault)).toEqual(['One']);
  });
});

describe('the same ID in several notes', () => {
  it('is one task, taken from the note that changed last', async () => {
    files.write('Today.md', '- [ ] Report %%sp-abcd1234%% #sp');
    files.write('Yesterday.md', '- [ ] Report %%sp-abcd1234%% #sp');
    files.write('Today.md', '- [ ] Report v2 %%sp-abcd1234%% #sp');
    const vault = open();
    await vault.refresh();
    expect(vault.getTasks()).toHaveLength(1);
    expect(vault.getTask('sp-abcd1234')?.path).toBe('Today.md');
  });

  it('is done as soon as one of them is', async () => {
    files.write('Yesterday.md', '- [x] Report %%sp-abcd1234%% #sp');
    files.write('Today.md', '- [ ] Report %%sp-abcd1234%% #sp');
    const vault = open();
    await vault.refresh();
    expect(vault.getTask('sp-abcd1234')?.path).toBe('Yesterday.md');
  });
});

describe('edit', () => {
  it('writes the changed lines and knows the new state at once', async () => {
    files.write('A.md', '# Plan\r\n- [ ] One #sp\r\n- [ ] Two');
    const vault = open();
    await vault.refresh();
    const [{ id }] = vault.getTasks();
    expect(await vault.edit('A.md', addId)).toBe(true);
    expect(files.read('A.md')).toBe(`# Plan\r\n- [ ] One %%${id}%% #sp\r\n- [ ] Two`);
    expect(vault.getTasks().map(isIdWritten)).toEqual([true]);
  });

  it('works on what the note is now', async () => {
    files.write('A.md', '- [ ] One #sp');
    const vault = open();
    await vault.refresh();
    files.write('A.md', 'New line\n- [ ] One #sp\n- [ ] Two #sp');
    await vault.edit('A.md', addId);
    expect(files.read('A.md')).toMatch(
      /^New line\n- \[ \] One %%sp-\w{8}%% #sp\n- \[ \] Two %%sp-\w{8}%% #sp$/,
    );
  });

  it('does not touch a file when nothing changes', async () => {
    files.write('A.md', '- [ ] One #sp');
    const vault = open();
    await vault.refresh();
    const before = fs.statSync(path.join(files.root, 'A.md')).mtimeMs;
    expect(await vault.edit('A.md', (task) => task.line)).toBe(true);
    expect(fs.statSync(path.join(files.root, 'A.md')).mtimeMs).toBe(before);
  });

  it.each([
    ['five seconds', true, 5000],
    ['a minute if the user is not in the app, but maybe in the note,', false, MINUTE],
  ])('waits %s after a change', async (_name, hasFocus, wait) => {
    files.writeNow('A.md', '- [ ] One #sp');
    const vault = open(files.root, runScript, hasFocus);
    await vault.refresh();
    clock.advance(wait / 2);
    expect(await vault.edit('A.md', addId)).toBe(false);
    expect(files.read('A.md')).toBe('- [ ] One #sp');
    clock.advance(wait / 2);
    expect(await vault.edit('A.md', addId)).toBe(true);
  });

  it('does not take its own change for typing', async () => {
    files.write('A.md', '- [ ] One #sp');
    const vault = open();
    await vault.refresh();
    await vault.edit('A.md', addId);
    expect(await vault.edit('A.md', (task) => withId(task.line, null))).toBe(true);
    expect(files.read('A.md')).toBe('- [ ] One #sp');
  });

  it('gives up when the note changes in the same moment', async () => {
    files.write('A.md', '- [ ] One #sp');
    const vault = open(files.root, async (script, args) => {
      if (script.includes('writeFileSync')) files.write('A.md', 'Typed\n- [ ] One #sp');
      return runScript(script, args);
    });
    await vault.refresh();
    expect(await vault.edit('A.md', addId)).toBe(false);
    expect(files.read('A.md')).toBe('Typed\n- [ ] One #sp');
  });

  it('puts the note back if the disk is full', async () => {
    const before = '- [ ] One #sp\nMore text';
    files.write('A.md', before);
    // Like a real disk: it takes what fits and then fails.
    const writeFileSync = (file: string, content: string): void => {
      writeFile(file, content.slice(0, before.length));
      if (content.length > before.length) throw new Error('No space left');
    };
    const vault = open(files.root, (script, args) =>
      runScript(script, args, { writeFileSync }),
    );
    await vault.refresh();
    await expect(vault.edit('A.md', addId)).rejects.toThrow('No space left');
    expect(files.read('A.md')).toBe(before);
  });

  it('has nothing to do for a note that is gone', async () => {
    files.write('A.md', '- [ ] One #sp');
    const vault = open();
    await vault.refresh();
    files.delete('A.md');
    expect(await vault.edit('A.md', addId)).toBe(true);
    expect(vault.getTasks()).toEqual([]);
  });

  it('runs one after the other', async () => {
    files.write('A.md', '- [ ] One #sp\n- [ ] Two #sp');
    const vault = open();
    await vault.refresh();
    const change = (index: number) => (task: NoteTask) =>
      task.index === index ? addId(task) : task.line;
    const results = await Promise.all([
      vault.edit('A.md', change(0)),
      vault.edit('A.md', change(1)),
    ]);
    expect(results).toEqual([true, true]);
    expect(files.read('A.md').match(/%%sp-/g)).toHaveLength(2);
  });
});
