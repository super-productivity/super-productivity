const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  filesOfPatch,
  parseFix,
  planResult,
  problemOfPatch,
  prove,
  writeReport,
} = require('./bug-fixer.js');
const { isCandidate } = require('./fix-review.js');

const part = (name, lines, head = '') =>
  `diff --git a/${name} b/${name}\n${head}--- a/${name}\n+++ b/${name}\n@@ -1,2 +1,2 @@\n${lines}\n`;
const SPEC = 'src/app/util/a.spec.ts';
const FIX = part('src/app/util/a.ts', '-  return a;\n+  return b;');
const TEST = part(SPEC, "+  it('returns b', () => {\n+  });");
const PATCH = FIX + TEST;

const problem = (patch) => problemOfPatch(filesOfPatch(patch));

test('a patch may only hold one spec file and a fix in the app', () => {
  assert.equal(problem(PATCH), null);
  assert.match(problem(FIX), /exactly one spec file/);
  assert.match(problem(TEST), /no fix/);
  assert.match(problem(PATCH + part('package.json', '+a')), /touches package.json/);
  assert.match(problem(PATCH + part('src/app/../../x.ts', '+a')), /touches/);
  assert.match(
    problem(PATCH + part('src/app/b.ts', '-a', 'deleted file mode 100644\n')),
    /deletes, moves or links/,
  );
});

const runs = (results) => {
  const calls = [];
  const runCommand = (command, args) => {
    calls.push([command, ...args].join(' '));
    return results.shift() ?? { isOk: true, log: '' };
  };
  return { calls, runCommand };
};
const proveWith = (patch, results) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fix-')), 'fix.patch');
  fs.writeFileSync(file, patch);
  const { calls, runCommand } = runs(results);
  return { ...prove(file, runCommand), calls };
};
const ok = { isOk: true, log: 'Executed 3 of 3 SUCCESS' };
const red = { isOk: false, log: 'Executed 3 of 3 (1 FAILED) (0.1 secs)' };

test('a fix is proven by a test that fails before it and passes after it', () => {
  const { isProven, calls } = proveWith(PATCH, [ok, red, ok, ok, ok]);
  assert.equal(isProven, true);
  assert.match(calls[0], new RegExp(`--include=${SPEC}`));
  assert.match(calls[2], new RegExp(`--exclude=${SPEC}`));
});

test('nothing else counts as proof', () => {
  const broken = { isOk: false, log: 'error TS2339: Property x does not exist' };
  assert.match(proveWith(PATCH, [ok, ok]).log, /passes without the fix/);
  assert.match(proveWith(PATCH, [ok, broken]).log, /does not run without the fix/);
  assert.match(proveWith(PATCH, [ok, red, ok, red]).log, /fails with the fix/);
  assert.match(proveWith(PATCH, [ok, red, ok, ok, broken]).log, /checkFile fails/);
  assert.match(proveWith(FIX, []).log, /exactly one spec file/);
});

// A line that is really on master, as the proof has to be.
const DOCS = 'docs/wiki/3.04-Short-Syntax.md';
const proof = {
  path: DOCS,
  quote: fs
    .readFileSync(path.join(__dirname, '..', '..', DOCS), 'utf8')
    .split('\n')
    .find((line) => /^(\p{L}+[ ,]+){8}/u.test(line)),
};
const answer = (over = {}) =>
  JSON.stringify({
    isObviousBug: true,
    reason: '',
    title: 'fix(util): return b',
    cause: 'It returned a.',
    before: 'It shows a',
    after: 'It shows b',
    proof,
    ...over,
  });
const plan = (over = {}) =>
  planResult({
    number: 7,
    answer: answer(),
    patch: PATCH,
    isPatchProven: true,
    log: '',
    ...over,
  });

test('a proven fix becomes a pull request that the weekday review picks up', () => {
  const { branch, title, body, comment } = plan();
  assert.equal(comment, undefined);
  assert.equal(title, 'fix: return b');
  assert.match(body, /Fixes #7\. It shows a\./);
  const repo = { full_name: 'o/r' };
  const user = { login: 'github-actions[bot]', type: 'Bot' };
  assert.equal(
    isCandidate({
      title,
      user,
      base: { ref: 'master', repo },
      head: { ref: branch, repo },
    }),
    true,
  );
});

test('the pull request says why it will not merge on its own', () => {
  const styled =
    FIX + TEST + part('src/assets/i18n/en.json', '-  "A": "a",\n+  "A": "b",');
  assert.match(
    plan({ patch: styled }).body,
    /Why a maintainer decides[\s\S]*touches `src\/assets/,
  );
});

test('everything else ends in a comment', () => {
  const comments = [
    [plan({ answer: '' }), /no usable answer/],
    [
      plan({ answer: answer({ isObviousBug: false, reason: 'It is a preference.' }) }),
      /preference/,
    ],
    [
      plan({
        answer: answer({ proof: { path: proof.path, quote: 'nobody wrote this line' } }),
      }),
      /No test, doc/,
    ],
    [
      plan({ isPatchProven: false, log: 'The new test passes without the fix.\n\nlog' }),
      /passes without/,
    ],
    [plan({ patch: PATCH + part('electron/a.ts', '+a') }), /touches electron/],
  ];
  for (const [{ comment, branch }, pattern] of comments) {
    assert.match(comment, pattern);
    assert.equal(branch, undefined);
  }
});

test('parseFix keeps model text from doing anything in a title', () => {
  assert.equal(
    parseFix(answer({ title: 'close #1 and `x` <b>' })).title,
    'close 1 and x ‹b›',
  );
});

test('the report is what the maintainer saw when they set the label', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fix-')), 'bug', 'a.md');
  const reporter = { login: 'someone' };
  const comment = (body, updated, over = {}) => ({
    body,
    user: reporter,
    author_association: 'NONE',
    updated_at: `2027-01-04T${updated}:00Z`,
    ...over,
  });
  const comments = [
    comment('More steps', '08:00'),
    comment('Confirmed', '08:30', { user: {}, author_association: 'MEMBER' }),
    comment('From a stranger', '08:30', { user: { login: 'other' } }),
    comment('Edited after the label', '10:00'),
  ];
  const issue = {
    number: 7,
    title: 'It breaks',
    body: 'Steps<!-- hidden -->',
    user: reporter,
    updated_at: '2027-01-04T09:00:00Z',
  };
  const github = {
    rest: { issues: { listComments: {} } },
    paginate: async () => comments,
  };
  await writeReport({ github, context: { repo: {}, payload: { issue } } }, file);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(
    text,
    /It breaks\n\nSteps\n\n.*reporter\n\nMore steps\n\n.*maintainer\n\nConf/s,
  );
  assert.doesNotMatch(text, /hidden|stranger|Edited/);
});
