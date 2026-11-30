const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { DesktopUpdateCoordinator } = require('./desktop-update-coordinator.ts');
const { getUpdateCapability } = require('./update-eligibility.ts');
const fixture = (options = {}) => {
  const timers = new Set();
  const saves = [];
  let checks = 0;
  let downloads = 0;
  let signal;
  const coordinator = new DesktopUpdateCoordinator({
    capability: 'self-install',
    currentVersion: '20.2.0',
    loadPreferences: async () => options.stored,
    savePreferences: async (value) => saves.push(value),
    fetchLatest: async () => {
      checks++;
      return { tag_name: 'v20.3.0' };
    },
    download: async (s, progress) => {
      downloads++;
      signal = s;
      progress(50);
      await options.download?.();
    },
    onState: () => {},
    now: () => 1796000000000,
    random: () => 0,
    schedule: (callback, delay) => {
      const timer = { callback, delay };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    ...options.deps,
  });
  return {
    coordinator,
    saves,
    timers,
    checks: () => checks,
    downloads: () => downloads,
    signal: () => signal,
  };
};
const drain = () => new Promise((resolve) => setImmediate(resolve));

for (const scope of [undefined, false, 'true']) {
  test(`old checks-only consent with scope ${scope} never becomes download consent`, async () => {
    const f = fixture({
      stored: { isAutomaticCheckEnabled: true, isAutomaticDownloadEnabled: scope },
    });
    await f.coordinator.init();
    assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
    assert.equal(f.coordinator.getState().isAutomaticDownloadEnabled, false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.downloads(), 0);
  });
}

test('fresh scoped consent schedules and downloads once, never installs', async () => {
  const f = fixture();
  await f.coordinator.setAutomaticChecks(true, true);
  assert.equal(f.saves.at(-1).isAutomaticDownloadEnabled, true);
  assert.equal(f.checks(), 0);
  [...f.timers][0].callback();
  await drain();
  assert.equal(f.downloads(), 1);
  assert.equal(f.coordinator.getState().status, 'ready');
  assert.equal(f.coordinator.getState().isAutomaticDownloadEnabled, true);
  await f.coordinator.check(true);
  assert.equal(f.checks(), 1, 'ready candidate cannot be replaced under the installer');
});

test('manual check and download grant no background consent; install requires ready', async () => {
  const f = fixture();
  assert.equal(f.coordinator.beginInstall(), false);
  await f.coordinator.check(true);
  assert.equal(f.coordinator.beginInstall(), false);
  await f.coordinator.download();
  assert.equal(f.downloads(), 1);
  assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
  assert.equal(f.coordinator.getState().isAutomaticDownloadEnabled, false);
  assert.equal(f.coordinator.beginInstall(), true);
  assert.equal(f.coordinator.beginInstall(), false);
  assert.equal(f.coordinator.getState().status, 'preparingInstall');
  f.coordinator.setInstallStatus('nativeHandoffPending');
  f.coordinator.setInstallStatus('nativeHandoffUncertain');
  assert.equal(f.coordinator.getState().status, 'nativeHandoffUncertain');
});

for (const cancel of ['cancel', 'opt-out', 'dispose']) {
  test(`${cancel} cancels an in-flight download and suppresses late readiness`, async () => {
    let complete;
    const f = fixture({
      download: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    });
    await f.coordinator.check(true);
    const pending = f.coordinator.download();
    await drain();
    await f.coordinator.check(true);
    assert.equal(f.checks(), 1);
    assert.equal(f.coordinator.getState().status, 'downloading');
    if (cancel === 'cancel') f.coordinator.cancelDownload();
    else if (cancel === 'opt-out') await f.coordinator.setAutomaticChecks(false);
    else f.coordinator.dispose();
    assert.equal(f.signal().aborted, true);
    complete();
    await pending;
    assert.notEqual(f.coordinator.getState().status, 'ready');
    assert.equal(f.coordinator.beginInstall(), false);
  });
}

test('download failure leaves manual recovery possible without arming installation', async () => {
  const f = fixture({
    download: async () => {
      throw new Error('signature mismatch with private/path');
    },
  });
  await f.coordinator.check(true);
  await f.coordinator.download();
  assert.equal(f.coordinator.getState().status, 'error');
  assert.equal(f.coordinator.beginInstall(), false);
  assert.equal(JSON.stringify(f.coordinator.getState()).includes('private/path'), false);
});

test('only verified direct installers get self-install capability', () => {
  const capability = (channel, extra = {}) =>
    getUpdateCapability({
      channel,
      isPackaged: true,
      isDisabledByPolicy: false,
      hasInstallOwnership: true,
      ...extra,
    });
  for (const channel of ['win-nsis', 'mac-dmg'])
    assert.equal(capability(channel), 'self-install');
  for (const channel of [
    'win-portable',
    'win-store',
    'mac-store',
    'linux-appimage',
    'linux-snap',
    'linux-flatpak',
    'linux-native',
    null,
  ])
    assert.notEqual(capability(channel), 'self-install');
  assert.equal(capability('win-nsis', { isDisabledByPolicy: true }), 'disabled');
  assert.equal(capability('mac-dmg', { isPackaged: false }), 'unavailable');
});
