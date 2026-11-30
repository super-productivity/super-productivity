const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, writeFile, readFile, rm, mkdir, chmod } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');
const vm = require('node:vm');
const {
  verifyDesktopUpdateRelease,
  WINDOWS_PUBLISHER,
} = require('./verify-desktop-update-release');

const fixture = async (t, platform = 'windows') => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sp-update-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const names =
    platform === 'windows'
      ? ['Super-Productivity-Setup.exe']
      : [
          'superProductivity-x64.zip',
          'superProductivity-arm64.zip',
          'superProductivity-universal.zip',
          'superProductivity-arm64.dmg',
          'superProductivity-x64.dmg',
          'superProductivity-universal.dmg',
        ];
  const files = [];
  for (const name of names) {
    const bytes = Buffer.from(`synthetic fixture for ${name}, never execute`);
    await writeFile(path.join(directory, name), bytes);
    const entry = {
      url: name,
      sha512: createHash('sha512').update(bytes).digest('base64'),
      size: bytes.length,
    };
    if (platform === 'windows') {
      await writeFile(path.join(directory, `${name}.blockmap`), 'synthetic blockmap');
      entry.blockMapSize = Buffer.byteLength('synthetic blockmap');
    }
    files.push(entry);
  }
  const feed = { version: '20.3.0', files, path: files[0].url, sha512: files[0].sha512 };
  const save = () =>
    writeFile(
      path.join(directory, platform === 'windows' ? 'latest.yml' : 'latest-mac.yml'),
      yaml.dump(feed),
    );
  await save();
  const verified = [];
  const verify = (overrides = {}) =>
    verifyDesktopUpdateRelease({
      directory,
      platform,
      expectedVersion: '20.3.0',
      verifyAsset: async (file) => {
        verified.push(file);
        return true;
      },
      ...overrides,
    });
  return { directory, feed, save, verify, verified };
};

test('final signed Windows bytes, legacy hash and blockmap size form one contract', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.verify(), { version: '20.3.0', artifacts: 1 });
  assert.equal(f.verified.length, 1);
});

test('Intel and ARM64/Rosetta selection uses the actual pinned MacUpdater rules', async (t) => {
  const f = await fixture(t, 'mac');
  assert.equal((await f.verify()).artifacts, 6);
  assert.equal(f.verified.length, 6);
});

for (const arch of ['arm64', 'x64', 'universal']) {
  for (const extension of ['zip', 'dmg']) {
    test(`missing ${arch} ${extension} from feed blocks immutable publication`, async (t) => {
      const f = await fixture(t, 'mac');
      const missing = `superProductivity-${arch}.${extension}`;
      f.feed.files = f.feed.files.filter((file) => file.url !== missing);
      f.feed.path = f.feed.files[0].url;
      f.feed.sha512 = f.feed.files[0].sha512;
      await f.save();
      await assert.rejects(f.verify(), /Missing required macOS artifact/);
    });
  }
}

test('universal ZIP plus an ARM64 DMG is NOT a complete Apple Silicon feed', async (t) => {
  const f = await fixture(t, 'mac');
  f.feed.files = f.feed.files.filter(
    (file) => !file.url.endsWith('-x64.zip') && !file.url.endsWith('-arm64.zip'),
  );
  f.feed.path = f.feed.files[0].url;
  f.feed.sha512 = f.feed.files[0].sha512;
  await f.save();
  const { MacUpdater } = require('electron-updater/out/MacUpdater');
  const { findFile } = require('electron-updater/out/providers/Provider');
  const candidates = f.feed.files.map((info) => ({
    url: new URL(info.url, 'https://unused.invalid/'),
    info,
  }));
  assert.equal(
    findFile(MacUpdater.filterFilesForArch(candidates, true), 'zip', ['pkg', 'dmg']),
    undefined,
  );
  await assert.rejects(f.verify(), /Missing required macOS artifact/);
});

