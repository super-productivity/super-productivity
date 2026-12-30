import * as fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clock, createClock, MINUTE } from './testing/clock';
import { createFakeApp, FakeApp } from './testing/fake-app';
import { createTestVault, TestVault } from './testing/test-vault';
import { READ_NOTES, WRITE_NOTE } from './vault-scripts';

let clock: Clock;
let vault: TestVault;
let app: FakeApp;
/** Someone who never stops typing in the note `Work.md`. */
let isTyping: boolean;
/** Whether another program keeps the note `Work.md` from being written the next time. */
let isLocked: boolean;
/** Whether the user is in the app, or maybe in Obsidian. */
let hasFocus: boolean;
/** What the plugin has done with the text of notes. */
let access: ('read' | 'write')[];

const onScript = (script: string): void => {
  if (script === READ_NOTES || script === WRITE_NOTE) {
    access.push(script === READ_NOTES ? 'read' : 'write');
  }
  if (isTyping) {
    vault.writeNow('Work.md', vault.read('Work.md'));
  }
  if (script === WRITE_NOTE && fs.existsSync(`${vault.root}/Work.md`)) {
    fs.chmodSync(`${vault.root}/Work.md`, isLocked ? 0o444 : 0o644);
    isLocked = false;
  }
};

const createApp = (config: Record<string, unknown>): Promise<FakeApp> =>
  createFakeApp({ clock, config, onScript, hasFocus: () => hasFocus });

/** Writes a note and brings its tasks into the app. */
const start = async (content: string): Promise<void> => {
  vault.write('Work.md', content);
  await app.poll();
};

const editNote = (from: string, to: string): void =>
  vault.write('Work.md', vault.read('Work.md').replace(from, to));

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  isTyping = false;
  isLocked = false;
  hasFocus = true;
  access = [];
  clock = createClock();
  vault = createTestVault(clock);
  app = await createApp({ vaultPath: vault.root });
});

afterEach(() => {
  vault.cleanUp();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a tick in the app', () => {
  it('goes into the note with the time spent', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 90 * MINUTE });
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal [spent:: 1h 30m] %%ID%% #sp\n',
    );
    await app.poll();
    expect(app.list()).toEqual(['[x] Draft proposal']);
    expect(app.messages).toEqual([]);
  });

  it('changes no other line', async () => {
    await start('- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    await app.change('Draft proposal', { isDone: true });
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal %%ID%% #sp\n- [ ] Call Anna %%ID%% #sp\n',
    );
  });

  it('comes with the day if Obsidian Tasks does that as well', async () => {
    vault.write('.obsidian/community-plugins.json', '["obsidian-tasks-plugin"]');
    await start('- [ ] Draft proposal #sp\n');
    const doneOn = new Date(2026, 11, 22, 23, 30).getTime();
    await app.change('Draft proposal', { isDone: true, doneOn });
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal %%ID%% #sp ✅ 2026-12-22\n');
  });

  it('can be taken back', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true });
    await app.change('Draft proposal', { isDone: false });
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
  });

  it('keeps a title that was changed in the note just before', async () => {
    await start('- [ ] Draft proposal #sp\n');
    editNote('Draft', 'Send');
    await app.change('Draft proposal', { isDone: true });
    expect(vault.show('Work.md')).toBe('- [x] Send proposal %%ID%% #sp\n');
    await app.poll();
    expect(app.list()).toEqual(['[x] Send proposal']);
  });

  it('waits a moment if the note has just been changed', async () => {
    await start('- [ ] Draft proposal #sp\n');
    vault.writeNow('Work.md', `${vault.read('Work.md')}More text\n`);
    await app.change('Draft proposal', { isDone: true });
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal %%ID%% #sp\nMore text\n');
  });

  it('comes with the next poll if someone goes on typing', async () => {
    await start('- [ ] Draft proposal #sp\n');
    isTyping = true;
    await app.change('Draft proposal', { isDone: true });
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
    expect(app.messages).toEqual([]);
    isTyping = false;
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal %%ID%% #sp\n');
  });

  it('comes with the next poll if it was made on the phone', async () => {
    const phone = await createFakeApp({ clock, config: app.config, isDesktop: false });
    await start('- [ ] Draft proposal #sp\n');
    app.syncTo(phone);
    await phone.change('Draft proposal', { isDone: true, timeSpent: 5 * MINUTE });
    phone.syncTo(app);
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 5m] %%ID%% #sp\n');
    expect(phone.messages).toEqual([]);
  });

  it('is left to Obsidian for a repeating task', async () => {
    await start('- [ ] Water plants #sp 🔁 every week 📅 2026-12-23\n');
    const before = vault.read('Work.md');
    await app.change('Water plants', { isDone: true });
    await app.poll();
    expect(app.messages).toEqual(['ERROR.REPEATING']);
    expect(vault.read('Work.md')).toBe(before);
    // Obsidian Tasks adds the next one above, a copy with everything but the block ID.
    const done = `${before.replace('[ ]', '[x]').trimEnd()} ✅ 2026-12-23\n`;
    vault.write('Work.md', before.replace('2026-12-23', '2026-12-30') + done);
    await app.poll();
    expect(app.list()).toEqual(['[x] Water plants', '[ ] Water plants']);
  });

  it('is not written for a task that is not going to be done', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, doneOn: 1, wontDoOn: 1 });
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
  });
});

