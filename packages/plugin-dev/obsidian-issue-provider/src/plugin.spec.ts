import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clock, createClock } from './testing/clock';
import { createFakeApp, FakeApp, TODAY } from './testing/fake-app';
import { createTestVault, TestVault } from './testing/test-vault';

let clock: Clock;
let vault: TestVault;
let app: FakeApp;

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  clock = createClock();
  vault = createTestVault(clock);
  app = await createFakeApp({ clock, config: { vaultPath: vault.root } });
});

afterEach(() => {
  vault.cleanUp();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('import', () => {
  it('brings marked tasks into the app once and gives their lines an ID', async () => {
    vault.write('Work.md', '# Work\n\n- [ ] Draft proposal #sp\n- [ ] Buy milk\n');
    await app.poll();
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal']);
    expect(vault.show('Work.md')).toBe(
      '# Work\n\n- [ ] Draft proposal %%ID%% #sp\n- [ ] Buy milk\n',
    );
  });

  it('leaves it to the user when to do a task without a day', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    expect(app.task('Draft proposal').dueDay).toBeFalsy();
  });

  it('takes every open task with `*`', async () => {
    app.config.tag = '*';
    vault.write('Work.md', '- [ ] Buy milk\n- [x] Buy bread\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Buy milk']);
    expect(vault.show('Work.md')).toBe('- [ ] Buy milk %%ID%%\n- [x] Buy bread\n');
  });

  it('brings subtasks along, and later ones to the same task', async () => {
    vault.write('Work.md', '- [ ] Launch #sp\n  - [ ] Write text #sp\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Launch', '  [ ] Write text']);
    vault.write('Work.md', `${vault.read('Work.md')}  - [ ] Send mail #sp\n`);
    await app.poll();
    await app.poll();
    expect(app.list()).toEqual(['[ ] Launch', '  [ ] Write text', '  [ ] Send mail']);
  });

  it('gives the app the other tags, not as part of the title', async () => {
    vault.write('Work.md', '- [ ] Call Anna #sp #work #phone\n');
    await app.poll();
    expect(app.task('Call Anna').tagIds).toEqual(['work', 'phone']);
  });

  it('waits while someone is typing', async () => {
    vault.writeNow('Work.md', '- [ ] Dra #sp\n');
    await app.poll();
    expect(app.list()).toEqual([]);
    vault.write('Work.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal']);
  });

  it('takes a copy in the note of the next day for the same task', async () => {
    vault.write('2026-12-22.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    vault.write('2026-12-23.md', vault.read('2026-12-22.md'));
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal']);
    await app.change('Draft proposal', { isDone: true });
    await app.poll();
    expect(app.list()).toEqual(['[x] Draft proposal']);
    expect(vault.show('2026-12-22.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
    expect(vault.show('2026-12-23.md')).toBe('- [x] Draft proposal %%ID%% #sp\n');
  });

  it('does not bring back a task that was deleted on the phone', async () => {
    const phone = await createFakeApp({ clock, config: app.config, isDesktop: false });
    vault.write('Work.md', '- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    await app.poll();
    app.syncTo(phone);
    await phone.remove('Draft proposal');
    phone.syncTo(app);
    await app.poll();
    expect(app.list()).toEqual(['[ ] Call Anna']);
    expect(phone.messages).toEqual([]);
  });

  it('brings everything into an app that has nothing yet', async () => {
    vault.write(
      'Work.md',
      '- [ ] Launch %%sp-abcd1234%% #sp\n  - [ ] Write text %%sp-abcd1235%% #sp\n',
    );
    await app.poll();
    expect(app.list()).toEqual(['[ ] Launch', '  [ ] Write text']);
  });
});

describe('adding by hand', () => {
  const NOTE = [
    '- [ ] Draft proposal #sp',
    '- [ ] Call Anna #sp',
    '- [x] Draft agenda %%sp-4k2m9x7s%% #sp\n',
  ].join('\n');

  it('finds open tasks and changes nothing', async () => {
    vault.write('Work.md', NOTE);
    const found = await app.search('draft');
    expect(found.map(({ title }) => title)).toEqual(['Draft proposal']);
    expect(vault.read('Work.md')).toBe(NOTE);
  });

  it('shows what was changed last first, and not hundreds of tasks', async () => {
    vault.write('A.md', '- [ ] Draft agenda #sp\n');
    vault.write('Z.md', '- [ ] Draft proposal #sp\n');
    vault.write('B.md', '- [ ] Draft letter #sp\n');
    const found = await app.search('');
    expect(found.map(({ title }) => title)).toEqual([
      'Draft letter',
      'Draft proposal',
      'Draft agenda',
    ]);
    vault.write('C.md', '- [ ] Draft #sp\n'.repeat(60));
    expect(await app.search('draft')).toHaveLength(50);
  });

  it('gives only the line of that task an ID', async () => {
    vault.write('Work.md', NOTE);
    await app.add('draft');
    expect(app.list()).toEqual(['[ ] Draft proposal']);
    expect(vault.show('Work.md')).toBe(
      NOTE.replace('#sp', '%%ID%% #sp').replace('%%sp-4k2m9x7s%%', '%%ID%%'),
    );
  });

  it('brings the open subtasks along that are not in the app yet', async () => {
    vault.write(
      'Work.md',
      '- [ ] Launch #sp\n  - [ ] Write text #sp\n  - [ ] Send mail #sp\n  - [x] Plan #sp\n',
    );
    await app.add('mail');
    await app.add('launch');
    expect(app.list()).toEqual(['[ ] Send mail', '[ ] Launch', '  [ ] Write text']);
  });

  it('brings back a task that the app has lost, such as with an older backup', async () => {
    vault.write('Work.md', '- [ ] Call Anna #sp\n');
    await app.poll();
    const backup = await createFakeApp({ clock, config: app.config, isDesktop: false });
    app.syncTo(backup);
    vault.write('Work.md', `${vault.read('Work.md')}- [ ] Draft proposal #sp\n`);
    await app.poll();
    backup.syncTo(app);
    await app.poll();
    expect(app.list()).toEqual(['[ ] Call Anna']);
    await app.add('draft');
    await app.change('Draft proposal', { isDone: true });
    expect(app.list()).toEqual(['[ ] Call Anna', '[x] Draft proposal']);
    expect(vault.show('Work.md')).toBe(
      '- [ ] Call Anna %%ID%% #sp\n- [x] Draft proposal %%ID%% #sp\n',
    );
  });

  it('plans a task for today unless the note has a day for it', async () => {
    vault.write(
      'Work.md',
      '- [ ] Draft proposal #sp\n- [ ] Call Anna #sp ⏳ 2026-12-30\n',
    );
    await app.add('draft');
    await app.add('anna');
    vault.write('Work.md', vault.read('Work.md').replace('Draft', 'Send'));
    await app.poll();
    expect(app.task('Send proposal').dueDay).toBe(TODAY);
    expect(app.task('Call Anna').dueDay).toBe('2026-12-30');
  });

  it('gives the line its ID later if someone is typing', async () => {
    let isTyping = true;
    const typing = (): void => {
      if (isTyping) {
        vault.writeNow('Work.md', '- [ ] Draft proposal #sp\n');
      }
    };
    app = await createFakeApp({ clock, config: app.config, onScript: typing });
    vault.write('Work.md', '- [ ] Draft proposal #sp\n');
    await app.add('draft');
    expect(vault.read('Work.md')).toBe('- [ ] Draft proposal #sp\n');
    isTyping = false;
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
    expect(app.list()).toEqual(['[ ] Draft proposal']);
  });
});

describe('a note that changes', () => {
  it('is no news for the tasks that stay the same', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    await app.poll();
    const { issueLastUpdated } = app.task('Draft proposal');
    vault.write('Work.md', vault.read('Work.md').replace('Anna', 'Ben'));
    await app.poll();
    expect(app.list()).toEqual(['[ ] Draft proposal', '[ ] Call Ben']);
    expect(app.task('Draft proposal').issueLastUpdated).toBe(issueLastUpdated);
  });

  it('may lose the line of a task, which then goes on in the app alone', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    vault.write('Work.md', 'Nothing to do\n');
    await app.change('Draft proposal', { isDone: true });
    await app.poll();
    await app.remove('Draft proposal');
    expect(vault.read('Work.md')).toBe('Nothing to do\n');
    expect(app.messages).toEqual([]);
  });
});

