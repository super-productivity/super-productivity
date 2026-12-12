'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { load } = require('js-yaml');

const ROOT = join(__dirname, '..');
const config = load(readFileSync(join(ROOT, 'electron-builder.yaml'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const architectures = ['arm64', 'x64', 'universal'];

const target = (name) => {
  const entries = config.mac.target.filter((entry) => entry.target === name);
  assert.equal(entries.length, 1, `macOS must build one explicit ${name} target`);
  return entries[0];
};

test('macOS releases include updater ZIPs for every DMG architecture', () => {
  // A DMG-only feed already exists in v20.2.0 but MacUpdater requires a ZIP.
  // All three are necessary: an ARM64 DMG can filter out a universal-only ZIP
  // on Apple Silicon/Rosetta. Do not replace this with just a universal ZIP.
  assert.deepEqual(target('zip').arch, architectures);
  assert.deepEqual(target('dmg').arch, architectures);
});

test('adding updater ZIPs preserves existing manual DMG names and GitHub publishing', () => {
  assert.equal(config.artifactName, '${name}-${arch}.${ext}');
  assert.equal(pkg.name, 'superProductivity');
  assert.deepEqual(config.mac.publish, ['github']);
  assert.deepEqual(config.dmg.publish, ['github']);
  assert.equal(config.mac.notarize, true);
  assert.equal(config.dmg.sign, true);
  for (const extension of ['zip', 'dmg']) {
    const entry = target(extension);
    assert.equal(entry.artifactName, undefined, 'inherit the existing artifact naming');
    assert.equal(entry.publish, undefined, 'inherit macOS GitHub publishing');
  }
});