for (const mutate of [
  (feed) => {
    feed.version = '20.2.0';
  },
  (feed) => {
    feed.stagingPercentage = 50;
  },
  (feed) => {
    feed.packages = {};
  },
  (feed) => {
    feed.files[0].sha512 = 'old unsigned hash';
  },
  (feed) => {
    feed.files[0].size++;
  },
  (feed) => {
    feed.files[0].blockMapSize++;
  },
  (feed) => {
    feed.files[0].url = 'https://attacker.invalid/setup.exe';
  },
  (feed) => {
    feed.files[0].url = '../setup.exe';
  },
  (feed) => {
    feed.files.push({ ...feed.files[0] });
  },
  (feed) => {
    feed.sha512 = 'old unsigned hash';
  },
  (feed) => {
    feed.path = 'missing.exe';
  },
]) {
  test(`rejects malformed/stale update metadata: ${mutate.toString()}`, async (t) => {
    const f = await fixture(t);
    mutate(f.feed);
    await f.save();
    await assert.rejects(f.verify());
  });
}

test('post-metadata file mutation is detected before checking OS signatures', async (t) => {
  const f = await fixture(t);
  await writeFile(
    path.join(f.directory, f.feed.path),
    'different signed or unsigned bytes',
  );
  await assert.rejects(f.verify(), /hash\/size mismatch/);
  assert.equal(f.verified.length, 0);
});

for (const platform of ['windows', 'mac']) {
  test(`missing referenced ${platform} artifact blocks publication`, async (t) => {
    const f = await fixture(t, platform);
    await rm(path.join(f.directory, f.feed.path));
    await assert.rejects(f.verify(), /ENOENT/);
    assert.equal(f.verified.length, 0);
  });
}

test('missing Windows blockmap blocks publication', async (t) => {
  const f = await fixture(t);
  await rm(path.join(f.directory, `${f.feed.path}.blockmap`));
  await assert.rejects(f.verify(), /ENOENT/);
  assert.equal(f.verified.length, 0);
});

test('valid hashes do not excuse invalid signature or unexpected publisher', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.verify({ verifyAsset: async () => false }), /OS signature/);
  await assert.rejects(
    f.verify({
      verifyAsset: async () => {
        throw new Error('Unexpected publisher');
      },
    }),
    /Unexpected publisher/,
  );
});

test('portable executables are checked too, but never added to the update feed', async (t) => {
  const f = await fixture(t);
  await writeFile(path.join(f.directory, 'superProductivity.exe'), 'synthetic portable');
  const result = await f.verify();
  assert.equal(result.artifacts, 1);
  assert.equal(f.verified.length, 2);
});

test('packaging pins the publisher and leaves self-install unapproved until signed acceptance', async () => {
  const config = yaml.load(
    await readFile(path.join(__dirname, '../electron-builder.yaml'), 'utf8'),
  );
  assert.equal(config.win.signtoolOptions.publisherName, WINDOWS_PUBLISHER);
  assert.equal(config.win.verifyUpdateCodeSignature, true);
  assert.equal(config.nsis.packElevateHelper, false);
  assert.equal(config.extraMetadata.desktopUpdateBuild, 0);
  assert.deepEqual(config.mac.target.find((target) => target.target === 'zip').arch, [
    'arm64',
    'x64',
    'universal',
  ]);
});

