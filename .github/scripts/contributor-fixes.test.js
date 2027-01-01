const test = require('node:test');
const assert = require('node:assert/strict');

const {
  mergeCleared,
  publishReviews,
  readMaster,
  selectFixes,
  startTests,
} = require('./contributor-fixes.js');
const { LABEL } = require('./fix-review.js');

const SHA = 'a'.repeat(40);
const hoursAgo = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();

const PR = {
  number: 12,
  title: 'fix(tasks): keep the title',
  state: 'open',
  draft: false,
  base: { ref: 'master', repo: { full_name: 'o/r' } },
  head: { ref: 'patch-1', sha: SHA, repo: { full_name: 'someone/r' } },
  user: { login: 'someone', type: 'User' },
  author_association: 'CONTRIBUTOR',
  labels: [{ name: LABEL.auto }],
  mergeable_state: 'clean',
  changed_files: 2,
};
const FILES = [
  {
    filename: 'src/app/util/a.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-  return a;\n+  return b;',
  },
  {
    filename: 'src/app/util/a.spec.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    patch: "@@ -1 +2 @@\n+  it('returns b', () => {",
  },
];

const ok = (name, completed = hoursAgo(30)) => ({
  name,
  conclusion: 'success',
  completed_at: completed,
});
const CHECKS = ['CI Gate', 'SuperSync E2E Gate', 'WebDAV E2E Gate'];
const status = (description, created = hoursAgo(24)) => ({
  context: 'fix-review',
  description,
  creator: { login: 'github-actions[bot]' },
  created_at: created,
});
const comment = (login, at, over = {}) => ({
  user: { login, type: 'User' },
  author_association: 'NONE',
  updated_at: at,
  body: 'Hm.',
  ...over,
});

/** A GitHub that answers from `data` by path and records the writes. */
const fakeTools = (over = {}) => {
  const data = {
    '/issues': [{ number: 12, state: 'open', pull_request: { merged_at: null } }],
    '/pulls': [PR],
    '/pulls/12': PR,
    '/pulls/12/files': FILES,
    '/pulls/12/comments': [],
    '/pulls/12/reviews': [],
    '/issues/12/comments': [],
    [`/commits/${SHA}/statuses`]: [status('auto')],
    [`/commits/${SHA}/check-runs`]: { check_runs: CHECKS.map((name) => ok(name)) },
    ...over,
  };
  const writes = [];
  const failures = [];
  const answer = (route, params = {}) => {
    const [method, url] = route.split(' ');
    const key = url.replace('/repos/o/r', '');
    if (method !== 'GET') {
      if (data.broken?.test(route)) throw new Error('GitHub says no');
      const what = params.labels ?? params.description ?? params.sha ?? params.ref ?? '';
      writes.push(`${method} ${decodeURIComponent(key)} ${what}`.trim());
      return {};
    }
    assert.ok(key in data, `unexpected ${route}`);
    return Array.isArray(data[key]?.sequence) ? data[key].sequence.shift() : data[key];
  };
  return {
    writes,
    failures,
    waitMs: 0,
    github: {
      request: async (route, params) => ({ data: answer(route, params) }),
      paginate: async (route) => answer(route),
    },
    context: { repo: { owner: 'o', repo: 'r' }, runId: 1 },
    core: {
      info: () => {},
      notice: () => {},
      warning: () => {},
      setFailed: (message) => failures.push(message),
    },
  };
};

const MERGED = [
  `PUT /pulls/12/merge ${SHA}`,
  'POST /actions/workflows/ci.yml/dispatches master',
];
const HANDED_OVER = [
  `POST /issues/12/labels ${LABEL.maintainer}`,
  `DELETE /issues/12/labels/${LABEL.auto}`,
];
const merge = async (over, authors = 'someone') => {
  const tools = fakeTools(over);
  await mergeCleared(tools, authors);
  return tools;
};

test('mergeCleared merges exactly the commit that was cleared, then starts CI', async () => {
  assert.deepEqual((await merge()).writes, MERGED);
});