describe('a tick in the note', () => {
  it('goes into the app, and the time spent into the note', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { timeSpent: 20 * MINUTE });
    editNote('[ ]', '[x]');
    await app.poll();
    expect(app.list()).toEqual(['[x] Draft proposal']);
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 20m] %%ID%% #sp\n');
  });

  it('can be taken back', async () => {
    await start('- [ ] Draft proposal #sp\n');
    editNote('[ ]', '[x]');
    await app.poll();
    editNote('[x]', '[ ]');
    await app.poll();
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal']);
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
  });
});

describe('a block ID of the user', () => {
  it('stays at the end of the line, where links to it look for it', async () => {
    await start('- [ ] Draft proposal #sp 📅 2026-12-30 ^quote-1\n');
    expect(vault.show('Work.md')).toBe(
      '- [ ] Draft proposal %%ID%% #sp 📅 2026-12-30 ^quote-1\n',
    );
    await app.change('Draft proposal', { isDone: true, timeSpent: 5 * MINUTE });
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal [spent:: 5m] %%ID%% #sp 📅 2026-12-30 ^quote-1\n',
    );
    await app.poll();
    expect(app.list()).toEqual(['[x] Draft proposal']);
  });

  it('may be the same in several notes, as from a template', async () => {
    vault.write('2026-12-22.md', '- [ ] Review Tuesday #sp ^review\n');
    vault.write('2026-12-23.md', '- [ ] Review Wednesday #sp ^review\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Review Tuesday', '[ ] Review Wednesday']);
    await app.change('Review Tuesday', { isDone: true });
    await app.remove('Review Wednesday');
    expect(vault.show('2026-12-22.md')).toBe('- [x] Review Tuesday %%ID%% #sp ^review\n');
    expect(vault.show('2026-12-23.md')).toBe('- [ ] Review Wednesday ^review\n');
  });

  it('does not bring back a task that was deleted on the phone', async () => {
    const phone = await createFakeApp({ clock, config: app.config, isDesktop: false });
    await start('- [ ] Draft proposal #sp ^quote-1\n- [ ] Call Anna #sp\n');
    app.syncTo(phone);
    await phone.remove('Draft proposal');
    phone.syncTo(app);
    await app.poll();
    expect(app.list()).toEqual(['[ ] Call Anna']);
  });

  it('does not bring back a task that was deleted while the note was in use', async () => {
    await start('- [ ] Draft proposal #sp ^quote-1\n- [ ] Call Anna #sp\n');
    isTyping = true;
    await app.remove('Draft proposal');
    isTyping = false;
    await app.poll();
    expect(app.list()).toEqual(['[ ] Call Anna']);
  });

  it('leads to the task from the app', async () => {
    await start('- [ ] Draft proposal #sp ^quote-1\n');
    expect(app.getLink('Draft proposal')).toMatch(/&file=Work%23%5Equote-1$/);
  });
});