describe('deleting', () => {
  it('leaves the line without the tag, so that the task does not come back', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp 📅 2026-12-30\n');
    await app.poll();
    await app.remove('Draft proposal');
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('Work.md')).toBe('- [ ] Draft proposal 📅 2026-12-30\n');
  });

  it('marks the line with `*`', async () => {
    app.config.tag = '*';
    vault.write('Work.md', '- [ ] Buy milk\n');
    await app.poll();
    await app.remove('Buy milk');
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('Work.md')).toBe('- [ ] Buy milk %%no-sp%%\n');
  });

  it('includes the subtasks, except for one that is a task of its own by now', async () => {
    vault.write(
      'Work.md',
      '- [ ] Launch #sp\n  - [ ] Write text #sp\n  - [ ] Send mail #sp\n',
    );
    await app.poll();
    await app.change('Send mail', { parentId: undefined });
    await app.remove('Launch');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Send mail']);
    expect(vault.show('Work.md')).toBe(
      '- [ ] Launch\n  - [ ] Write text\n  - [ ] Send mail %%ID%% #sp\n',
    );
  });

  it('includes copies in other notes', async () => {
    vault.write('2026-12-22.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    vault.write('2026-12-23.md', vault.read('2026-12-22.md'));
    await app.remove('Draft proposal');
    await app.poll();
    expect(app.list()).toEqual([]);
    expect(vault.read('2026-12-22.md')).toBe('- [ ] Draft proposal\n');
    expect(vault.read('2026-12-23.md')).toBe('- [ ] Draft proposal\n');
  });
});

