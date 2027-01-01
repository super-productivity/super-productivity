import { describe, expect, it } from 'vitest';
import { changeNote, isIdWritten, Note, NoteSource, parseNote } from './note';
import { withId } from './task-id';
import { getTitle } from './task-text';

const MTIME = Date.UTC(2026, 11, 23, 9, 0, 0);
const OWN_ID = /^sp-[0-9a-z]{8}$/;

const read = (content: string, options: Partial<NoteSource> = {}): Note =>
  parseNote({
    path: 'Projects/Website.md',
    mtime: MTIME,
    marker: 'sp',
    content,
    ...options,
  });

/** The next look at the note, a minute later. */
const readAgain = (previous: Note, content: string, marker = 'sp'): Note =>
  read(content, { previous, marker, mtime: MTIME + 60_000 });

const titles = (note: Note): string[] =>
  note.tasks.map((task) => getTitle(task.line, 'sp'));
const ids = (note: Note): string[] => note.tasks.map((task) => task.id);
/** `child < parent` for each subtask, the title alone for each other task. */
const tree = (note: Note): string[] => {
  const names = new Map(note.tasks.map((task) => [task.id, getTitle(task.line, 'sp')]));
  return note.tasks.map(({ id, parentId }) =>
    parentId ? `${names.get(id)} < ${names.get(parentId)}` : `${names.get(id)}`,
  );
};

describe('parseNote', () => {
  it('finds the marked tasks of a note', () => {
    const note = read(
      [
        '# Website',
        'Some text #sp',
        '- [ ] Draft proposal #sp',
        '- [ ] Not marked',
        '- A list item #sp',
        '* [ ] Star #sp',
        '1. [ ] Number #sp',
        '> - [ ] Quote #sp',
        '- [/] In progress #sp',
      ].join('\n'),
    );
    expect(titles(note)).toEqual([
      'Draft proposal',
      'Star',
      'Number',
      'Quote',
      'In progress',
    ]);
    expect(note.tasks[0].index).toBe(2);
  });

  it('ignores a task without a title', () => {
    expect(titles(read('- [ ] #sp\n- [ ] \n- [ ] #sp 📅 2026-12-30'))).toEqual([]);
  });

  it('takes every task when there is no tag', () => {
    const note = read('- [ ] One\n- [ ] Two %%no-sp%%\n- [ ] Three #sp', { marker: '*' });
    expect(note.tasks.map((task) => getTitle(task.line, '*'))).toEqual(['One', 'Three']);
  });

  it.each([
    ['front matter', ['---', 'x: |', '  - [ ] No #sp', '---']],
    ['front matter after a byte order mark', ['\uFEFF---', '- [ ] No #sp', '---']],
    ['front matter closed by dots', ['---', '- [ ] No #sp', '...']],
    ['code', ['```', '- [ ] No #sp', '```']],
    ['code with a language', ['```md', '- [ ] No #sp', '```']],
    ['code between tildes', ['~~~', '- [ ] No #sp', '```', '- [ ] No #sp', '~~~']],
    ['code with a longer fence', ['````', '```', '- [ ] No #sp', '```', '````']],
    ['code in a quote', ['> ```', '> - [ ] No #sp', '> ```']],
    ['code in a quote that ends', ['> ```', '> - [ ] No #sp']],
    ['code in a list', ['- Item', '  ```', '  - [ ] No #sp', '  ```']],
    ['code right after a list marker', ['- ```', '  - [ ] No #sp', '  ```']],
    ['a comment', ['%%', '- [ ] No #sp', '%%']],
    ['a comment with text around it', ['%% Later', '- [ ] No #sp %%']],
    ['a comment with code', ['%% settings', '```', '- [ ] No #sp', '%%']],
    ['a comment in a list', ['- Item', '  %%', '  - [ ] No #sp', '  %%']],
    ['a comment in a quote that ends', ['> %%', '> - [ ] No #sp']],
    ['an HTML comment', ['<!--', '- [ ] No #sp', '%%', '- [ ] No #sp', '-->']],
    ['indented code', ['Text', '', '    - [ ] No #sp', '', '\t- [ ] No #sp', '']],
    ['indented code below a heading', ['# Head', '\t- [ ] No #sp', '\t\t- [ ] No #sp']],
    ['indented code at the start', ['\t- [ ] No #sp']],
    ['indented code in a quote', ['> Text', '>', '>     - [ ] No #sp']],
    ['text that goes on', ['Text', '\t- [ ] No #sp', '\t- [ ] No #sp']],
  ])('ignores tasks in %s', (_name, lines) => {
    expect(titles(read([...lines, '- [ ] Yes #sp'].join('\n')))).toEqual(['Yes']);
  });

  it.each([
    ['a line across the page', ['---']],
    ['code within one line', ['```code```']],
    ['two code blocks', ['```', 'a', '```', '```', 'b', '```']],
    ['code with a comment', ['```mermaid', '%% Later', '```']],
    ['comments within one line', ['%% Later %%', '<!-- Later -->']],
    ['a comment that starts inside a line', ['Text %% later', 'Text <!-- later']],
    ['text, up to 3 spaces to the right', ['Text', '   - Item', '']],
  ])('finds tasks after %s', (_name, lines) => {
    expect(titles(read([...lines, '- [ ] Yes #sp'].join('\n')))).toEqual(['Yes']);
  });

  it('finds tasks above a line across the page', () => {
    expect(titles(read('- [ ] Yes #sp\n\n---\n\nText\n'))).toEqual(['Yes']);
  });
});

