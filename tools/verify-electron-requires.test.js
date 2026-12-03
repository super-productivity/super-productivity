const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, symlink, rm } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const asar = require('@electron/asar');

for (const scenario of [
  'complete',
  'missing-direct',
  'missing-transitive',
  'optional',
  'cycle',
  'host-escape',
]) {
  test(`ASAR verifier audits required package closure: ${scenario}`, async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'sp-asar-deps-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'app');
    await mkdir(path.join(source, 'electron'), { recursive: true });
    await writeFile(
      path.join(source, 'electron/main.js'),
      "require('electron'); require('node:fs'); require('native-parent');\n",
    );
    const addPackage = async (
      directory,
      name,
      dependencies = {},
      optionalDependencies = {},
    ) => {
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, 'package.json'),
        JSON.stringify({
          name,
          version: '1.0.0',
          main: 'index.js',
          dependencies,
          optionalDependencies,
        }),
      );
      await writeFile(path.join(directory, 'index.js'), 'module.exports = {};\n');
    };
    if (scenario !== 'missing-direct') {
      await addPackage(
        path.join(source, 'node_modules/native-parent'),
        'native-parent',
        {
          'native-child': '1.0.0',
          ...(scenario === 'optional' ? { 'absent-optional': '1.0.0' } : {}),
        },
        scenario === 'optional' ? { 'absent-optional': '1.0.0' } : {},
      );
    }
    if (!['missing-direct', 'missing-transitive', 'host-escape'].includes(scenario)) {
      await addPackage(
        path.join(source, 'node_modules/native-child'),
        'native-child',
        scenario === 'cycle' ? { 'native-parent': '1.0.0' } : {},
      );
    }
    const hostModules = path.join(root, 'host-node_modules');
    if (scenario === 'host-escape')
      await addPackage(path.join(hostModules, 'native-child'), 'native-child');
    const archive = path.join(root, 'app.asar');
    await asar.createPackage(source, archive);
    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, 'verify-electron-requires.js'), archive],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...(scenario === 'host-escape' ? { NODE_PATH: hostModules } : {}),
        },
      },
    );
    const fails = ['missing-direct', 'missing-transitive', 'host-escape'].includes(
      scenario,
    );
    assert.equal(result.status, fails ? 1 : 0, result.stderr);
    if (scenario === 'missing-direct')
      assert.match(result.stderr, /cannot resolve.*native-parent/);
    if (scenario === 'missing-transitive')
      assert.match(result.stderr, /native-parent.*native-child/);
    if (scenario === 'host-escape') assert.match(result.stderr, /host path/);
  });
}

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
