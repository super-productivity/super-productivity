const test = require('node:test');
const assert = require('node:assert/strict');

const { parseArgs, toVersionPattern } = require('./ms-store-upload');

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
