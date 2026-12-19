const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseArgs,
  pickLatestTag,
  toVersionPattern,
  stripUrlQueries,
} = require('./ms-store-upload');

test('normalises a tag without "v" and reads --submit', () => {
  assert.deepEqual(parseArgs(['20.4.0', '--submit']), {
    tag: 'v20.4.0',
    shouldSubmit: true,
  });
  assert.deepEqual(parseArgs([]), { tag: undefined, shouldSubmit: false });
});

test('rejects unknown flags, extra args and prerelease tags', () => {
  assert.throws(() => parseArgs(['--sumbit']), /Unexpected arguments: --sumbit/);
  assert.throws(() => parseArgs(['v1.0.0', 'v2.0.0']), /Unexpected arguments: v2.0.0/);
  assert.throws(() => parseArgs(['v20.4.0-rc.1']), /release tag like v20.4.0/);
});

test('matches only the exact four-part package version', () => {
  const pattern = toVersionPattern('v2.4.0');

  assert.ok(pattern.test('Version v2.4.0.0 Architecture X64'));
  assert.ok(!pattern.test('Version v12.4.0.0'));
  assert.ok(!pattern.test('Version v2.4.0.01'));
});

test('picks the newest published release and refuses an unpublished draft', () => {
  const published = { tagName: 'v20.3.2', isPrerelease: false, isDraft: false };
  const rc = { tagName: 'v20.4.0-rc.1', isPrerelease: true, isDraft: false };
  const draft = { tagName: 'v20.4.0', isPrerelease: false, isDraft: true };

  assert.equal(pickLatestTag([rc, published]), 'v20.3.2');
  assert.throws(() => pickLatestTag([draft, published]), /v20\.4\.0 is still a draft/);
  assert.throws(() => pickLatestTag([rc]), /No non-prerelease/);
});

test('stripUrlQueries hides sign-in parameters but keeps the page address', () => {
  assert.equal(
    stripUrlQueries(
      'navigated to "https://login.example.com/authorize?login_hint=a@b.c&state=x" then https://example.com/done#code=1',
    ),
    'navigated to "https://login.example.com/authorize" then https://example.com/done',
  );
});
