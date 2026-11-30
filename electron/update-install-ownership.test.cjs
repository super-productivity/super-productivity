const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { promisify } = require('node:util');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
require('ts-node/register/transpile-only');
const modulePath = require.resolve('./update-install-ownership.ts');
const { UUID } = require('builder-util-runtime');

const fixture = async (t, options = {}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sp-update-ownership-'));
  await mkdir(path.join(root, 'Example.app'));
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({
      desktopUpdateBuild: Object.hasOwn(options, 'marker') ? options.marker : 1,
    }),
  );
  const calls = [];
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: options.platform ?? 'darwin' });
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (file, args) => {
    calls.push([file, args]);
    if (options.signatureFails) throw new Error('unsigned');
    return {
      stdout: args[1]?.startsWith('HKCU')
        ? (options.user ?? 'InstallLocation    REG_SZ    C:\\Apps\\Super Productivity')
        : (options.machine ?? ''),
      stderr: '',
    };
  };
  const original = Module._load;
  delete require.cache[modulePath];
  Module._load = function (request, parent, isMain) {
    if (parent?.filename === modulePath) {
      if (request === 'electron')
        return {
          app: {
            isPackaged: options.isPackaged ?? true,
            getAppPath: () => root,
            getPath: () =>
              options.exe ??
              (process.platform === 'win32'
                ? 'C:\\Apps\\Super Productivity\\superProductivity.exe'
                : path.join(root, 'Example.app/Contents/MacOS/example')),
            isInApplicationsFolder: () => options.inApplications ?? true,
          },
        };
      if (request === 'node:child_process') return { execFile: fakeExec };
    }
    return original.call(this, request, parent, isMain);
  };
  let api;
  try {
    api = require(modulePath);
  } finally {
    Module._load = original;
  }
  t.after(async () => {
    Object.defineProperty(process, 'platform', { value: platform });
    delete require.cache[modulePath];
    await rm(root, { recursive: true, force: true });
  });
  return { ...api, calls };
};

test('NSIS identity remains the existing builder-derived GUID (no reinstall identity migration)', async (t) => {
  const f = await fixture(t);
  assert.equal(
    f.NSIS_INSTALL_KEY,
    `Software\\${UUID.v5('superProductivity', UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3'))}`,
  );
  assert.equal(
    f.registryInstallMatches(
      'InstallLocation REG_SZ c:\\apps\\Super Productivity\\',
      'C:\\Apps\\Super Productivity\\app.exe',
    ),
    true,
  );
  assert.equal(
    f.registryInstallMatches('InstallLocation REG_SZ C:\\Elsewhere', 'C:\\Apps\\app.exe'),
    false,
  );
});

for (const marker of [0, false, '1', {}, null]) {
  test(`unapproved build marker ${JSON.stringify(marker)} never enables installation`, async (t) => {
    const f = await fixture(t, { marker });
    assert.equal(await f.hasDesktopInstallOwnership('mac-dmg'), false);
    assert.equal(f.calls.length, 0);
  });
}

for (const options of [
  { isPackaged: false },
  { inApplications: false },
  { signatureFails: true },
  { exe: '/Volumes/Disk/Example.app/Contents/MacOS/app' },
  { exe: '/private/var/AppTranslocation/id/Example.app/Contents/MacOS/app' },
]) {
  test(`macOS rejects unsupported install ${JSON.stringify(options)}`, async (t) => {
    const f = await fixture(t, options);
    assert.equal(await f.hasDesktopInstallOwnership('mac-dmg'), false);
  });
}

test('approved writable direct macOS app requires a successful local signature check', async (t) => {
  const f = await fixture(t);
  assert.equal(await f.hasDesktopInstallOwnership('mac-dmg'), true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0], '/usr/bin/codesign');
});

for (const options of [
  { user: '' },
  { user: 'InstallLocation REG_SZ C:\\Elsewhere' },
  { machine: 'InstallLocation REG_SZ C:\\Apps\\Super Productivity' },
]) {
  test(`Windows refuses missing/mismatched/per-machine ownership ${JSON.stringify(options)}`, async (t) => {
    const f = await fixture(t, { platform: 'win32', ...options });
    assert.equal(await f.hasDesktopInstallOwnership('win-nsis'), false);
  });
}

test('Windows accepts only matching per-user NSIS registration', async (t) => {
  const f = await fixture(t, { platform: 'win32' });
  assert.equal(await f.hasDesktopInstallOwnership('win-nsis'), true);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(([, args]) => args.includes('/reg:64')));
});

for (const channel of [
  'win-portable',
  'win-store',
  'mac-store',
  'linux-appimage',
  'linux-snap',
  'linux-flatpak',
  'linux-native',
  null,
]) {
  test(`no install ownership probe for excluded ${channel}`, async (t) => {
    const f = await fixture(t);
    assert.equal(await f.hasDesktopInstallOwnership(channel), false);
    assert.equal(f.calls.length, 0);
  });
}