test('mergeCleared waits until GitHub knows whether it can merge', async () => {
  const sequence = [{ ...PR, mergeable_state: 'unknown' }, PR];
  assert.deepEqual((await merge({ '/pulls/12': { sequence } })).writes, MERGED);
  const unknown = { ...PR, mergeable_state: 'unknown' };
  assert.deepEqual((await merge({ '/pulls/12': unknown })).writes, []);
});

test('mergeCleared hands over what it may not merge', async () => {
  const docs = { ...FILES[0], filename: 'docs/wiki/3.04-Short-Syntax.md' };
  const old = CHECKS.map((name) => ok(name, hoursAgo(24 * 8)));
  for (const over of [
    { '/pulls/12/files': [...FILES, docs] },
    { '/issues/12/comments': [comment('someone', hoursAgo(2))] },
    {
      '/pulls/12/reviews': [comment('other', undefined, { submitted_at: hoursAgo(90) })],
    },
    { [`/commits/${SHA}/check-runs`]: { check_runs: old } },
    { '/pulls/12': { ...PR, mergeable_state: 'dirty' } },
    { broken: /merge$/ },
  ]) {
    assert.deepEqual((await merge(over)).writes, HANDED_OVER);
  }
  assert.deepEqual((await merge({}, '[bug-fixer]')).writes, HANDED_OVER);
  // After a push nothing is ready, so only the old label goes.
  const pushed = { [`/commits/${SHA}/statuses`]: [] };
  assert.deepEqual((await merge(pushed)).writes, HANDED_OVER.slice(1));
});

