import { describe, expect, it } from 'vitest';
import { createId, getId, withId } from './task-id';
import { formatTaskLine, parseTaskLine, TaskLine } from './task-line';

const ID = 'sp-4k2m9x7q';

const parse = (text: string): TaskLine => {
  const line = parseTaskLine(text);
  if (!line) {
    throw new Error(`Not a task line: ${text}`);
  }
  return line;
};
const change = (text: string, id: string | null): string =>
  formatTaskLine(withId(parse(text), id));

describe('createId', () => {
  it('makes the same short ID from the same text only', () => {
    expect(createId('a')).toMatch(/^sp-[0-9a-z]{8}$/);
    expect(createId('a')).toBe(createId('a'));
    expect(createId('a')).not.toBe(createId('b'));
  });
});

describe('getId', () => {
  it.each([
    ['in front of the tag', '- [ ] Draft %%sp-4k2m9x7q%% #sp'],
    ['at the end', '- [ ] #sp Draft %%sp-4k2m9x7q%%'],
    ['without spaces around it', '- [ ] Draft%%sp-4k2m9x7q%%#sp'],
    ['beside a block ID', '- [ ] Draft %%sp-4k2m9x7q%% #sp ^quote-1'],
    ['of the first of two joined lines', '- [ ] A %%sp-4k2m9x7q%% B %%sp-00000000%%'],
  ])('finds the ID %s', (_name, text) => {
    expect(getId(parse(text))).toBe(ID);
  });

  it.each([
    ['no ID', '- [ ] Draft #sp'],
    ['a block ID', '- [ ] Draft #sp ^sp-4k2m9x7q'],
    ['a longer one', '- [ ] Draft %%sp-4k2m9x7q2%% #sp'],
    ['another comment', '- [ ] Draft %%sp-4k2m9x7q later%% #sp'],
  ])('is null for %s', (_name, text) => {
    expect(getId(parse(text))).toBeNull();
  });
});

describe('withId', () => {
  // Whatever stands at the end of a line goes along to the next one with the Enter key.
  it.each([
    ['- [ ] Draft #sp', '- [ ] Draft %%sp-4k2m9x7q%% #sp'],
    [
      '- [ ] Draft #big plan #sp 📅 2026-12-30 ^quote-1',
      '- [ ] Draft #big plan %%sp-4k2m9x7q%% #sp 📅 2026-12-30 ^quote-1',
    ],
    ['- [ ] #sp ^quote-1', '- [ ] %%sp-4k2m9x7q%% #sp ^quote-1'],
    ['- [ ] Draft #sp  \r', '- [ ] Draft %%sp-4k2m9x7q%% #sp  \r'],
  ])('writes the ID in front of the tags and dates at the end: %j', (before, after) => {
    expect(change(before, ID)).toBe(after);
  });

  it.each([
    ['- [ ] Draft', '- [ ] Draft %%sp-4k2m9x7q%%'],
    ['- [ ] #sp Draft ^quote-1', '- [ ] #sp Draft %%sp-4k2m9x7q%% ^quote-1'],
  ])('writes the ID behind the text if there are none: %j', (before, after) => {
    expect(change(before, ID)).toBe(after);
  });

  it.each([
    ['- [ ] Draft %%sp-00000000%% #sp', '- [ ] Draft %%sp-4k2m9x7q%% #sp'],
    ['- [ ] A %%sp-00000000%% B %%sp-4k2m9x7q%% #sp', '- [ ] A B %%sp-4k2m9x7q%% #sp'],
  ])('replaces the ID of another line: %j', (before, after) => {
    expect(change(before, ID)).toBe(after);
  });

  it.each([
    '- [ ] Draft %%sp-4k2m9x7q%% #sp',
    '- [ ] Draft #sp %%sp-4k2m9x7q%%',
    '- [ ] Draft %%sp-4k2m9x7q%% now #sp',
  ])('changes nothing if the line has the ID: %j', (text) => {
    expect(change(text, ID)).toBe(text);
  });

  it.each([
    ['- [ ] Draft %%sp-4k2m9x7q%% #sp ^quote-1', '- [ ] Draft #sp ^quote-1'],
    ['- [ ] %%sp-4k2m9x7q%% #sp', '- [ ] #sp'],
    ['- [ ] A %%sp-4k2m9x7q%% B %%sp-00000000%%', '- [ ] A B'],
    ['- [ ] A%%sp-4k2m9x7q%% #sp', '- [ ] A #sp'],
    ['- [ ] A %%sp-4k2m9x7q%%now #sp', '- [ ] A now #sp'],
    ['- [ ] Draft #sp ^quote-1', '- [ ] Draft #sp ^quote-1'],
    ['- [ ] Draft #sp  ', '- [ ] Draft #sp  '],
  ])('takes the ID off %j', (before, after) => {
    expect(change(before, null)).toBe(after);
  });
});