describe('a task that is deleted while its note is in use or missing', () => {
  it('stays away, and its line loses the tag as soon as the note is free', async () => {
    await start('- [ ] Draft proposal #sp\n');
    isTyping = true;
    await app.remove('Draft proposal');
    await app.poll();
    expect(app.list()).toEqual([]);
    isTyping = false;
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('Work.md')).toBe('- [ ] Draft proposal\n');
  });

  it('stays away with its subtasks', async () => {
    await start('- [ ] Launch #sp\n  - [ ] Write text #sp\n');
    isTyping = true;
    await app.remove('Launch');
    await app.poll();
    expect(app.list()).toEqual([]);
    isTyping = false;
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('Work.md')).toBe('- [ ] Launch\n  - [ ] Write text\n');
  });

  it('stays away as well if the note was missing at that moment', async () => {
    await start('- [ ] Draft proposal #sp\n');
    const content = vault.read('Work.md');
    vault.delete('Work.md');
    await app.remove('Draft proposal');
    vault.write('Work.md', content);
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('Work.md')).toBe('- [ ] Draft proposal\n');
  });

  it('has no tag any more once the day is finished', async () => {
    await start('- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    isTyping = true;
    await app.remove('Draft proposal');
    isTyping = false;
    await app.finishDay();
    expect(vault.show('Work.md')).toBe(
      '- [ ] Draft proposal\n- [ ] Call Anna %%ID%% #sp\n',
    );
  });

  it('keeps its tag if the user has added it again', async () => {
    await start('- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    isTyping = true;
    await app.remove('Draft proposal');
    await app.add('Draft');
    isTyping = false;
    await app.poll();
    await app.change('Draft proposal', { isDone: true });
    await app.finishDay();
    await app.poll();
    expect(app.list()).toEqual(['[ ] Call Anna']);
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal %%ID%% #sp\n- [ ] Call Anna %%ID%% #sp\n',
    );
  });

  it('keeps its tag then as well if another task is archived first', async () => {
    await start('- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    await app.change('Call Anna', { isDone: true });
    isTyping = true;
    await app.remove('Draft proposal');
    await app.add('Draft');
    isTyping = false;
    await app.archive();
    expect(vault.show('Work.md')).toBe(
      '- [ ] Draft proposal %%ID%% #sp\n- [x] Call Anna %%ID%% #sp\n',
    );
  });
});

describe('a note that is open in Obsidian', () => {
  it('gets the ID again if Obsidian has saved its own version over it', async () => {
    await start('- [ ] Draft proposal #sp\n');
    const line = vault.read('Work.md');
    vault.write('Work.md', '- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal', '[ ] Call Anna']);
    expect(vault.read('Work.md')).toContain(line);
  });

  it('gets the ID back into its line if the Enter key took it to the next one', async () => {
    app.config.tag = '*';
    await start('- [ ] Draft proposal\n');
    const line = vault.read('Work.md');
    editNote(' %%', '\n- [ ] Call Anna%%');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal', '[ ] Call Anna']);
    expect(vault.read('Work.md')).toContain(line);
    expect(vault.show('Work.md')).toBe(
      '- [ ] Draft proposal %%ID%%\n- [ ] Call Anna %%ID%%\n',
    );
  });

  it('does so as well if the next one is done already', async () => {
    app.config.tag = '*';
    await start('- [ ] Draft proposal\n');
    editNote(' %%', '\n- [x] Call Anna%%');
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%%\n- [x] Call Anna\n');
    const restarted = await createApp(app.config);
    app.syncTo(restarted);
    await restarted.poll();
    expect(restarted.list()).toEqual(['[ ] Draft proposal']);
  });

  it('takes text that is typed behind the ID for a part of the task', async () => {
    app.config.tag = '*';
    await start('- [ ] Draft proposal\n');
    editNote('%%\n', '%% today\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal today']);
  });

  it('is not written to for a minute while the user is not in the app', async () => {
    hasFocus = false;
    vault.writeNow('Work.md', '- [ ] Draft proposal #sp\n');
    clock.advance(MINUTE / 2);
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('Work.md')).toBe('- [ ] Draft proposal #sp\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal']);
  });
});

