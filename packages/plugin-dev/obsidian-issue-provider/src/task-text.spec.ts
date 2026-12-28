import { describe, expect, it } from 'vitest';
import { formatTaskLine, parseTaskLine, TaskLine } from './task-line';
import { getTags, getTitle, isMarked, toMarker, withoutMarker } from './task-text';

const parse = (text: string): TaskLine => {
  const line = parseTaskLine(text);
  if (!line) {
    throw new Error(`Not a task line: ${text}`);
  }
  return line;
};

describe('marker', () => {
  it.each([
    [undefined, 'sp'],
    ['', 'sp'],
    ['  ', 'sp'],
    ['#', 'sp'],
    ['#sp', 'sp'],
    ['Work', 'work'],
    [' #Work/Now ', 'work/now'],
    ['*', '*'],
    [' * ', '*'],
  ])('reads the setting %j', (setting, marker) => {
    expect(toMarker(setting)).toBe(marker);
  });

  it.each([
    ['- [ ] Draft #sp', true],
    ['- [ ] #SP Draft', true],
    ['- [ ] Draft #sp 📅 2026-12-30 ^abc', true],
    ['- [ ] Draft #sp, then send it', true],
    ['- [ ] Draft', false],
    ['- [ ] Draft #spring', false],
    ['- [ ] Draft #sp/later', false],
    ['- [ ] Draft #sp-later', false],
    ['- [ ] Draft x#sp', false],
    ['- [ ] Draft https://example.com/#sp', false],
  ])('tag: %j', (text, expected) => {
    expect(isMarked(parse(text), 'sp')).toBe(expected);
  });

  it.each([
    ['- [ ] Draft', true],
    ['- [ ] Draft #sp', true],
    ['- [ ] Draft %%no-sp%%', false],
    ['- [ ] Draft %% no-sp %% ^abc', false],
  ])('every task: %j', (text, expected) => {
    expect(isMarked(parse(text), '*')).toBe(expected);
  });

  it.each([
    // sync.md
    '- [ ] <!--Vh3kfPq0a_1xYzAbCdEfG--> Draft #sp',
    '- [ ] <!-- rpt_1_2026-12-23 --> Draft #sp',
    // FlowTask, sp-obsidian
    '- [ ] Draft #sp %%sp-id:Vh3kfPq0a%%',
  ])('leaves lines of other plugins alone: %j', (text) => {
    expect(isMarked(parse(text), 'sp')).toBe(false);
    expect(isMarked(parse(text), '*')).toBe(false);
  });

  it.each([
    ['- [ ] Draft #sp 📅 2026-12-30 ^abc', '- [ ] Draft 📅 2026-12-30 ^abc'],
    ['- [ ] #SP Draft', '- [ ] Draft'],
    ['- [ ] Draft #spring #sp', '- [ ] Draft #spring'],
    ['- [ ] Draft #sp #sp', '- [ ] Draft'],
    ['- [ ] Draft', '- [ ] Draft'],
  ])('takes the tag off %j', (before, after) => {
    expect(formatTaskLine(withoutMarker(parse(before), 'sp'))).toBe(after);
  });

  it.each([
    ['- [ ] Draft', '- [ ] Draft %%no-sp%%'],
    [
      '- [ ] Draft #work 📅 2026-12-30 ^abc',
      '- [ ] Draft %%no-sp%% #work 📅 2026-12-30 ^abc',
    ],
  ])('excludes %j when every task is taken', (before, after) => {
    const line = withoutMarker(parse(before), '*');
    expect(formatTaskLine(line)).toBe(after);
    expect(isMarked(line, '*')).toBe(false);
  });
});

describe('getTitle', () => {
  it.each([
    ['- [ ] Draft proposal #sp 📅 2026-12-30', 'Draft proposal'],
    ['- [ ] #sp Draft proposal', 'Draft proposal'],
    ['- [ ] Draft #sp proposal', 'Draft proposal'],
    ['- [ ] Draft #big proposal #sp #work', 'Draft big proposal'],
    ['- [ ] #errand Buy milk #sp', 'Buy milk'],
    ['- [ ] Fix #123 and C# code #sp', 'Fix #123 and C# code'],
    ['- [ ] Call [[Dana Smith]] #sp', 'Call Dana Smith'],
    ['- [ ] Call [[people/dana|Dana]] #sp', 'Call Dana'],
    ['- [ ] Read [[Projects/Alpha#Next steps]] #sp', 'Read Alpha'],
    ['- [ ] See [[#Next steps]] #sp', 'See Next steps'],
    [
      '- [ ] Pay [bill](https://example.com/#sp) #sp',
      'Pay [bill](https://example.com/#sp)',
    ],
    ['- [ ] Draft %%ask Dana%% proposal <!-- later --> #sp', 'Draft proposal'],
    ['- [ ] Water plants 🔁 every 2 weeks #sp ⏳ 2026-12-30', 'Water plants'],
    ['- [ ] Pack ⏫ 🛫 2026-12-01 ➕ 2026-11-30 🏁 delete 🆔 a1 ⛔ b2,c3 #sp', 'Pack'],
    ['- [ ] Draft [due:: 2026-12-30] (scheduled:: 2026-12-29) #sp', 'Draft'],
    ['- [ ] Draft [spent:: 1h 30m] [effort:: 3] #sp', 'Draft [effort:: 3]'],
    ['- [ ] Draft (spent:: 1 hour, 30 minutes) #sp', 'Draft'],
    ['- [ ] Send 📎 file #sp', 'Send 📎 file'],
    ['- [ ] #sp #groceries', 'groceries'],
    ['- [ ] #sp', ''],
    ['- [ ] ', ''],
  ])('of %j', (text, title) => {
    expect(getTitle(parse(text), 'sp')).toBe(title);
  });

  it('keeps a tag named like the default when every task is taken', () => {
    expect(getTitle(parse('- [ ] Draft the #sp page'), '*')).toBe('Draft the sp page');
  });
});

describe('getTags', () => {
  it.each([
    ['- [ ] Draft #sp', []],
    ['- [ ] #home Draft #big plan #SP #work/urgent', ['home', 'big', 'work/urgent']],
    ['- [ ] Fix #123 #sp #a1', ['a1']],
    ['- [ ] Draft #work %%#hidden #hidden2%% #work #sp', ['work']],
    ['- [ ] Draft%%ask Dana%%#work #sp', ['work']],
  ])('of %j', (text, tags) => {
    expect(getTags(parse(text), 'sp')).toEqual(tags);
  });
});