describe('IDs', () => {
  it('keeps the ID that a line has', () => {
    const note = read(
      [
        '- [ ] Open %%sp-abcd1234%% #sp',
        '- [x] Done %%sp-abcd1235%% #sp',
        '- [ ] With a block ID of the user %%sp-abcd1236%% #sp ^quote-1',
      ].join('\n'),
    );
    expect(ids(note)).toEqual(['sp-abcd1234', 'sp-abcd1235', 'sp-abcd1236']);
    expect(note.tasks.every(isIdWritten)).toBe(true);
  });

  it.each([
    ['', '- [ ] Draft #sp'],
    [', whatever block ID the user gave it', '- [ ] Draft #sp ^quote-1'],
  ])('plans an ID for an open line without one%s', (_name, line) => {
    const [task] = read(line).tasks;
    expect(task.id).toMatch(OWN_ID);
    expect(isIdWritten(task)).toBe(false);
  });

  it('ignores a closed line without an ID: it was done before the plugin came', () => {
    const lines = '- [x] Old #sp\n- [-] Dropped #sp\n- [x] Quoted #sp ^quote-1';
    expect(titles(read(lines))).toEqual([]);
  });

  it('plans the same ID for the same note on two computers', () => {
    expect(ids(read('- [ ] Draft #sp'))).toEqual(ids(read('- [ ] Draft #sp')));
  });

  it('plans another ID for the same text in another note or at a later time', () => {
    const planned = [
      ...ids(read('- [ ] Buy milk #sp')),
      ...ids(read('- [ ] Buy milk #sp', { path: 'Shopping.md' })),
      ...ids(read('- [ ] Buy milk #sp', { mtime: MTIME + 1000 })),
    ];
    expect(new Set(planned).size).toBe(3);
  });

  it('keeps the ID of a line with a new title', () => {
    const before = read('- [ ] Draft %%sp-abcd1234%% #sp');
    const after = readAgain(before, '- [ ] Final %%sp-abcd1234%% #sp');
    expect(ids(after)).toEqual(['sp-abcd1234']);
  });

  it('plans different IDs for the same text twice in a note', () => {
    const [first, second] = ids(read('- [ ] Call back #sp\n- [ ] Call back #sp'));
    expect(first).not.toBe(second);
  });

  it('keeps a planned ID while other lines change', () => {
    const before = read('- [ ] Draft #sp');
    const after = readAgain(before, 'New first line\n\n- [ ] Draft #sp');
    expect(ids(after)).toEqual(ids(before));
  });

  it('never plans the ID of a line for its twin', () => {
    const before = read('- [ ] Call back #sp\n- [ ] Call back #sp');
    const [first, second] = ids(before);
    const after = readAgain(
      before,
      `- [ ] Call back %%${first}%% #sp\n- [ ] Call back #sp`,
    );
    expect(ids(after)).toEqual([first, second]);
  });
});