describe('finishing the day', () => {
  it.each(['Work', 'Backup'])(
    'ignores a two-way connection only tested for %s',
    async (folder) => {
      app.config.vaultPath = `${vault.root}/Work`;
      app.config.twoWaySync = { isDone: 'pullOnly' };
      const note = '- [ ] Draft proposal %%sp-abcd1234%% #sp\n';
      vault.write('Work/Plan.md', note);
      vault.write('Backup/Plan.md', note);
      await app.poll();
      await app.change('Draft proposal', { isDone: true, timeSpent: 10 * MINUTE });

      await app.testConnection({
        vaultPath: `${vault.root}/${folder}`,
        twoWaySync: { isDone: 'both' },
      });
      await app.finishDay();

      expect(vault.read('Work/Plan.md')).toBe(note);
      expect(vault.read('Backup/Plan.md')).toBe(note);
      expect(access).not.toContain('write');
    },
  );

  it('brings the last minutes into the note', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    await app.finishDay();
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 45m] %%ID%% #sp\n');
    expect(app.list()).toEqual([]);
  });

  it('finds a task that has just been moved to another note', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    vault.writeNow('Done.md', vault.read('Work.md'));
    vault.delete('Work.md');
    clock.advance(MINUTE / 6);
    await app.finishDay();
    expect(vault.show('Done.md')).toBe('- [x] Draft proposal [spent:: 45m] %%ID%% #sp\n');
  });

  it('waits for a note that has just been changed', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    vault.writeNow('Work.md', `${vault.read('Work.md')}Some text\n`);
    await app.finishDay();
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal [spent:: 45m] %%ID%% #sp\nSome text\n',
    );
  });

  it('waits as well if another program has locked the note', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    isLocked = true;
    await app.finishDay();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 45m] %%ID%% #sp\n');
  });

  it('does not keep the user waiting otherwise', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    const before = Date.now();
    await app.finishDay();
    // The minute is what each step of the test app takes.
    expect(Date.now() - before).toBeLessThan(MINUTE + 5000);
  });

  it('is not cut short by another folder that can not be read', async () => {
    await start('- [ ] Draft proposal #sp\n');
    app.config.vaultPath = `${vault.root}/not-there`;
    await expect(app.testConnection()).rejects.toThrow('ERROR.FOLDER_MISSING');
    app.config.vaultPath = vault.root;
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    vault.writeNow('Work.md', `${vault.read('Work.md')}Some text\n`);
    await app.finishDay();
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal [spent:: 45m] %%ID%% #sp\nSome text\n',
    );
  });

  it('works offline, when the app does not poll', async () => {
    await start('- [ ] Draft proposal #sp\n');
    vi.stubGlobal('navigator', { onLine: false });
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    clock.advance(10 * MINUTE);
    await app.finishDay();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 45m] %%ID%% #sp\n');
  });

  it('brings ticks from the phone as well if the computer has just woken up', async () => {
    const phone = await createFakeApp({ clock, config: app.config, isDesktop: false });
    await start('- [ ] Draft proposal #sp\n');
    clock.sleep(8 * 60 * MINUTE);
    app.syncTo(phone);
    await phone.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    phone.syncTo(app);
    await app.finishDay();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 30m] %%ID%% #sp\n');
  });

  it('is not needed: moving finished tasks to the archive does the same', async () => {
    await start('- [ ] Launch #sp\n  - [ ] Write text #sp\n- [ ] Call Anna #sp\n');
    vi.stubGlobal('navigator', { onLine: false });
    await app.change('Write text', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Launch', { isDone: true, timeSpent: 60 * MINUTE });
    await app.change('Write text', { timeSpent: 45 * MINUTE });
    await app.change('Launch', { timeSpent: 90 * MINUTE });
    await app.archive();
    expect(app.list()).toEqual(['[ ] Call Anna']);
    expect(vault.show('Work.md')).toBe(
      [
        '- [x] Launch [spent:: 1h 30m] %%ID%% #sp',
        '  - [x] Write text [spent:: 45m] %%ID%% #sp',
        '- [ ] Call Anna %%ID%% #sp\n',
      ].join('\n'),
    );
  });

  it('changes nothing for a provider that is switched off', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { isDone: true, timeSpent: 30 * MINUTE });
    await app.change('Draft proposal', { timeSpent: 45 * MINUTE });
    clock.advance(10 * MINUTE);
    await app.finishDay();
    expect(vault.show('Work.md')).toBe('- [x] Draft proposal [spent:: 30m] %%ID%% #sp\n');
  });
});

