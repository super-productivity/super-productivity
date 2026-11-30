const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, symlink, rm } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const asar = require('@electron/asar');

for (const missing of [false, true]) {
  test(`ASAR verifier ${missing ? 'rejects missing' : 'accepts present'} relative modules under symlinked temp directories`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'sp-asar-check-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'app');
    const realTemp = path.join(root, 'real-temp');
    const linkedTemp = path.join(root, 'linked-temp');
    await mkdir(path.join(source, 'electron'), { recursive: true });
    await mkdir(realTemp);
    await symlink(
      realTemp,
      linkedTemp,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await writeFile(path.join(source, 'electron/main.js'), "require('./helper');\n");
    if (!missing)
      await writeFile(path.join(source, 'electron/helper.js'), 'module.exports = 42;\n');
    const archive = path.join(root, 'app.asar');
    await asar.createPackage(source, archive);
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, 'verify-electron-requires.js'), archive],
      {
        encoding: 'utf8',
        env: { ...process.env, TMPDIR: linkedTemp, TMP: linkedTemp, TEMP: linkedTemp },
      },
    );
    assert.equal(result.status, missing ? 1 : 0, result.stderr);
    if (missing) assert.match(result.stderr, /cannot resolve/);
    else assert.match(result.stdout, /Verified|verified|OK/);
  });
}
