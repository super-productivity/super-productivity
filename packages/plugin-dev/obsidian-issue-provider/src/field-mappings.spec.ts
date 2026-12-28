import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPushableMapping } from '../../../../src/app/plugins/issue-provider/plugin-sync-direction.util';
import { createFieldMappings } from './field-mappings';
import { Clock, createClock } from './testing/clock';
import { createFakeApp, FakeApp } from './testing/fake-app';
import { createTestVault, TestVault } from './testing/test-vault';

let clock: Clock;
let vault: TestVault;
let app: FakeApp;
/** Someone who never stops typing in the note `Work.md`. */
let isTyping: boolean;

/** Writes a note and brings its tasks into the app. */
const start = async (content: string): Promise<void> => {
  vault.write('Work.md', content);
  await app.poll();
};

const editNote = (from: string, to: string): void =>
  vault.write('Work.md', vault.read('Work.md').replace(from, to));

beforeEach(async () => {
  isTyping = false;
  clock = createClock();
  vault = createTestVault(clock);
  app = await createFakeApp({
    clock,
    config: { vaultPath: vault.root },
    onScript: () => isTyping && vault.writeNow('Work.md', vault.read('Work.md')),
  });
});

afterEach(() => {
  vault.cleanUp();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('writes the tick into the note, nothing else', () => {
  const writable = createFieldMappings(() => false).filter(isPushableMapping);
  expect(writable.map(({ taskField }) => taskField)).toEqual(['isDone']);
});

describe('the direction chosen for the tick', () => {
  const tickInBoth = async (direction: string): Promise<void> => {
    app.config.twoWaySync = { isDone: direction };
    await start('- [ ] In the app #sp\n- [ ] In the note #sp\n');
    await app.change('In the app', { isDone: true });
    editNote('[ ] In the note', '[x] In the note');
    await app.poll();
    await app.poll();
    await app.finishDay();
  };

  it('can be only from the note', async () => {
    await tickInBoth('pullOnly');
    expect(vault.show('Work.md')).toBe(
      '- [ ] In the app %%ID%% #sp\n- [x] In the note %%ID%% #sp\n',
    );
    // Both were done, so finishing the day has moved them to the archive.
    expect(app.list()).toEqual([]);
  });

  it('can be only from the app', async () => {
    await tickInBoth('pushOnly');
    expect(vault.show('Work.md')).toBe(
      '- [x] In the app %%ID%% #sp\n- [x] In the note %%ID%% #sp\n',
    );
    expect(app.list()).toEqual(['[ ] In the note']);
  });

  it('can be neither', async () => {
    await tickInBoth('off');
    expect(vault.show('Work.md')).toBe(
      '- [ ] In the app %%ID%% #sp\n- [x] In the note %%ID%% #sp\n',
    );
    expect(app.list()).toEqual(['[ ] In the note']);
  });

  it('can be changed while the app is running', async () => {
    await start('- [ ] Draft proposal #sp\n');
    app.config.twoWaySync = { isDone: 'pullOnly' };
    await app.change('Draft proposal', { isDone: true });
    await app.poll();
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
  });

  it('tells the user about a tick that no poll would bring into the note', async () => {
    app.config.twoWaySync = { isDone: 'pushOnly' };
    await start('- [ ] Draft proposal #sp\n');
    isTyping = true;
    await app.change('Draft proposal', { isDone: true });
    expect(app.messages).toEqual(['ERROR.IN_USE']);
  });
});

describe('the title', () => {
  it('comes from the note and never goes there', async () => {
    await start('- [ ] Draft proposal #sp\n');
    await app.change('Draft proposal', { title: 'My proposal' });
    expect(vault.show('Work.md')).toBe('- [ ] Draft proposal %%ID%% #sp\n');
    editNote('Draft', 'Send');
    await app.poll();
    expect(app.list()).toEqual(['[ ] Send proposal']);
    expect(app.messages).toEqual([]);
  });
});

describe('dates', () => {
  const NOTE = '- [ ] Draft proposal #sp ⏳ 2026-12-30 📅 2026-12-31\n';

  it('come from the note', async () => {
    await start(NOTE);
    expect(app.task('Draft proposal')).toMatchObject({
      dueDay: '2026-12-30',
      deadlineDay: '2026-12-31',
    });
    editNote(' ⏳ 2026-12-30 📅 2026-12-31', ' 📅 2027-01-04');
    await app.poll();
    expect(app.task('Draft proposal')).toMatchObject({
      dueDay: null,
      deadlineDay: '2027-01-04',
    });
  });

  it('go from the task as well if the user asks for news of it alone', async () => {
    await start(NOTE);
    const restarted = await createFakeApp({ clock, config: app.config });
    app.syncTo(restarted);
    editNote(' ⏳ 2026-12-30', '');
    await restarted.refresh('Draft proposal');
    expect(restarted.task('Draft proposal').dueDay).toBeNull();
  });

  it('that the user changes in the app stay there', async () => {
    await start(NOTE);
    await app.change('Draft proposal', { dueDay: '2027-01-02', deadlineDay: null });
    await app.poll();
    expect(vault.show('Work.md')).toBe(NOTE.replace(' #sp', ' %%ID%% #sp'));
    expect(app.task('Draft proposal').dueDay).toBe('2027-01-02');
  });
});