describe('the notes of a vault', () => {
  it('are read and written only if it has to be, and only once', async () => {
    vault.write('Home.md', '- [ ] Buy milk #sp\n');
    await start('- [ ] Draft proposal #sp\n');
    access = [];
    await app.poll();
    expect(access).toEqual([]);
    await app.change('Draft proposal', { isDone: true });
    expect(access).toEqual(['read', 'write']);
    access = [];
    await app.remove('Draft proposal');
    expect(access).toEqual(['read', 'write']);
  });
});

describe('two folders with a provider each', () => {
  let home: FakeApp;

  beforeEach(async () => {
    app = await createApp({ vaultPath: `${vault.root}/Work` });
    home = await createFakeApp({
      clock,
      config: { vaultPath: `${vault.root}/Home` },
      issueProviderId: 'home',
    });
    vault.write('Work/Plan.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
  });

  it('have one task for a note that moves from one to the other', async () => {
    vault.write('Home/Plan.md', vault.read('Work/Plan.md'));
    vault.delete('Work/Plan.md');
    app.syncTo(home);
    await home.poll();
    expect(home.list()).toEqual(['[ ] Draft proposal']);
  });

  it('bring in everything at first, whatever the other one has', async () => {
    vault.write('Home/Garden.md', '- [ ] Buy seeds %%sp-abcd1234%% #sp\n');
    app.syncTo(home);
    await home.poll();
    expect(home.list()).toEqual(['[ ] Draft proposal', '[ ] Buy seeds']);
  });
});

describe('two computers', () => {
  it('have one task for a line, even if the vault is synced before the app', async () => {
    const laptop = await createApp(app.config);
    await start('- [ ] Draft proposal #sp\n');
    app.syncTo(laptop);
    await start(`${vault.read('Work.md')}- [ ] Call Anna #sp\n`);
    await laptop.poll();
    expect(laptop.list()).toEqual(['[ ] Draft proposal']);
    app.syncTo(laptop);
    await laptop.poll();
    expect(laptop.list()).toEqual(['[ ] Draft proposal', '[ ] Call Anna']);
  });

  it('leave the line to the other task if both had made one and one is deleted', async () => {
    await start('- [ ] Draft proposal #sp\n');
    const task = app.task('Draft proposal');
    app.setTasks([task, { ...task, id: 'from-laptop' }], []);
    await app.remove('Draft proposal');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal']);
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
    await app.remove('Draft proposal');
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal\n');
  });

  it('are not set back by an old copy of the vault', async () => {
    const oldVault = createTestVault(clock);
    const laptop = await createApp({ vaultPath: oldVault.root });
    await start('- [ ] Draft proposal #sp\n');
    oldVault.write('Work.md', vault.read('Work.md'));
    editNote('[ ] Draft', '[x] Send');
    await app.poll();
    app.syncTo(laptop);
    await laptop.poll();
    expect(laptop.list()).toEqual(['[x] Send proposal']);
    expect(oldVault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
    oldVault.cleanUp();
  });
});
