'use strict';

// Keeps chrome-sandbox in the .deb and .rpm (#12316). electron-builder packs
// every Linux target from one linux-unpacked dir, concurrently, and
// app-builder-lib 26.16.1's snap template build deleted chrome-sandbox from it
// before running mksquashfs, so the .deb and .rpm shipped without the helper
// their postinst chmods. The app-builder-lib patch drops that delete (as
// electron-builder #10327 did in 26.18.0); the mksquashfs filter still leaves
// the helper out of the snap.
//
// Blind spot: this asserts the patch. CI checks the built packages with
// tools/assert-linux-chrome-sandbox.sh.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const PATCH = readFileSync(
  join(ROOT, 'patches', 'app-builder-lib+26.16.1.patch'),
  'utf8',
);

const DELETE =
  'await (0, promises_1.rm)(path.join(appOutDir, "chrome-sandbox"), { force: true });';
const SNAP_FILTER = 'name !== "chrome-sandbox"';

test('the app-builder-lib patch drops the snap build deleting chrome-sandbox from the shared app dir', () => {
  const lines = PATCH.split('\n');
  assert.ok(
    lines.some((l) => l.startsWith('-') && l.includes(DELETE)),
    'the patch must remove the rm of appOutDir/chrome-sandbox in snap/coreLegacy.js',
  );
  assert.ok(
    !lines.some((l) => !l.startsWith('-') && l.includes(DELETE)),
    'the rm of appOutDir/chrome-sandbox must not stay in, or come back into, coreLegacy.js',
  );
});

test('the snap still leaves chrome-sandbox out of its image', () => {
  const filterLine = PATCH.split('\n').find(
    (l) => l.includes('readDirPaths(appOutDir') && l.includes(SNAP_FILTER),
  );
  assert.ok(filterLine, 'the mksquashfs appOutDir filter must exclude chrome-sandbox');
  assert.ok(!filterLine.startsWith('-'), 'the patch must not remove the snap filter');
});
