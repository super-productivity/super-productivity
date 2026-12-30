import { describe, expect, it } from 'vitest';
import { getListItems } from './list-items';

/** The lines of the tasks, for a subtask with the outermost item around it: `2<0`. */
const read = (note: string): string => {
  const lines = note.split('\n');
  return getListItems(lines)
    .filter(({ index }) => lines[index].includes('[ ]'))
    .map(({ index, around }) => [index, ...around.slice(0, 1)].join('<'))
    .join(' ');
};

// The expected values are what the index of the real Obsidian 1.16.2 has for these notes.
describe('getListItems', () => {
  it.each([
    ['0 4<0', 'a quote below blank lines', '- [ ] A\n\n\t> Quote\n\n\t- [ ] B'],
    ['0 2<0', 'a quote', '- [ ] A\n\t> Quote\n\t- [ ] B'],
    ['0 4<0', 'code', '- [ ] A\n\t```\n\t- [ ] No\n\t```\n\t- [ ] B'],
    ['0 4<0', 'a comment', '- [ ] A\n\t%%\n\t- [ ] No\n\t%%\n\t- [ ] B'],
    ['0 5', 'a comment with a blank line', '- [ ] A\n\t%%\n\n\t- [ ] No\n\t%%\n- [ ] B'],
    ['0 3<0', 'a heading and text', '- [ ] A\n  ## Head\nText\n  - [ ] B'],
  ])('reads %s: a task goes on below %s', (expected, _name, note) => {
    expect(read(note)).toBe(expected);
  });

  it.each([
    ['0 2', 'a heading', '- [ ] A\n## Next\n  - [ ] B'],
    ['0 2', 'a line across the page', '- [ ] A\n***\n  - [ ] B'],
    ['0 2', 'a line across the page in dashes', '- [ ] A\n---\n  - [ ] B'],
    ['0 4', 'text in a quote', '> - [ ] A\n>\n> Text\n>\n>   - [ ] B'],
    ['0 3', 'text in a quote, right above', '> - [ ] A\n>\n> Text\n>   - [ ] B'],
    ['0 2', 'the end of a quote', '> - [ ] A\n\n>   - [ ] B'],
  ])('reads %s: a task ends at %s', (expected, _name, note) => {
    expect(read(note)).toBe(expected);
  });

  it.each([
    ['0 2', 'code in a task', '- [ ] A\n  ```\n- [ ] B'],
    ['0 3', 'a comment in a task', '- [ ] A\n\t%%\n\t- [ ] No\n- [ ] B'],
    ['0 3', 'an HTML comment in a task', '- [ ] A\n\t<!--\n\t- [ ] No\n- [ ] B'],
    ['1', 'code in a quote', '> ```\n- [ ] B'],
    ['2', 'a comment in a quote', '> %%\n> - [ ] No\n- [ ] B'],
    ['3', 'a comment in a quote, blank line', '> %%\n> - [ ] No\n\n- [ ] B'],
  ])('reads %s: without an end, %s ends with it', (expected, _name, note) => {
    expect(read(note)).toBe(expected);
  });

  it.each([
    ['3', 'a fence', 'Text\n\n\t```\n- [ ] B'],
    ['2', 'a fence right below text', 'Text\n\t```\n- [ ] B'],
    ['3', 'a comment', 'Text\n\n\t%%\n- [ ] B'],
    ['3', 'an HTML comment', 'Text\n\n\t<!--\n- [ ] B'],
  ])('reads %s: indented as code, %s hides nothing', (expected, _name, note) => {
    expect(read(note)).toBe(expected);
  });
});
