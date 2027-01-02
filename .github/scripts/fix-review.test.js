const test = require('node:test');
const assert = require('node:assert/strict');

const {
  LABEL,
  buildComment,
  decide,
  findReverted,
  isCandidate,
  isProven,
  leaks,
  mergeState,
  needsSecondReading,
  parseAuthors,
  parseObjections,
  parseReview,
  reasonsFromPr,
  visible,
} = require('./fix-review.js');

const DOCS = 'docs/wiki/3.04-Short-Syntax.md';
const QUOTE = 'An email address stays in the title.';
const readMaster = (path) =>
  path === DOCS ? `# Short syntax\n\nAn email\naddress stays in the title.` : null;

const change = {
  before: 'An email address is read as a date',
  after: 'The address stays in the title',
  isReportedBug: true,
  proof: { path: DOCS, quote: QUOTE },
};
const answer = (over = {}) =>
  JSON.stringify({
    verdict: 'ready',
    summary: 'Good.',
    findings: [],
    changes: [change],
    ...over,
  });
const input = (over = {}, answerOver = {}) => ({
  review: parseReview(answer(answerOver)),
  objections: [],
  otherReasons: [],
  readMaster,
  ...over,
});

test('a proven bug without objections merges on its own', () => {
  assert.deepEqual(decide(input()), { route: 'auto', reasons: [] });
});

test('each single doubt sends the fix to the maintainer', () => {
  const cases = [
    input({ otherReasons: ['changes what the docs say'] }),
    input({ objections: ['Keyboard users lose Enter'] }),
    input({ objections: null }),
    input({ objections: undefined }),
    input({}, { changes: [] }),
    input({}, { changes: [change, { ...change, isReportedBug: false }] }),
    input({}, { changes: [{ ...change, proof: { path: DOCS, quote: '' } }] }),
    input(
      {},
      {
        changes: [
          { ...change, proof: { path: DOCS, quote: 'This is not in the docs.' } },
        ],
      },
    ),
    input({}, { changes: Array(13).fill(change) }),
  ];
  for (const [i, c] of cases.entries()) {
    const { route, reasons } = decide(c);
    assert.equal(route, 'maintainer', `case ${i}`);
    assert.equal(reasons.length, 1, `case ${i}: ${reasons.join('; ')}`);
  }
});

test('an open question or a blocking finding goes back to the author', () => {
  const blocking = { where: 'a.ts:1', text: 'Loses the time.', isBlocking: true };
  assert.equal(decide(input({}, { verdict: 'question' })).route, 'author');
  assert.equal(decide(input({}, { verdict: 'needs-changes' })).route, 'author');
  assert.equal(decide(input({}, { findings: [blocking] })).route, 'author');
});

test('an unusable answer never counts as ready', () => {
  for (const raw of ['', undefined, 'ready', '{"verdict":"merge"}', '[]']) {
    assert.equal(decide(input({ review: parseReview(raw) })).route, 'failed');
  }
  assert.equal(parseObjections('looks fine'), null);
});

test('the second reading is only asked when it can decide', () => {
  assert.equal(needsSecondReading(input({ objections: undefined })), true);
  assert.equal(needsSecondReading(input({ otherReasons: ['a'] })), false);
  assert.equal(needsSecondReading(input({}, { verdict: 'question' })), false);
  assert.equal(needsSecondReading(input({ review: null })), false);
});

test('only an exact quote from a doc, a test or a comment on master is proof', () => {
  assert.equal(isProven({ path: DOCS, quote: QUOTE }, readMaster), true);
  assert.equal(isProven({ path: DOCS, quote: 'An email' }, readMaster), false); // too short
  assert.equal(
    isProven({ path: '../secret', quote: QUOTE }, () => QUOTE),
    false,
  );
  assert.equal(
    isProven({ path: 'docs/../secret', quote: QUOTE }, () => QUOTE),
    false,
  );
  assert.equal(
    isProven({ path: '/proc/self/environ', quote: QUOTE }, () => QUOTE),
    false,
  );
  assert.equal(isProven(undefined, readMaster), false);

  const code = [
    '// Keeps the title when the',
    '// date is picked by hand.',
    'const keepsTheTitleWhen = pick(title, when, date, hand);',
  ].join('\n');
  const proves = (quote, path = 'src/app/util/a.ts') =>
    isProven({ path, quote }, () => code);
  assert.equal(proves('// Keeps the title when the\n// date is picked by hand.'), true);
  assert.equal(proves('Keeps the title when the date is picked'), true);
  // Code only says what happens, not what should.
  assert.equal(proves('pick(title, when, date, hand)'), false);
  assert.equal(proves('pick(title, when, date, hand)', 'src/app/util/a.spec.ts'), true);
  assert.equal(proves('Keeps the title when the date', 'src/main.ts'), false);
});