describe('a copied line with its ID', () => {
  it.each(['[ ]', '[x]'])('is another task below the original (%s)', (box) => {
    const line = `- ${box} Report %%sp-abcd1234%% #sp`;
    const note = read(`${line}\n${line}`);
    expect(note.tasks[0].id).toBe('sp-abcd1234');
    expect(note.tasks[1].id).toMatch(OWN_ID);
    expect(note.tasks[1].id).not.toBe('sp-abcd1234');
    expect(isIdWritten(note.tasks[1])).toBe(false);
  });

  it('is a new task when it is open and the original is done, wherever it stands', () => {
    const note = read(
      '- [ ] Report %%sp-abcd1234%% #sp\n- [x] Report %%sp-abcd1234%% #sp',
    );
    expect(note.tasks[0].id).not.toBe('sp-abcd1234');
    expect(note.tasks[1].id).toBe('sp-abcd1234');
  });
});

// Obsidian saves its own version of an open note, or takes the end of a line along to the
// next one with the Enter key.
describe('a line that has lost its ID', () => {
  it.each([
    ['as it was', '- [ ] Report #sp'],
    ['with a date', '- [ ] Report #sp 📅 2026-12-30'],
    ['ticked', '- [x] Report #sp'],
  ])('gets it back (%s)', (_name, line) => {
    const before = read('- [ ] Report %%sp-abcd1234%% #sp');
    const [task] = readAgain(before, line).tasks;
    expect(task.id).toBe('sp-abcd1234');
    expect(isIdWritten(task)).toBe(false);
  });

  it('gets the one that its twin does not have', () => {
    const before = read('- [ ] Call %%sp-abcd1234%% #sp\n- [ ] Call %%sp-abcd1235%% #sp');
    const next = (content: string): string[] => ids(readAgain(before, content));
    expect(next('- [ ] Call #sp\n- [ ] Call #sp')).toEqual([
      'sp-abcd1234',
      'sp-abcd1235',
    ]);
    expect(next('- [ ] Call #sp\n- [ ] Call %%sp-abcd1234%% #sp')).toEqual([
      'sp-abcd1235',
      'sp-abcd1234',
    ]);
  });

  it.each(['[ ]', '[x]'])('gets it back from the next line (%s)', (box) => {
    const before = read('- [ ] Report %%sp-abcd1234%%', { marker: '*' });
    const after = readAgain(before, `- [ ] Report\n- ${box} Call %%sp-abcd1234%%`, '*');
    expect(after.tasks[0].id).toBe('sp-abcd1234');
    expect(after.tasks[1].id).toMatch(OWN_ID);
    expect(after.tasks[1].id).not.toBe('sp-abcd1234');
  });

  it('is not mistaken for one that was done before the plugin came', () => {
    const before = read('- [x] Report #sp\n- [ ] Report %%sp-abcd1234%% #sp');
    expect(readAgain(before, '- [x] Report #sp').tasks).toEqual([]);
    const [task, ...others] = readAgain(
      before,
      '- [x] Report #sp\n- [ ] Report #sp',
    ).tasks;
    expect(task).toMatchObject({ id: 'sp-abcd1234', index: 1 });
    expect(others).toEqual([]);
  });

  it('is not mistaken for a new one with the same title', () => {
    const before = read('- [x] Report %%sp-abcd1234%% #sp');
    const after = readAgain(before, '- [ ] Report #sp\n- [x] Report %%sp-abcd1234%% #sp');
    expect(after.tasks[0].id).not.toBe('sp-abcd1234');
    expect(after.tasks[1].id).toBe('sp-abcd1234');
  });

  it('is not mistaken for a new one that replaces a done one', () => {
    const before = read('- [x] Report %%sp-abcd1234%% #sp');
    const [task] = readAgain(before, '- [ ] Report #sp').tasks;
    expect(task.id).toMatch(OWN_ID);
    expect(task.id).not.toBe('sp-abcd1234');
  });
});

