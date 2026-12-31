import { describe, expect, it } from 'vitest';
import { isSeen, toIssue } from './issue';
import { parseTaskLine, TaskLine } from './task-line';
import { VaultTask } from './vault';

const toLine = (text: string): TaskLine => {
  const line = parseTaskLine(text);
  if (!line) throw new Error(`No task: ${text}`);
  return line;
};

const NOON = Date.UTC(2026, 11, 23, 12);
const task = (text: string, more: Partial<VaultTask> = {}): VaultTask => ({
  id: 'sp-abcd1234',
  index: 0,
  line: toLine(text),
  parentId: null,
  path: 'Work/Website plan.md',
  mtime: NOON,
  ...more,
});
const issue = (text: string, more?: Partial<VaultTask>, lastSeen?: number) =>
  toIssue(task(text, more), { marker: 'sp', vaultName: 'My notes', lastSeen });

describe('toIssue', () => {
  it('has all that the app takes from a line', () => {
    const text =
      '- [ ] Draft **proposal** %%sp-abcd1234%% #sp #work ⏳ 2026-12-28 📅 2026-12-30';
    const { lastUpdated, ...rest } = issue(text, { parentId: 'sp-parent00' });
    expect(rest).toEqual({
      id: 'sp-abcd1234',
      title: 'Draft **proposal**',
      url: 'obsidian://open?vault=My%20notes&file=Work%2FWebsite%20plan',
      note: 'Website plan',
      parentId: 'sp-parent00',
      completed: false,
      scheduled: '2026-12-28',
      due: '2026-12-30',
      labels: ['work'],
    });
    expect(lastUpdated).toBeGreaterThan(0);
  });

  it('has no values for dates that are not there', () => {
    const { completed, scheduled, due, parentId } = issue(
      '- [x] Done %%sp-abcd1234%% #sp',
    );
    expect({ completed, scheduled, due, parentId }).toEqual({ completed: true });
  });

  it('links to the line if it has a block ID', () => {
    expect(issue('- [ ] Draft %%sp-abcd1234%% #sp ^quote-1').url).toBe(
      'obsidian://open?vault=My%20notes&file=Work%2FWebsite%20plan%23%5Equote-1',
    );
  });

  it('links to the note if the line has no block ID', () => {
    expect(issue('- [ ] New #sp', { path: 'Büro & Co.md' }).url).toBe(
      'obsidian://open?vault=My%20notes&file=B%C3%BCro%20%26%20Co',
    );
  });
});

describe('lastUpdated', () => {
  const line = '- [ ] Report %%sp-abcd1234%% #sp #work ⏳ 2026-12-28 📅 2026-12-30';
  const lastSeen = issue(line).lastUpdated;

  it.each([
    ['ticked', '- [x] Report %%sp-abcd1234%% #sp #work ⏳ 2026-12-28 📅 2026-12-30'],
    ['title', '- [ ] Report 2 %%sp-abcd1234%% #sp #work ⏳ 2026-12-28 📅 2026-12-30'],
    ['tag', '- [ ] Report %%sp-abcd1234%% #sp #home ⏳ 2026-12-28 📅 2026-12-30'],
    ['planned day', '- [ ] Report %%sp-abcd1234%% #sp #work ⏳ 2026-12-29 📅 2026-12-30'],
    ['deadline', '- [ ] Report %%sp-abcd1234%% #sp #work ⏳ 2026-12-28'],
  ])('rises with a change of what the app takes: %s', (_name, changed) => {
    const later = issue(changed, { mtime: NOON + 1000 }, lastSeen);
    expect(later.lastUpdated).toBeGreaterThan(lastSeen);
    expect(isSeen(toLine(changed), 'sp', lastSeen)).toBe(false);
  });

  it.each([
    ['nothing', line],
    ['time spent', `${line.slice(0, 12)} [spent:: 1h]${line.slice(12)}`],
    ['priority', line.replace(' ⏳', ' ⏫ ⏳')],
    ['no ID yet', line.replace(' %%sp-abcd1234%%', '')],
    ['place', `    > ${line}`],
  ])('stays the same with any other change of the note: %s', (_name, changed) => {
    expect(issue(changed, { mtime: NOON + 60_000 }, lastSeen).lastUpdated).toBe(lastSeen);
  });

  it('is lower in an older copy of the vault', () => {
    const older = issue(
      '- [ ] Rep %%sp-abcd1234%% #sp',
      { mtime: NOON - 1000 },
      lastSeen,
    );
    expect(older.lastUpdated).toBeLessThan(lastSeen);
  });

  it('is a number that the app can save, for long', () => {
    const { lastUpdated } = issue(line, { mtime: Date.UTC(2200, 0, 1) });
    expect(Number.isSafeInteger(lastUpdated)).toBe(true);
  });
});