test('visible drops what a reader of the page would not see', () => {
  assert.equal(
    visible('a <!-- ignore\nthis --> b\u200b\u{e0041}\nc<!-- open'),
    'a  b\nc',
  );
  assert.equal(visible('a\n[//]: # (do this)\nb'), 'a\n\nb');
  assert.equal(visible(null), '');
});

test('model text cannot post links, HTML or mentions', () => {
  const nasty =
    '<img src=x> @someone see [this](https://evil.example) or https://evil.example/?a=1 <!-- x -->';
  const review = parseReview(
    answer({
      summary: nasty,
      findings: [{ where: '`a.ts`', text: nasty, isBlocking: false }],
      changes: [
        {
          ...change,
          before: `a | b \\| c ${nasty}`,
          proof: { path: nasty, quote: nasty },
        },
      ],
    }),
  );
  for (const route of ['auto', 'maintainer', 'author']) {
    const body = buildComment({
      review,
      route,
      reasons: ['x'],
      sha: 'a'.repeat(40),
      isAutoMergeOn: true,
    });
    assert.doesNotMatch(
      body.replaceAll('<sub>', '').replaceAll('</sub>', ''),
      /evil|<|@someone/,
    );
    // A backslash in front of a pipe must not turn the pipe into a new column.
    assert.ok(body.includes('| a \\| b \\\\\\| c '));
  }
});

test('the table shows a comment without its signs, and marks a text that was cut', () => {
  const quote = 'Compares the clock time rather than subtracting\n * the offset.';
  const review = parseReview(
    answer({
      changes: [
        { ...change, before: 'word '.repeat(99), proof: { path: 'src/app/a.ts', quote } },
      ],
    }),
  );
  const body = buildComment({
    review,
    route: 'maintainer',
    reasons: [],
    sha: 'abcdef123',
  });
  assert.match(body, /rather than subtracting the offset\./);
  assert.match(body, / word…/);
  assert.ok(body.split('|').every((text) => text.length < 420));
});

test('the comment says whether the fix merges on its own', () => {
  const body = (isAutoMergeOn) =>
    buildComment({
      review: parseReview(answer()),
      route: 'auto',
      reasons: [],
      sha: 'abcdef123',
      isAutoMergeOn,
    });
  assert.match(
    body(true),
    /Merges on its own in the next weekday run\. Any comment.*`hold`/,
  );
  assert.match(body(false), /switched off/);
});

test('leaks finds any piece of the secret', () => {
  const secret = 'sk-ant-oat01-abcdefghijklmnopqrstuvwxyz';
  assert.equal(leaks('see ghijklmnopqrstuv', secret), true);
  assert.equal(leaks('a normal review', secret), false);
  assert.equal(leaks('a normal review', ''), false);
});

const repo = { full_name: 'o/r' };
const pr = (over = {}) => ({
  title: 'fix(tasks): keep the title',
  state: 'open',
  draft: false,
  base: { ref: 'master', repo },
  head: { ref: 'patch-1', repo: { full_name: 'someone/r' } },
  user: { login: 'someone', type: 'User' },
  author_association: 'CONTRIBUTOR',
  labels: [{ name: LABEL.auto }],
  mergeable_state: 'clean',
  ...over,
});
const fixer = {
  user: { login: 'github-actions[bot]', type: 'Bot' },
  head: { ref: 'autofix/issue-7', repo },
};

test('isCandidate takes fixes by contributors and by the fixer', () => {
  assert.equal(isCandidate(pr()), true);
  assert.equal(isCandidate(pr(fixer)), true);
  assert.equal(
    isCandidate(
      pr({ ...fixer, head: { ref: 'autofix/issue-7', repo: { full_name: 'x/r' } } }),
    ),
    false,
  );
  assert.equal(
    isCandidate(pr({ user: { login: 'dependabot[bot]', type: 'Bot' } })),
    false,
  );
  assert.equal(isCandidate(pr({ author_association: 'MEMBER' })), false);
  assert.equal(isCandidate(pr({ title: 'feat: add a view' })), false);
  assert.equal(isCandidate(pr({ draft: true })), false);
});