test('CLI has no unsigned verification escape hatch', async (t) => {
  const f = await fixture(t);
  const result = spawnSync(
    process.execPath,
    [
      path.join(__dirname, 'verify-desktop-update-release.js'),
      'windows',
      f.directory,
      'v20.3.0',
      '--skip-signatures',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    process.platform === 'win32' ? /signature/i : /requires Windows/,
  );
});

// Run the actual CLI and filesystem/metadata path with only OS executables
// substituted. electron-builder signs DMGs but staples their contained apps,
// not the outer image. This is command-contract coverage, not OS trust proof.
for (const invalidDmgAppVersion of [false, true]) {
  test(`macOS CLI verifies signed DMGs with stapled inner apps (invalid app: ${invalidDmgAppVersion})`, async (t) => {
    const f = await fixture(t, 'mac');
    const calls = [];
    const mounts = new Set();
    const execute = async (file, args) => {
      calls.push([file, ...args]);
      if (file === '/usr/bin/codesign') {
        return { stdout: '', stderr: 'TeamIdentifier=AAAAAAAAAA\n' };
      }
      if (file === '/usr/bin/xcrun') {
        if (args.at(-1).endsWith('.dmg')) throw new Error('DMG has no stapled ticket');
      } else if (file === '/usr/bin/ditto') {
        await mkdir(path.join(args.at(-1), 'Super Productivity.app'));
      } else if (file === '/usr/bin/hdiutil') {
        if (args[0] === 'attach') {
          assert.ok(args.includes('-readonly'));
          assert.ok(args.includes('-nobrowse'));
          const directory = args[args.indexOf('-mountpoint') + 1];
          mounts.add(directory);
          await mkdir(path.join(directory, 'Super Productivity.app'));
        } else {
          await rm(path.join(args[1], 'Super Productivity.app'), { recursive: true });
          mounts.delete(args[1]);
        }
      } else if (file === '/usr/libexec/PlistBuddy') {
        const values = {
          CFBundleIdentifier: 'com.super-productivity.app',
          CFBundleShortVersionString:
            invalidDmgAppVersion &&
            [...mounts].some((directory) => args.at(-1).startsWith(directory))
              ? '20.2.0'
              : '20.3.0',
          CFBundleExecutable: 'Super Productivity',
        };
        return { stdout: values[args[1].replace('Print :', '')], stderr: '' };
      } else if (file === '/usr/bin/lipo') {
        return { stdout: 'x86_64 arm64', stderr: '' };
      } else if (file !== '/usr/sbin/spctl') {
        throw new Error(`Unexpected OS command: ${file}`);
      }
      return { stdout: '', stderr: '' };
    };
    const execFile = () => {};
    execFile[require('node:util').promisify.custom] = execute;
    const entry = { exports: {} };
    const requireFixture = (name) =>
      name === 'node:child_process' ? { execFile } : require(name);
    requireFixture.main = entry;
    const processFixture = {
      platform: 'darwin',
      env: { APPLE_TEAM_ID: 'AAAAAAAAAA' },
      argv: ['node', 'verify-desktop-update-release.js', 'mac', f.directory, 'v20.3.0'],
    };
    const source = await readFile(
      path.join(__dirname, 'verify-desktop-update-release.js'),
      'utf8',
    );
    const result = await new Promise((resolve) => {
      vm.runInNewContext(source, {
        require: requireFixture,
        module: entry,
        exports: entry.exports,
        process: processFixture,
        URL,
        console: {
          log: (message) => resolve({ ok: true, message }),
          error: (message) => resolve({ ok: false, message }),
        },
      });
    });
    assert.equal(result.ok, !invalidDmgAppVersion, result.message);
    assert.equal(mounts.size, 0, 'every image must be detached even on app rejection');
    if (invalidDmgAppVersion) assert.match(result.message, /app version/);
    else {
      assert.equal(
        calls.filter(
          ([file, ...args]) => file === '/usr/bin/hdiutil' && args[0] === 'attach',
        ).length,
        3,
      );
      assert.equal(calls.filter(([file]) => file === '/usr/sbin/spctl').length, 6);
      assert.equal(calls.filter(([file]) => file === '/usr/bin/xcrun').length, 6);
    }
  });
}

// The workflow owns the remote release lookup. Exercise its shell gate with a
// local gh stub: no real GitHub request, credentials, tag or CI dispatch.
for (const mode of ['draft', 'missing', 'published', 'permission-error']) {
  test(`publication gate handles ${mode} without overwriting a published release`, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'sp-release-draft-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const workflow = yaml.load(
      await readFile(path.join(__dirname, '../.github/workflows/build.yml'), 'utf8'),
    );
    const step = workflow.jobs['create-release'].steps.find(
      (item) => item.name === 'Refuse to overwrite a published release',
    );
    assert.ok(step, 'draft gate must run before release creation/upload jobs');
    assert.ok(
      workflow.jobs['create-release'].steps.indexOf(step) <
        workflow.jobs['create-release'].steps.findIndex(
          (item) => item.name === 'Create Draft Release',
        ),
    );
    await mkdir(path.join(directory, 'bin'));
    const behavior =
      mode === 'draft'
        ? 'echo true'
        : mode === 'published'
          ? 'echo false'
          : `echo 'gh: ${mode === 'missing' ? 'Not Found (HTTP 404)' : 'Forbidden (HTTP 403)'}' >&2; exit 1`;
    const command = path.join(directory, 'bin/gh');
    await writeFile(command, `#!/bin/sh\n${behavior}\n`);
    await chmod(command, 0o755);
    const result = spawnSync('bash', ['-eu', '-c', step.run], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}`,
        RUNNER_TEMP: directory,
        GITHUB_REPOSITORY: 'example/project',
        GITHUB_REF_NAME: 'v20.3.0',
      },
    });
    assert.equal(
      result.status,
      ['draft', 'missing'].includes(mode) ? 0 : 1,
      result.stderr,
    );
  });
}
