'use strict';

// Keeps chrome-sandbox in the .deb and .rpm while excluding it from the snap.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const CORE_LEGACY = readFileSync(
  join(ROOT, 'node_modules/app-builder-lib/out/targets/snap/coreLegacy.js'),
  'utf8',
);

const DELETE =
  'await (0, promises_1.rm)(path.join(appOutDir, "chrome-sandbox"), { force: true });';
const SNAP_FILTER = 'name !== "chrome-sandbox"';

test('the snap build does not delete chrome-sandbox from the shared app dir', () => {
  assert.ok(
    !CORE_LEGACY.includes(DELETE),
    'snap build must not delete appOutDir/chrome-sandbox',
  );
});

test('the snap still leaves chrome-sandbox out of its image', () => {
  assert.ok(
    CORE_LEGACY.includes(
      `readDirPaths(appOutDir, name => name !== "LICENSES.chromium.html" && name !== "LICENSE.electron.txt" && ${SNAP_FILTER})`,
    ),
    'the mksquashfs appOutDir filter must exclude chrome-sandbox',
  );
});
