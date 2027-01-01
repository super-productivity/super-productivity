const test = require('node:test');
const assert = require('node:assert/strict');

const { MAX_APP_LINES, reasonsForMaintainer } = require('./fix-guard.js');

const APP = 'src/app/features/tasks/util/format-task.ts';
const SPEC = 'src/app/features/tasks/util/format-task.spec.ts';

const file = (filename, lines, status = 'modified') => ({
  filename,
  status,
  additions: lines.filter((l) => l.startsWith('+')).length,
  deletions: lines.filter((l) => l.startsWith('-')).length,
  patch: ['@@ -1,9 +1,9 @@', ...lines].join('\n'),
});

const appChange = file(APP, ['-  return a;', '+  return a ?? b;']);
const newTest = file(SPEC, [
  "+  it('falls back', () => {",
  '+    expect(f()).toBe(1);',
  '+  });',
]);
const reasonsWith = (...files) => reasonsForMaintainer([appChange, newTest, ...files]);

const assertHeld = (reasons, pattern) => {
  assert.equal(reasons.length, 1, reasons.join('\n'));
  assert.match(reasons[0], pattern);
};

test('a small change in app code with a new test may merge', () => {
  assert.deepEqual(reasonsWith(), []);
  assert.deepEqual(
    reasonsWith(
      file('e2e/tests/tasks/a.spec.ts', ["+test('b', async () => {"], 'added'),
      file('docs/wiki/3.04-Short-Syntax.md', ['+A new sentence.']),
      file('src/assets/i18n/en.json', ['+    "NEW": "New",']),
    ),
    [],
  );
});

test('an edited expectation in an existing test goes to the maintainer', () => {
  const edited = file('src/app/ui/duration/a.spec.ts', [
    "-    expect(parse('5m')).toBe(5);",
    "+    expect(parse('5m')).toBe(6);",
  ]);
  assertHeld(reasonsWith(edited), /existing test expects/);
  const setup = file('e2e/tests/a.spec.ts', [
    '-  await page.click("a");',
    '+  await page.click("b");',
  ]);
  assertHeld(reasonsWith(setup), /existing test expects/);
});

test('moved lines and imports in a test are no edited expectation', () => {
  const moved = file(SPEC, [
    "-import { a } from './a';",
    "+import { a, b } from './a';",
    '-  expect(a).toBe(1);',
    '+    expect(a).toBe(1);',
    "+  it('b', () => {",
  ]);
  assert.deepEqual(reasonsForMaintainer([appChange, moved]), []);
});

test('a line that comes back once does not cover for two removed ones', () => {
  const twice = file('src/app/ui/a.spec.ts', [
    '-  expect(a).toBe(1);',
    '-  expect(a).toBe(1);',
    '+  expect(a).toBe(1);',
  ]);
  assertHeld(reasonsWith(twice), /existing test expects/);
});

test('a switched off or deleted test goes to the maintainer', () => {
  for (const line of [
    "+  xit('a', () => {",
    "+  test.skip('a', () => {",
    "+  fdescribe('a', () => {",
  ]) {
    assertHeld(reasonsWith(file('src/app/ui/a.spec.ts', [line])), /switches a test off/);
  }
  assertHeld(
    reasonsWith(file('src/app/ui/a.spec.ts', ['-x'], 'removed')),
    /deletes or moves/,
  );
  assertHeld(
    reasonsWith(file('src/app/ui/a.spec.ts', [], 'renamed')),
    /deletes or moves/,
  );
});

test('edited docs, texts and defaults go to the maintainer', () => {
  assertHeld(
    reasonsWith(file('docs/wiki/3.04-Short-Syntax.md', ['-Old rule.', '+New rule.'])),
    /docs say/,
  );
  assertHeld(
    reasonsWith(
      file('src/assets/i18n/en.json', ['-  "A": "Delete",', '+  "A": "Remove",']),
    ),
    /existing text/,
  );
  // Only the comma moved.
  assert.deepEqual(
    reasonsWith(
      file('src/assets/i18n/en.json', ['-  "A": "a"', '+  "A": "a",', '+  "B": "b"']),
    ),
    [],
  );
  for (const path of [
    'src/app/features/config/default-global-config.const.ts',
    'src/app/features/tasks/task-shortcut.service.ts',
  ]) {
    assertHeld(reasonsWith(file(path, ['+  a: 1,'])), /settings, defaults or shortcuts/);
  }
});

test('anything that can change the look goes to the maintainer', () => {
  assertHeld(reasonsWith(file('src/app/ui/a.component.scss', ['+a {}'])), /looks/);
  assertHeld(reasonsWith(file('src/app/ui/a.component.html', ['+<a></a>'])), /looks/);
  assertHeld(
    reasonsWith(file('src/app/ui/a.component.ts', ['+  template: `<a></a>`,'])),
    /looks/,
  );
});

test('synced data, native apps and unknown paths go to the maintainer', () => {
  for (const path of [
    'src/app/features/tasks/store/task.reducer.ts',
    'src/app/features/tasks/store/task.effects.ts',
    'src/app/features/tasks/task.model.ts',
    'src/app/features/archive/archive.service.ts',
    'src/app/features/android/a.ts',
    'src/app/features/tasks/electron-a.ts',
    'src/app/op-log/a.ts',
    'src/app/imex/sync/a.ts',
    'src/app/plugins/a.ts',
    'electron/a.ts',
    'package.json',
    '.github/workflows/ci.yml',
    'e2e/fixtures/a.ts',
    'src/assets/i18n/de.json',
  ]) {
    assertHeld(reasonsWith(file(path, ['+a'])), /^touches /);
  }
});

test('code that could leak or run something goes to the maintainer', () => {
  for (const line of [
    "+  fetch('/a');",
    '+  el.innerHTML = a;',
    '+  const a = await import(b);',
    "+  const a = 'https://example.com';",
    '+  // eslint-disable-next-line',
  ]) {
    assertHeld(reasonsWith(file('src/app/util/a.ts', [line])), /network, storage/);
  }
});

test('a large, untested or unreadable fix goes to the maintainer', () => {
  const big = file('src/app/util/a.ts', Array(MAX_APP_LINES).fill('+a'));
  assertHeld(reasonsWith(big), /lines of app code/);
  assertHeld(reasonsForMaintainer([appChange]), /adds no test/);
  assertHeld(reasonsForMaintainer([newTest]), /no app code/);
  const hidden = { ...file('src/app/util/a.ts', ['+a']), patch: undefined };
  assertHeld(reasonsWith(hidden), /too large to check/);
});
