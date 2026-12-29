import { describe, expect, it } from 'vitest';
import { DayField, getDay, isRepeating, withSpent, withStatus } from './task-fields';
import { formatTaskLine, parseTaskLine, TaskLine } from './task-line';

const parse = (text: string): TaskLine => {
  const line = parseTaskLine(text);
  if (!line) {
    throw new Error(`Not a task line: ${text}`);
  }
  return line;
};

const HOUR = 3_600_000;
const MINUTE = 60_000;

describe('getDay', () => {
  it.each<[string, DayField, string | null]>([
    ['- [ ] Draft 📅 2026-12-30', 'due', '2026-12-30'],
    ['- [ ] Draft 📆 2026-12-30', 'due', '2026-12-30'],
    ['- [ ] Draft 🗓️ 2026-12-30 #sp', 'due', '2026-12-30'],
    ['- [ ] Draft 📅2026-12-30 and send it', 'due', '2026-12-30'],
    ['- [ ] Draft [due:: 2026-12-30]', 'due', '2026-12-30'],
    ['- [ ] Draft (due::2026-12-30)', 'due', '2026-12-30'],
    ['- [ ] Draft ⏳ 2026-12-30', 'scheduled', '2026-12-30'],
    ['- [ ] Draft ⌛ 2026-12-30', 'scheduled', '2026-12-30'],
    ['- [ ] Draft [scheduled:: 2026-12-30]', 'scheduled', '2026-12-30'],
    ['- [ ] Draft 🛫 2026-12-30', 'scheduled', null],
    ['- [ ] Draft 📅 2026-12-30', 'scheduled', null],
    ['- [ ] Draft 📅 2026-13-01', 'due', null],
    ['- [ ] Draft 📅 2026-02-30', 'due', null],
    ['- [ ] Draft 📅 tomorrow', 'due', null],
    ['- [ ] Draft due:: 2026-12-30', 'due', null],
    ['- [ ] Draft 2026-12-30', 'due', null],
  ])('%j: %s', (text, field, day) => {
    expect(getDay(parse(text), field)).toBe(day);
  });
});

describe('isRepeating', () => {
  it.each([
    ['- [ ] Water plants 🔁 every week', true],
    ['- [ ] Water plants 🔁 every week 📅 2026-12-30', true],
    ['- [ ] Water plants [repeat:: every week]', true],
    ['- [ ] Water plants (repeat:: every week)', true],
    ['- [ ] Water plants every week', false],
    ['- [ ] Build the 🔁', false],
  ])('%j', (text, expected) => {
    expect(isRepeating(parse(text))).toBe(expected);
  });
});

describe('withStatus', () => {
  const emoji = { doneDay: '2026-12-23', format: 'emoji' } as const;

  it.each([
    ['- [ ] Draft #sp ^abc', '- [x] Draft #sp ✅ 2026-12-23 ^abc'],
    ['- [/] Draft', '- [x] Draft ✅ 2026-12-23'],
    // the date of an earlier tick is replaced, a broken one as well
    ['- [ ] Draft ✅ 2026-11-01', '- [x] Draft ✅ 2026-12-23'],
    ['- [ ] Draft ✅ 2026-02-30 #sp', '- [x] Draft #sp ✅ 2026-12-23'],
    ['- [ ] Draft ❌ 2026-11-01', '- [x] Draft ✅ 2026-12-23'],
    // closed already: the date in the note is right
    ['- [x] Draft', '- [x] Draft'],
    ['- [X] Draft ✅ 2026-12-01', '- [X] Draft ✅ 2026-12-01'],
    ['- [-] Draft', '- [-] Draft'],
  ])('ticks %j', (before, after) => {
    expect(formatTaskLine(withStatus(parse(before), true, emoji))).toBe(after);
  });

  it('writes the done date in Dataview format', () => {
    const line = withStatus(parse('- [ ] Draft'), true, {
      doneDay: '2026-12-23',
      format: 'dataview',
    });
    expect(formatTaskLine(line)).toBe('- [x] Draft  [completion:: 2026-12-23]');
  });

  it.each(['- [ ] Draft', '- [ ] Draft ✅ 2026-11-01'])(
    'writes no done date if there is none to write: %j',
    (before) => {
      const line = withStatus(parse(before), true, { doneDay: null, format: 'emoji' });
      expect(formatTaskLine(line)).toBe('- [x] Draft');
    },
  );

  it.each([
    ['- [x] Draft #sp ✅ 2026-12-23 ^abc', '- [ ] Draft #sp ^abc'],
    ['- [-] Draft ❌ 2026-12-23', '- [ ] Draft'],
    ['- [x] Draft  [completion:: 2026-12-23]', '- [ ] Draft'],
    ['- [x] ✅ 2026-12-23 Draft', '- [ ] Draft'],
    ['- [x] Draft 📅 2026-12-30 ✅ 2026-12-23 #sp', '- [ ] Draft 📅 2026-12-30 #sp'],
    [
      '- [x] Draft  [completion:: 2026-12-23]  [due:: 2026-12-30]',
      '- [ ] Draft  [due:: 2026-12-30]',
    ],
    ['- [/] Draft', '- [/] Draft'],
    ['- [ ] Draft', '- [ ] Draft'],
  ])('unticks %j', (before, after) => {
    expect(formatTaskLine(withStatus(parse(before), false, emoji))).toBe(after);
  });
});