describe('without the vault', () => {
  it('stays quiet and catches up later', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp\n- [ ] Call Anna #sp\n');
    await app.poll();
    app.config.vaultPath = `${vault.root}/not-there`;
    await app.poll();
    await app.change('Draft proposal', { isDone: true });
    expect(await app.search('draft')).toEqual([]);
    expect(app.messages).toEqual([]);
    app.config.vaultPath = vault.root;
    await app.poll();
    expect(vault.show('Work.md')).toBe(
      '- [x] Draft proposal %%ID%% #sp\n- [ ] Call Anna %%ID%% #sp\n',
    );
  });

  it('says what is wrong when the user tests the connection', async () => {
    expect(await app.testConnection()).toBe(true);
    app.config.vaultPath = `${vault.root}/not-there`;
    await expect(app.testConnection()).rejects.toThrow('ERROR.FOLDER_MISSING');
    const phone = await createFakeApp({ clock, config: app.config, isDesktop: false });
    await expect(phone.testConnection()).rejects.toThrow('Only in the desktop app');
  });
});

describe('link', () => {
  it('opens the note at the task', async () => {
    vault.write('Projects/Work.md', '- [ ] Draft proposal #sp ^draft\n');
    await app.poll();
    expect(app.getLink('Draft proposal')).toMatch(
      /^obsidian:\/\/open\?vault=Vault%20\w+&file=Projects%2FWork%23%5Edraft$/,
    );
  });

  it('is empty for a task whose line is gone', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    vault.delete('Work.md');
    await app.poll();
    expect(app.getLink('Draft proposal')).toBe('');
  });

  it('is left to the app before the vault was read', async () => {
    vault.write('Work.md', '- [ ] Draft proposal #sp\n');
    await app.poll();
    const restarted = await createFakeApp({ clock, config: app.config });
    app.syncTo(restarted);
    expect(restarted.getLink('Draft proposal')).toBe('');
  });
});