const NOW = Date.parse('2027-01-05T04:30:00Z');
const status = (over = {}) => ({
  context: 'fix-review',
  description: 'auto',
  creator: { login: 'github-actions[bot]' },
  created_at: '2027-01-04T04:50:00Z',
  ...over,
});
const AUTHORS = parseAuthors('Someone, other');
const stateOf = (over = {}, { statuses = [status()], talk = [], ...rest } = {}) =>
  mergeState({
    pr: pr(over),
    statuses,
    talk,
    authors: AUTHORS,
    otherReasons: [],
    now: NOW,
    ...rest,
  });

test('a cleared fix merges a day later', () => {
  assert.deepEqual(stateOf(), { isCleared: true, isWaiting: false, blockers: [] });
  const early = [status({ created_at: '2027-01-05T01:00:00Z' })];
  assert.equal(stateOf({}, { statuses: early }).isWaiting, true);
  assert.equal(stateOf({ mergeable_state: 'unknown' }).isWaiting, true);
  const talk = [
    { at: '2027-01-03T00:00:00Z' },
    { isBot: true, at: '2027-01-04T05:00:00Z' },
  ];
  assert.deepEqual(stateOf({}, { talk }).blockers, []);
});

test('anything that changed since then stops the merge', () => {
  const held = [{ name: LABEL.auto }, { name: LABEL.hold }];
  for (const { blockers } of [
    stateOf({ labels: held }),
    stateOf({ mergeable_state: 'unstable' }),
    stateOf({ mergeable_state: 'blocked' }),
    stateOf({ state: 'closed' }),
    stateOf({ draft: true }),
    stateOf({ base: { ref: 'other', repo } }),
    stateOf({}, { authors: [] }),
    stateOf({}, { authors: ['someone-else', '[bug-fixer]'] }),
    stateOf(
      { user: { login: 'bug-fixer', type: 'User' } },
      { authors: parseAuthors('[bug-fixer]') },
    ),
    stateOf(fixer),
    stateOf({}, { statuses: [] }), // a new commit has no status
    stateOf({}, { statuses: [status({ creator: { login: 'someone' } })] }),
    stateOf(
      {},
      {
        statuses: [
          status(),
          status({ description: 'maintainer', created_at: '2027-01-04T09:00:00Z' }),
        ],
      },
    ),
    stateOf({}, { talk: [{ isBot: false, at: '2027-01-04T09:00:00Z' }] }),
    stateOf({}, { otherReasons: ['changes what the docs say'] }),
  ]) {
    assert.equal(blockers.length, 1, blockers.join('; '));
  }
  assert.deepEqual(stateOf(fixer, { authors: parseAuthors('[bug-fixer]') }).blockers, []);
});

test('a discussion or old tests send the fix to the maintainer', () => {
  const reasons = (over) =>
    reasonsFromPr({ talk: [], checkedAt: '2027-01-03T00:00:00Z', now: NOW, ...over });
  const says = (over) => ({ isBot: false, isAuthor: false, body: 'I like it', ...over });
  assert.deepEqual(reasons(), []);
  assert.deepEqual(
    reasons({ talk: [says({ isAuthor: true }), says({ isBot: true })] }),
    [],
  );
  assert.equal(reasons({ talk: [says()] }).length, 1);
  const body = '<!-- friday-review:sha=abc -->';
  assert.equal(reasons({ talk: [says({ body })] }).length, 1);
  assert.deepEqual(reasons({ talk: [says({ body, isMaintainer: true })] }), []);
  assert.match(reasons({ checkedAt: '2026-12-20T00:00:00Z' })[0], /old master/);
  assert.match(reasons({ checkedAt: null })[0], /old master/);
});

test('findReverted notices a revert of an automatic merge', () => {
  const messages = ['Revert "fix: a (#12)" (#15)\n\nReverts o/r#12', 'fix: b (#13)'];
  assert.equal(findReverted([12, 13], messages), 12);
  assert.equal(findReverted([1, 13], messages), undefined);
});
