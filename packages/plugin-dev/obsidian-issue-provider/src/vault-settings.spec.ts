import { describe, expect, it } from 'vitest';
import { toVaultSettings, VaultFiles } from './vault-settings';

const settings = (files: Partial<VaultFiles> = {}): ReturnType<typeof toVaultSettings> =>
  toVaultSettings('Notes', files);

describe('skipped notes', () => {
  it('are none by default', () => {
    expect(settings().isSkipped('Templates/Daily.md')).toBe(false);
  });

  it('are the excluded files of Obsidian: the start of a path, or a pattern', () => {
    const { isSkipped } = settings({
      app: { userIgnoreFilters: ['Archive/', '/\\.excalidraw\\.md$/'] },
    });
    expect(isSkipped('Archive/2025/Old.md')).toBe(true);
    expect(isSkipped('Work/Archive/Old.md')).toBe(false);
    expect(isSkipped('Drawings/Plan.excalidraw.md')).toBe(true);
    expect(isSkipped('Drawings/Plan.md')).toBe(false);
  });

  it('survive a broken pattern', () => {
    const { isSkipped } = settings({ app: { userIgnoreFilters: ['/(/', 'Archive/'] } });
    expect(isSkipped('Archive/Old.md')).toBe(true);
    expect(isSkipped('Work.md')).toBe(false);
  });

  it('are the templates of Obsidian, of the daily note and of Templater', () => {
    const { isSkipped } = settings({
      templates: { folder: 'Templates' },
      dailyNotes: { template: 'Meta/Daily' },
      templater: { templates_folder: 'Scripts/Templater/' },
    });
    expect(isSkipped('Templates/Meeting.md')).toBe(true);
    expect(isSkipped('Templates 2026.md')).toBe(false);
    expect(isSkipped('Meta/Daily.md')).toBe(true);
    expect(isSkipped('Meta/Daily plan.md')).toBe(false);
    expect(isSkipped('Scripts/Templater/Week.md')).toBe(true);
  });

  it.each([
    'Work.sync-conflict-20261223-143000-ABCDEFG.md',
    'Work (conflicted copy 2026-12-23 143000).md',
    'Work (Conflicted copy MyPhone 202612231430).md',
  ])('are the copies that a sync tool makes of a conflict: %s', (path) => {
    expect(settings().isSkipped(path)).toBe(true);
    expect(settings().isSkipped('Conflicts.md')).toBe(false);
  });

  it.each(['', '/', undefined, 7])('are not all notes when a folder is %j', (folder) => {
    const { isSkipped } = settings({
      app: { userIgnoreFilters: [folder] },
      templates: { folder },
      dailyNotes: { template: folder },
      templater: { templates_folder: folder },
    });
    expect(isSkipped('Work.md')).toBe(false);
  });
});

describe('dates', () => {
  const plugins = ['dataview', 'obsidian-tasks-plugin'];

  it('are written as emoji, and no done date without Obsidian Tasks', () => {
    expect(settings()).toMatchObject({ dateFormat: 'emoji', hasDoneDate: false });
    expect(
      settings({ plugins: ['dataview'], tasks: { setDoneDate: true } }),
    ).toMatchObject({ dateFormat: 'emoji', hasDoneDate: false });
  });

  it('follow the default settings of Obsidian Tasks', () => {
    expect(settings({ plugins })).toMatchObject({
      dateFormat: 'emoji',
      hasDoneDate: true,
    });
  });

  it('follow the changed settings of Obsidian Tasks', () => {
    expect(
      settings({ plugins, tasks: { taskFormat: 'dataview', setDoneDate: false } }),
    ).toMatchObject({ dateFormat: 'dataview', hasDoneDate: false });
  });
});
