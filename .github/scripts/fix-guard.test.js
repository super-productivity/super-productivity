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
const onMaster = () => 'export const a = 1;';
const check = (files, readMaster = onMaster) => reasonsForMaintainer(files, readMaster);
const reasonsWith = (...files) => check([appChange, newTest, ...files]);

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
    ),
    [],
  );
});

test('an existing test may only gain imports and whole tests', () => {
  const spec = (...lines) => file('src/app/ui/a.spec.ts', lines);
  assert.deepEqual(
    reasonsWith(
      spec(
        "-import { a } from './a';",
        "+import { a, b } from './a';",
        ' ',
        '+  // the new case',
        "+  it('b', () => {",
        '+    expect(b()).toBe(1);',
        '+  });',
      ),
    ),
    [],
  );
  for (const edited of [
    spec("-    expect(parse('5m')).toBe(5);", "+    expect(parse('5m')).toBe(6);"),
    // Two tests trade their expectations.
    spec(
      "   it('asks', () => {",
      '-    expect(asks).toBe(true);',
      '+    expect(asks).toBe(false);',
      "   it('does not ask', () => {",
      '-    expect(asks).toBe(false);',
      '+    expect(asks).toBe(true);',
    ),
    spec("   it('asks', () => {", '+    return;', '     expect(asks).toBe(true);'),
    spec("+  it('b', () => {});", '   beforeEach(() => {', '+    setUp();'),
    file('e2e/tests/a.spec.ts', ['-  await page.click("a");']),
  ]) {
    assertHeld(reasonsWith(edited), /changes an existing test/);
  }
});

test('a browser test that could do more than use the app goes to the maintainer', () => {
  for (const line of [
    "+import { execSync } from 'node:child_process';",
    "+import fs from 'fs';",
    "+const a = process['env'];",
    "+const a = await import('./a');",
  ]) {
    const spec = file('e2e/tests/a.spec.ts', [line, "+test('a', () => {"], 'added');
    assertHeld(reasonsWith(spec), /more than use the app/);
  }
});

test('a switched off or deleted test goes to the maintainer', () => {
  for (const line of [
    "+  xit('a', () => {",
    "+  test.skip('a', () => {",
    "+  fdescribe('a', () => {",
  ]) {
    assertHeld(
      reasonsWith(file('src/app/ui/a.spec.ts', [line], 'added')),
      /switches a test off/,
    );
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
  // A second key of the same name would win over the first, so no text is harmless.
  assertHeld(
    reasonsWith(file('src/assets/i18n/en.json', ['+    "DELETE": "Archive",'])),
    /touches `src\/assets/,
  );
  for (const path of [
    'src/app/features/config/default-global-config.ts',
    'src/app/features/project/project.const.ts',
    'src/app/features/tasks/task-shortcut.service.ts',
  ]) {
    assertHeld(reasonsWith(file(path, ['+  a: 1,'])), /settings, defaults or shortcuts/);
  }
  assertHeld(
    reasonsWith(file('src/app/ui/a.ts', ['-const a = DEFAULT_TASK.title;'])),
    /changes a default/,
  );
  assertHeld(
    reasonsWith(file('src/app/ui/a.ts', ["+  @HostListener('click')"])),
    /key or gesture/,
  );
});

test('anything that can change the look goes to the maintainer', () => {
  assertHeld(reasonsWith(file('src/app/ui/a.component.scss', ['+a {}'])), /looks/);
  assertHeld(reasonsWith(file('src/app/ui/a.component.html', ['+<a></a>'])), /looks/);
  assertHeld(
    reasonsWith(file('src/app/ui/a.component.ts', ['+  template: `<a></a>`,'])),
    /looks/,
  );
  // The patch shows a line of the template, only the file on master says that it is one.
  assertHeld(
    check(
      [appChange, newTest, file('src/app/ui/a.component.ts', ['+  <a></a>'])],
      (path) => (path.endsWith('a.component.ts') ? 'template: `\n<b></b>`' : ''),
    ),
    /looks/,
  );
});

test('synced data, native apps and unknown paths go to the maintainer', () => {
  for (const path of [
    'src/app/features/tasks/store/task.reducer.ts',
    'src/app/features/tasks/store/task.reducer.util.ts',
    'src/app/features/tasks/task.effects.ts',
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
    "+  new Image().src = '//example.com/' + a;",
    '+  return this._http.post(a, b);',
    "+  import('./a');",
    '+  // eslint-disable-next-line',
  ]) {
    assertHeld(reasonsWith(file('src/app/util/a.ts', [line])), /network, storage/);
  }
});

test('a large, untested or unreadable fix goes to the maintainer', () => {
  const big = file('src/app/util/a.ts', Array(MAX_APP_LINES).fill('+a'));
  assertHeld(reasonsWith(big), /lines of app code/);
  assertHeld(check([appChange]), /adds no test/);
  assertHeld(check([newTest]), /no app code/);
  // GitHub counts no line and shows no patch if the file holds a NUL byte.
  for (const filename of ['src/app/util/a.ts', SPEC, 'docs/wiki/3.04-Short-Syntax.md']) {
    const hidden = { filename, status: 'modified', additions: 0, deletions: 0 };
    assertHeld(reasonsWith(hidden), /does not show/);
  }
  assertHeld(reasonsWith(...Array(20).fill(newTest)), /22 files/);
});
