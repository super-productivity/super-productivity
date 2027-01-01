const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildComment,
  buildMarker,
  parseCommits,
  pickPreviousTag,
  shouldNotify,
} = require('./released-comment.js');

const release = (tag_name, published_at, more = {}) => ({
  tag_name,
  published_at,
  ...more,
});

test('pickPreviousTag skips prereleases and drafts, whatever the order', () => {
  const releases = [
    release('v2.0.0-rc.1', '2026-12-20T00:00:00Z', { prerelease: true }),
    release('v1.9.0', '2026-12-01T00:00:00Z'),
    release('v2.0.0', '2026-12-30T00:00:00Z'),
    release('v2.1.0', null, { draft: true }),
    release('v1.8.0', '2026-11-01T00:00:00Z'),
  ];
  assert.equal(pickPreviousTag(releases, 'v2.0.0'), 'v1.9.0');
  assert.equal(pickPreviousTag(releases, 'v1.8.0'), null);
  assert.equal(pickPreviousTag(releases, 'v9.9.9'), null);
});

test('parseCommits reads the PR from the subject and closing keywords anywhere', () => {
  assert.deepEqual(
    parseCommits([
      'fix(tasks): keep order (#12)\n\nFixes #7, fixes #8\nsee #9',
      'chore: bump (#12)',
      'fix: mention #5 (see #6)',
      'docs: closes: #10',
    ]),
    { prs: [12], issues: [7, 8, 10] },
  );
});

test('shouldNotify keeps completed issues of other people only', () => {
  const issue = {
    state: 'closed',
    state_reason: 'completed',
    locked: false,
    user: { login: 'someone', type: 'User' },
  };
  assert.equal(shouldNotify(issue), true);
  for (const change of [
    { state: 'open', state_reason: null },
    { state_reason: 'not_planned' },
    { locked: true },
    { pull_request: {} },
    { user: { login: 'johannesjo', type: 'User' } },
    { user: { login: 'dependabot[bot]', type: 'Bot' } },
    { user: null },
  ]) {
    assert.equal(shouldNotify({ ...issue, ...change }), false, JSON.stringify(change));
  }
});

test('buildComment links the release and carries the marker', () => {
  const body = buildComment({ tag: 'v2.0.0', url: 'https://example.com/v2.0.0' });
  assert.ok(body.startsWith(buildMarker('v2.0.0')));
  assert.match(body, /Released in \[v2\.0\.0\]\(https:\/\/example\.com\/v2\.0\.0\)/);
});
