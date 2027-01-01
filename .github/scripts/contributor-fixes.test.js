const test = require('node:test');
const assert = require('node:assert/strict');

const { mergeCleared, publishReviews, readMaster } = require('./contributor-fixes.js');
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

/** A GitHub that answers from `data` by path and records the writes. */
const fakeTools = (data) => {
  const writes = [];
  const failures = [];
  const answer = (route) => {
    const [method, url] = route.split(' ');
    if (method !== 'GET')
      return writes.push(`${method} ${url.replace('/repos/o/r', '')}`);
    const key = url.replace('/repos/o/r', '');
    assert.ok(key in data, `unexpected ${route}`);
    return Array.isArray(data[key]?.sequence) ? data[key].sequence.shift() : data[key];
  };
  return {
    writes,
    failures,
    waitMs: 0,
    github: {
      request: async (route, params) => {
        if (params?.sha) writes.push(`sha ${params.sha}`);
        return { data: answer(route) };
      },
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

const cleared = (over = {}) => ({
  '/issues': [{ number: 12, state: 'open', pull_request: { merged_at: null } }],
  '/pulls/12': PR,
  '/pulls/12/files': FILES,
  [`/commits/${SHA}/statuses`]: [
    {
      context: 'fix-review',
      description: 'auto',
      creator: { login: 'github-actions[bot]' },
      created_at: hoursAgo(24),
    },
  ],
  ...over,
});

test('mergeCleared merges exactly the commit that was cleared', async () => {
  const tools = fakeTools(cleared());
  await mergeCleared(tools);
  assert.deepEqual(tools.writes, [`sha ${SHA}`, 'PUT /pulls/12/merge']);
});

test('mergeCleared waits until GitHub knows whether it can merge', async () => {
  const sequence = [{ ...PR, mergeable_state: 'unknown' }, PR];
  const tools = fakeTools(cleared({ '/pulls/12': { sequence } }));
  await mergeCleared(tools);
  assert.equal(tools.writes.length, 2);
});

test('mergeCleared checks the files again', async () => {
  const docs = { ...FILES[0], filename: 'docs/wiki/3.04-Short-Syntax.md' };
  const tools = fakeTools(cleared({ '/pulls/12/files': [...FILES, docs] }));
  await mergeCleared(tools);
  assert.deepEqual(tools.writes, []);
});

test('mergeCleared stops for good after a revert', async () => {
  const merged = {
    number: 9,
    state: 'closed',
    pull_request: { merged_at: hoursAgo(48) },
  };
  const open = cleared()['/issues'];
  const tools = fakeTools(
    cleared({
      '/issues': [merged, ...open],
      '/commits': [{ commit: { message: 'Revert "fix: a (#9)" (#10)' } }],
    }),
  );
  await mergeCleared(tools);
  assert.deepEqual(tools.writes, []);
  assert.match(tools.failures[0], /#9 was merged on its own and reverted/);
});

test('publishReviews drops a review of an older commit', async () => {
  const tools = fakeTools({ '/pulls/12': PR });
  await publishReviews(tools, [{ number: 12, sha: 'b'.repeat(40), review: '{}' }], true);
  assert.deepEqual(tools.writes, []);
});

test('readMaster only reads files of the checkout', () => {
  assert.match(readMaster('package.json'), /superProductivity/);
  assert.equal(readMaster('src'), null);
  assert.equal(readMaster('src/nothing.ts'), null);
});
