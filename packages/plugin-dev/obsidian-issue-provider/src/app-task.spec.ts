import { describe, expect, it } from 'vitest';
import { AppTask, toSyncedLine } from './app-task';
import { formatTaskLine, parseTaskLine } from './task-line';

const MINUTE = 60_000;
/** One minute before midnight, where the test runs. */
const LATE = new Date(2026, 11, 23, 23, 59).getTime();
const TASKS = { dateFormat: 'emoji', hasDoneDate: true } as const;
const NO_TASKS = { dateFormat: 'emoji', hasDoneDate: false } as const;

const open: AppTask = { isDone: false, timeSpent: 0 };
const done: AppTask = { isDone: true, doneOn: LATE, timeSpent: 90 * MINUTE };

const sync = (
  text: string,
  task: AppTask,
  settings: Parameters<typeof toSyncedLine>[2] = TASKS,
): string => {
  const line = parseTaskLine(text);
  return line ? formatTaskLine(toSyncedLine(line, task, settings)) : 'no task';
};

describe('toSyncedLine', () => {
  it('ticks a done task, with the day and the time spent', () => {
    expect(sync('- [ ] Report %%sp-abcd1234%% #sp 📅 2026-12-30', done)).toBe(
      '- [x] Report [spent:: 1h 30m] %%sp-abcd1234%% #sp 📅 2026-12-30 ✅ 2026-12-23',
    );
  });

  it('writes the day only if the vault has done dates', () => {
    expect(sync('- [ ] Report #sp', done, NO_TASKS)).toBe(
      '- [x] Report [spent:: 1h 30m] #sp',
    );
  });

  it('writes the day in the format of the vault', () => {
    const settings = { dateFormat: 'dataview', hasDoneDate: true } as const;
    expect(sync('- [ ] Report #sp', { ...done, timeSpent: 0 }, settings)).toBe(
      '- [x] Report #sp  [completion:: 2026-12-23]',
    );
  });

  it('corrects the time of a done task', () => {
    const text = '- [x] Report [spent:: 1h] #sp ✅ 2026-12-20';
    expect(sync(text, done)).toBe('- [x] Report [spent:: 1h 30m] #sp ✅ 2026-12-20');
    expect(sync(text, { ...done, timeSpent: 60 * MINUTE })).toBe(text);
    expect(sync(text, { ...done, timeSpent: 0 })).toBe(text);
  });

  it('does not write the time of a task in progress', () => {
    const text = '- [ ] Report #sp';
    expect(sync(text, { ...open, timeSpent: 90 * MINUTE })).toBe(text);
  });

  it('unticks a task that was opened again', () => {
    expect(sync('- [x] Report [spent:: 1h] #sp ✅ 2026-12-20', open)).toBe(
      '- [ ] Report [spent:: 1h] #sp',
    );
  });

  it('leaves the line of a task that the user won’t do', () => {
    const text = '- [ ] Report #sp';
    expect(sync(text, { ...done, wontDoOn: LATE })).toBe(text);
    // Reopened and then done after all.
    expect(sync(text, { ...done, timeSpent: 0, wontDoOn: 1 }, NO_TASKS)).toBe(
      '- [x] Report #sp',
    );
  });

  it('leaves the tick of a repeating task to Obsidian Tasks', () => {
    const text = '- [ ] Water plants #sp 🔁 every week 📅 2026-12-30';
    expect(sync(text, done)).toBe(text);
    expect(sync(text.replace('[ ]', '[x]'), open)).toBe(text.replace('[ ]', '[x]'));
    expect(sync(text.replace('[ ]', '[x]'), done)).toBe(
      '- [x] Water plants [spent:: 1h 30m] #sp 🔁 every week 📅 2026-12-30',
    );
  });
});
