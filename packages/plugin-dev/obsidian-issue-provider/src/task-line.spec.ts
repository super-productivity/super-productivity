import { describe, expect, it } from 'vitest';
import { formatTaskLine, isClosed, parseTaskLine, TaskLine } from './task-line';

const parse = (text: string): TaskLine => {
  const line = parseTaskLine(text);
  if (!line) {
    throw new Error(`Not a task line: ${text}`);
  }
  return line;
};

describe('parseTaskLine', () => {
  it.each([
    '- [ ] Draft proposal',
    '* [x] Draft proposal',
    '+ [/] Draft proposal  ',
    '1. [ ] Draft proposal',
    '12) [-] Draft proposal',
    '\t- [ ] Draft proposal ^abc123',
    '> - [ ] Draft proposal',
    '> > 1. [X]   Draft proposal ^sp-0a1b2c3d ',
    '- [🔥] Draft proposal',
    '- [ ]',
    '- [ ] ',
    '- [ ] ^abc123',
  ])('keeps every character of %j', (text) => {
    expect(formatTaskLine(parse(text))).toBe(text);
  });

  it.each([
    'Draft proposal',
    '- Draft proposal',
    '- [] Draft proposal',
    '- [ab] Draft proposal',
    '-[ ] Draft proposal',
    '[ ] Draft proposal',
    '- [a](https://example.com)',
    '# - [ ] Draft proposal',
  ])('is no task line: %j', (text) => {
    expect(parseTaskLine(text)).toBeNull();
  });

  it.each([
    ['- [ ] Draft ^abc-123', 'abc-123'],
    ['- [ ] Draft ^sp-0a1b2c3d  ', 'sp-0a1b2c3d'],
    ['- [ ] ^abc', 'abc'],
    ['- [ ] Draft^abc', null],
    ['- [ ] Draft ^abc more', null],
    ['- [ ] Draft ^a_b', null],
    ['- [ ] Draft', null],
  ])('reads the block ID of %j', (text, blockId) => {
    expect(parse(text).blockId).toBe(blockId);
  });

  it.each([
    ['- [ ] a', false],
    ['- [/] a', false],
    ['- [>] a', false],
    ['- [x] a', true],
    ['- [X] a', true],
    ['- [-] a', true],
  ])('knows whether %j is closed', (text, expected) => {
    expect(isClosed(parse(text))).toBe(expected);
  });
});