describe('withSpent', () => {
  it.each([
    // before the tags and dates at the end: Obsidian Tasks reads those from the end
    [
      '- [x] Draft #sp 📅 2026-12-30 ✅ 2026-12-23 ^abc',
      HOUR + 30 * MINUTE,
      '- [x] Draft [spent:: 1h 30m] #sp 📅 2026-12-30 ✅ 2026-12-23 ^abc',
    ],
    [
      '- [x] Draft #big plan 🔁 every week, on Monday ⏫ #sp #a',
      2 * HOUR,
      '- [x] Draft #big plan [spent:: 2h] 🔁 every week, on Monday ⏫ #sp #a',
    ],
    [
      '- [x] Draft  [due:: 2026-12-30]  [completion:: 2026-12-23]',
      45 * MINUTE,
      '- [x] Draft [spent:: 45m]  [due:: 2026-12-30]  [completion:: 2026-12-23]',
    ],
    ['- [x] Draft', 26 * HOUR + 5 * MINUTE + 59_999, '- [x] Draft [spent:: 26h 5m]'],
    ['- [x] #sp Draft', HOUR, '- [x] #sp Draft [spent:: 1h]'],
    // before the ID: someone may be typing at the end of the line
    ['- [x] A %%sp-4k2m9x7q%% #sp', HOUR, '- [x] A [spent:: 1h] %%sp-4k2m9x7q%% #sp'],
    ['- [x] A %%sp-4k2m9x7q%%', HOUR, '- [x] A [spent:: 1h] %%sp-4k2m9x7q%%'],
    ['- [x] A %%b%% and %%c%%', HOUR, '- [x] A %%b%% and [spent:: 1h] %%c%%'],
    // changed in place
    ['- [x] Draft [spent:: 1h 30m] #sp', 2 * HOUR, '- [x] Draft [spent:: 2h] #sp'],
    ['- [x] Draft (spent:: 5m) #sp', 2 * HOUR, '- [x] Draft (spent:: 2h) #sp'],
    ['- [x] Draft [spent:: 1h30m] #sp', 2 * HOUR, '- [x] Draft [spent:: 2h] #sp'],
    ['- [x] Draft [spent:: 1.5h] #sp', 2 * HOUR, '- [x] Draft [spent:: 2h] #sp'],
    ['- [x] Draft [spent:: 1,5 hrs] #sp', 2 * HOUR, '- [x] Draft [spent:: 2h] #sp'],
    ['- [x] Draft [spent:: 90 min] #sp', 2 * HOUR, '- [x] Draft [spent:: 2h] #sp'],
    ['- [x] A [spent:: 1 hour, 30 minutes]', 2 * HOUR, '- [x] A [spent:: 2h]'],
    ['- [x] Draft [spent:: 2h] #sp', 2 * HOUR, '- [x] Draft [spent:: 2h] #sp'],
    // less than a minute
    ['- [x] Draft #sp', 59_999, '- [x] Draft #sp'],
    ['- [x] Draft [spent:: 2h] #sp', 0, '- [x] Draft [spent:: 2h] #sp'],
    // somebody else's field
    ['- [x] Gift [spent:: 45 EUR]', HOUR, '- [x] Gift [spent:: 45 EUR] [spent:: 1h]'],
    ['- [x] Trip [spent:: 3 months]', HOUR, '- [x] Trip [spent:: 3 months] [spent:: 1h]'],
  ])('%j, %d ms', (before, ms, after) => {
    expect(formatTaskLine(withSpent(parse(before), ms))).toBe(after);
  });
});