test('mergeCleared stops after a revert or when CI on master is not green', async () => {
  const merged = {
    number: 9,
    state: 'closed',
    pull_request: { merged_at: hoursAgo(48) },
  };
  const ours = 'fix: a (#9)\n\nMerged on its own by contributor-fixes.yml.';
  const after = (message, run, first = ours) =>
    merge({
      '/issues': [merged, { number: 12, state: 'open', pull_request: {} }],
      '/commits': [message, first].map((m) => ({ commit: { message: m } })),
      '/actions/workflows/ci.yml/runs': { workflow_runs: run ? [run] : [] },
    });
  const green = { conclusion: 'success', created_at: hoursAgo(47) };
  assert.deepEqual((await after('fix: b (#10)', green)).writes, MERGED);

  const reverted = await after('Revert "fix: a (#9)" (#10)', green);
  assert.deepEqual(reverted.writes, []);
  assert.match(reverted.failures[0], /#9 was merged on its own and reverted/);
  for (const run of [
    undefined,
    { ...green, conclusion: 'failure' },
    { ...green, conclusion: null },
    { ...green, created_at: hoursAgo(90) },
  ]) {
    const stopped = await after('fix: b (#10)', run);
    assert.deepEqual(stopped.writes, []);
    assert.match(stopped.failures[0], /CI on master is not green since #9/);
  }
  // A person merged it before its turn.
  assert.deepEqual(
    (await after('fix: b (#10)', undefined, 'fix: a (#9)')).writes,
    MERGED,
  );
});

const WORKFLOWS = ['ci', 'codeql-analysis', 'pr-preview-build', 'electron-smoke'];
const start = async (over = {}) => {
  const tools = fakeTools({
    '/actions/runs': {
      workflow_runs: WORKFLOWS.map((name, id) => ({
        id,
        path: `.github/workflows/${name}.yml`,
      })),
    },
    ...over,
  });
  await startTests(tools);
  return tools.writes;
};

test('startTests starts the required checks, and never the public preview', async () => {
  assert.deepEqual(await start(), [
    'POST /actions/runs/0/approve',
    'POST /actions/runs/1/approve',
  ]);
});

test('startTests leaves what it has not seen in full to a person', async () => {
  const extra = (filename, patch = '@@ -0,0 +1 @@\n+a') => ({
    '/pulls/12/files': [FILES[0], { filename, status: 'added', patch }],
  });
  for (const over of [
    { '/pulls/12': { ...PR, head: { ...PR.head, sha: 'b'.repeat(40) } } },
    { '/pulls/12': { ...PR, changed_files: 3001 } },
    extra('package.json'),
    extra('src/karma.conf.js'),
    extra(
      'e2e/tests/a.spec.ts',
      "@@ -0,0 +1 @@\n+import { execSync } from 'node:child_process';",
    ),
  ]) {
    assert.deepEqual(await start(over), []);
  }
});

test('selectFixes takes each commit once, and again after an answer', async () => {
  const select = (statuses, over = {}) =>
    selectFixes(fakeTools({ [`/commits/${SHA}/statuses`]: statuses, ...over }));
  const PICKED = [{ number: 12, sha: SHA }];
  const answered = { '/issues/12/comments': [comment('someone', hoursAgo(1))] };
  const mark = { body: `friday-review:sha=${SHA}`, author_association: 'MEMBER' };
  assert.deepEqual(await select([]), PICKED);
  assert.deepEqual(await select([status('maintainer')]), []);
  assert.deepEqual(await select([status('author')]), []);
  assert.deepEqual(await select([status('author')], answered), PICKED);
  assert.deepEqual(
    await select([], { '/issues/12/comments': [comment('x', hoursAgo(1), mark)] }),
    [],
  );
  assert.deepEqual(await select([status('failed')]), PICKED);
  assert.deepEqual(await select(Array(4).fill(status('failed'))), []);
});

const READY = JSON.stringify({
  verdict: 'ready',
  summary: 'Good.',
  findings: [],
  changes: [
    {
      before: 'a',
      after: 'b',
      isReportedBug: true,
      proof: {
        path: 'docs/wiki/3.04-Short-Syntax.md',
        quote: 'a line that nobody wrote',
      },
    },
  ],
});
const publish = async (over, results, authors = '') => {
  const tools = fakeTools(over);
  await publishReviews(tools, [{ number: 12, sha: SHA }], results, authors);
  return tools;
};

test('publishReviews posts the review, marks the commit and swaps the label', async () => {
  const { writes } = await publish({}, [{ number: 12, sha: SHA, review: READY }]);
  assert.deepEqual(writes, [
    'POST /issues/12/comments',
    `POST /statuses/${SHA} maintainer`,
    ...HANDED_OVER,
  ]);
});

const OTHER = { number: 13, sha: SHA, review: READY };

test('publishReviews tries a broken review again, then asks a person', async () => {
  const own = `/commits/${SHA}/statuses`;
  for (const results of [[OTHER], [OTHER, { number: 12, sha: SHA, review: 'ready' }]]) {
    assert.deepEqual((await publish({ [own]: [] }, results)).writes, [
      `POST /statuses/${SHA} failed`,
    ]);
  }
  const failed = Array(3).fill(status('failed'));
  assert.deepEqual((await publish({ [own]: failed }, [OTHER])).writes, [
    `POST /statuses/${SHA} failed`,
    'POST /issues/12/comments',
    HANDED_OVER[0],
  ]);
});

test('publishReviews blames no fix when every review broke down', async () => {
  const tools = await publish({}, [{ number: 12, sha: SHA, review: '' }]);
  assert.deepEqual(tools.writes, []);
  assert.match(tools.failures[0], /No review gave/);
});

test('publishReviews posts nothing twice when a run is repeated', async () => {
  const target_url = 'https://github.com/o/r/actions/runs/1';
  const over = { [`/commits/${SHA}/statuses`]: [{ ...status('author'), target_url }] };
  const results = [{ number: 12, sha: SHA, review: READY }];
  assert.deepEqual((await publish(over, results)).writes, []);
});

test('publishReviews drops a review of an older commit', async () => {
  const pushed = { ...PR, head: { ...PR.head, sha: 'b'.repeat(40) } };
  assert.deepEqual((await publish({ '/pulls/12': pushed }, [OTHER])).writes, []);
});

test('publishReviews goes on after one pull request that breaks', async () => {
  const tools = fakeTools();
  const fixes = [
    { number: 11, sha: SHA },
    { number: 12, sha: SHA },
  ];
  await publishReviews(tools, fixes, [OTHER], '');
  assert.deepEqual(tools.writes, [`POST /statuses/${SHA} failed`]);
  assert.match(tools.failures[0], /Not finished: #11/);
});

test('readMaster only reads files of the checkout', () => {
  assert.match(readMaster('package.json'), /superProductivity/);
  assert.equal(readMaster('src'), null);
  assert.equal(readMaster('src/nothing.ts'), null);
});