describe('subtasks', () => {
  it.each([
    ['spaces', '  '],
    ['four spaces', '    '],
    ['tabs', '\t'],
  ])('belong to the task around them (%s)', (_name, indent) => {
    const note = read(
      [
        '- [ ] Trip #sp',
        `${indent}- [ ] Hotel #sp`,
        `${indent}- [ ] Train #sp`,
        '- [ ] Other #sp',
      ].join('\n'),
    );
    expect(tree(note)).toEqual(['Trip', 'Hotel < Trip', 'Train < Trip', 'Other']);
  });

  it.each([
    ['-', ' '],
    ['1.', '  '],
    ['-  ', '   '],
  ])('start where the text of the task above starts (%s)', (mark, tooLittle) => {
    const next = (indent: string): string[] =>
      tree(read(`${mark} [ ] A #sp\n${indent}${mark} [ ] B #sp`));
    expect(next(tooLittle)).toEqual(['A', 'B']);
    expect(next(`${tooLittle} `)).toEqual(['A', 'B < A']);
  });

  it('belong to the outermost task, as the app has one level only', () => {
    const note = read('- [ ] A #sp\n  - [ ] B #sp\n    - [ ] C #sp\n  - [ ] D #sp');
    expect(tree(note)).toEqual(['A', 'B < A', 'C < A', 'D < A']);
  });

  it('skip list items and tasks that are not marked', () => {
    const note = read('- Topic\n  - [ ] A #sp\n    - Note\n      - [ ] B #sp');
    expect(tree(note)).toEqual(['A', 'B < A']);
    expect(tree(read('- [ ] Not marked\n  - [ ] A #sp'))).toEqual(['A']);
  });

  it('skip a task that was done before the plugin came', () => {
    expect(tree(read('- [x] A #sp\n  - [ ] B #sp'))).toEqual(['B']);
    expect(tree(read('- [x] A %%sp-abcd1234%% #sp\n  - [ ] B #sp'))).toEqual([
      'A',
      'B < A',
    ]);
  });

  it('are found below blank lines and text of the task', () => {
    const note = read('- [ ] A #sp\n\n  Some details\n\n  - [ ] B #sp');
    expect(tree(note)).toEqual(['A', 'B < A']);
  });

  it('are found below text that was not indented', () => {
    expect(tree(read('- [ ] A #sp\nDetails\n\t- [ ] B #sp'))).toEqual(['A', 'B < A']);
  });

  it.each([
    ['two tabs', '\t\t'],
    ['six spaces', '      '],
  ])('are not found too far to the right (%s)', (_name, indent) => {
    expect(tree(read(`- [ ] A #sp\n${indent}- [ ] B #sp`))).toEqual(['A']);
    expect(tree(read(`- [ ] A #sp\n\n${indent}- [ ] B #sp`))).toEqual(['A']);
  });

  it('are found in a quote', () => {
    const note = read('> - [ ] A #sp\n>   - [ ] B #sp\n> - [ ] C #sp');
    expect(tree(note)).toEqual(['A', 'B < A', 'C']);
  });

  it.each([
    ['a heading', '## Next'],
    ['text', 'Next topic'],
    ['a quote', '> Quote'],
  ])('end at %s', (_name, line) => {
    expect(tree(read(`- [ ] A #sp\n\n${line}\n\n  - [ ] B #sp`))).toEqual(['A', 'B']);
  });

  it('end at a heading without a blank line as well', () => {
    expect(tree(read('- [ ] A #sp\n## Next\n  - [ ] B #sp'))).toEqual(['A', 'B']);
  });
});

describe('changeNote', () => {
  const CONTENT =
    '\uFEFF# Plan\r\n- [ ] One #sp\r\n\tText  \r\n- [ ] Two #sp  \r\n- [ ] Three';

  it('changes the lines of tasks and nothing else', () => {
    const note = read(CONTENT);
    const [one, two] = ids(note);
    expect(changeNote(CONTENT, note, (task) => withId(task.line, task.id))).toBe(
      `\uFEFF# Plan\r\n- [ ] One %%${one}%% #sp\r\n\tText  \r\n- [ ] Two %%${two}%% #sp  \r\n- [ ] Three`,
    );
  });

  it('gives back the same note when no line changes', () => {
    expect(changeNote(CONTENT, read(CONTENT), (task) => task.line)).toBe(CONTENT);
  });

  it('replaces the ID of a copied line', () => {
    const content = '- [ ] A %%sp-abcd1234%% #sp\n- [ ] A %%sp-abcd1234%% #sp';
    const note = read(content);
    expect(changeNote(content, note, (task) => withId(task.line, task.id))).toBe(
      `- [ ] A %%sp-abcd1234%% #sp\n- [ ] A %%${note.tasks[1].id}%% #sp`,
    );
  });
});
