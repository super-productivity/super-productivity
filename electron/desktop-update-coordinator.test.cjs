const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { DesktopUpdateCoordinator } = require('./desktop-update-coordinator.ts');
const { getUpdateCapability } = require('./update-eligibility.ts');

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const drain = () => new Promise((resolve) => setImmediate(resolve));
const fixture = (overrides = {}) => {
  let now = Date.UTC(2026, 10, 30);
  const timers = new Set();
  const states = [];
  const saves = [];
  let fetches = 0;
  let downloads = 0;
  let downloadSignal;
  const { download = async () => {}, ...dependencies } = overrides;
  const coordinator = new DesktopUpdateCoordinator({
    capability: 'manual-download',
    currentVersion: '20.2.0',
    loadPreferences: async () => undefined,
    savePreferences: async (preferences) => {
      saves.push({ ...preferences });
    },
    fetchLatest: async () => {
      fetches++;
      return { tag_name: 'v20.3.0' };
    },
    download: async (signal, progress) => {
      downloads++;
      downloadSignal = signal;
      progress(50);
      await download(signal, progress);
    },
    onState: (state) => states.push(state),
    now: () => now,
    random: () => 0,
    schedule: (callback, delay) => {
      const timer = { callback, at: now + delay };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    ...dependencies,
  });
  return {
    coordinator,
    timers,
    states,
    saves,
    fetches: () => fetches,
    downloads: () => downloads,
    signal: () => downloadSignal,
    advance: async (ms) => {
      now += ms;
      for (const timer of [...timers]) {
        if (timer.at <= now) {
          timers.delete(timer);
          timer.callback();
        }
      }
      await drain();
    },
  };
};

for (const value of [undefined, null, {}, true, { isAutomaticCheckEnabled: 'true' }]) {
  test(`missing/malformed local preference ${JSON.stringify(value)} never schedules checks`, async () => {
    const f = fixture({ loadPreferences: async () => value });
    await Promise.all([f.coordinator.init(), f.coordinator.init()]);
    await f.advance(3 * 86400000);
    assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
    assert.equal(f.fetches(), 0);
    assert.equal(f.timers.size, 0);
  });
}

test('install admission stays unsafe through pending and failed preference saves until a retry persists', async () => {
  const gate = deferred();
  let fail = false;
  const f = fixture({
    savePreferences: async () => {
      await gate.promise;
      if (fail) throw new Error('synthetic save failure');
    },
  });
  await f.coordinator.init();
  assert.equal(f.coordinator.hasUnpersistedPreferences(), false);
  const enable = f.coordinator.setAutomaticChecks(true);
  assert.equal(f.coordinator.hasUnpersistedPreferences(), true);
  gate.resolve();
  await enable;
  assert.equal(f.coordinator.hasUnpersistedPreferences(), false);
  fail = true;
  await assert.rejects(f.coordinator.setAutomaticChecks(false));
  assert.equal(f.coordinator.hasUnpersistedPreferences(), true);
  fail = false;
  await f.coordinator.setAutomaticChecks(false);
  assert.equal(f.coordinator.hasUnpersistedPreferences(), false);
  f.coordinator.dispose();
});

test('an earlier enable save cannot clear a queued opt-out durability requirement', async () => {
  const first = deferred();
  const last = deferred();
  let saves = 0;
  const f = fixture({
    savePreferences: async () => {
      await (++saves === 1 ? first.promise : last.promise);
    },
  });
  await f.coordinator.init();
  const enable = f.coordinator.setAutomaticChecks(true);
  await drain();
  const disable = f.coordinator.setAutomaticChecks(false);
  first.resolve();
  await enable;
  assert.equal(f.coordinator.hasUnpersistedPreferences(), true);
  last.resolve();
  await disable;
  assert.equal(f.coordinator.hasUnpersistedPreferences(), false);
  f.coordinator.dispose();
});

test('one local opt-in starts one delayed schedule; opt-out cancels future checks', async () => {
  const f = fixture();
  await f.coordinator.init();
  await f.coordinator.setAutomaticChecks(true);
  assert.equal(f.fetches(), 0);
  assert.equal(f.timers.size, 1);
  await f.advance(60000);
  assert.equal(f.fetches(), 1);
  assert.equal(f.coordinator.getState().status, 'available');
  assert.equal(f.timers.size, 1);
  await f.coordinator.setAutomaticChecks(false);
  await f.advance(3 * 86400000);
  assert.equal(f.fetches(), 1);
  assert.equal(f.saves.at(-1).isAutomaticCheckEnabled, false);
});

test('manual checking bypasses consent but never grants it', async () => {
  const f = fixture();
  const result = await f.coordinator.check(true);
  assert.equal(result.status, 'available');
  assert.equal(result.isUserTriggered, true);
  assert.equal(f.fetches(), 1);
  assert.equal(result.isAutomaticCheckEnabled, false);
  assert.equal(f.timers.size, 0);
});

test('manual and scheduled requests share an in-flight request and foreground result', async () => {
  const pending = deferred();
  let fetches = 0;
  const f = fixture({
    loadPreferences: async () => ({ isAutomaticCheckEnabled: true }),
    fetchLatest: () => {
      fetches++;
      return pending.promise;
    },
  });
  await f.coordinator.init();
  const background = f.coordinator.check();
  await drain();
  const manual = f.coordinator.check(true);
  await drain();
  pending.resolve({ tag_name: 'v20.3.0' });
  const results = await Promise.all([background, manual]);
  assert.equal(fetches, 1);
  assert.ok(results.every((state) => state.isUserTriggered));
  assert.equal(f.coordinator.getState().resultId, 1);
});

test('revocation aborts background requests and suppresses late results', async () => {
  const pending = deferred();
  let signal;
  const f = fixture({
    loadPreferences: async () => ({ isAutomaticCheckEnabled: true }),
    fetchLatest: (input) => {
      signal = input;
      return pending.promise;
    },
  });
  const check = f.coordinator.check();
  await drain();
  await f.coordinator.setAutomaticChecks(false);
  assert.equal(signal.aborted, true);
  pending.resolve({ tag_name: 'v99.0.0' });
  await check;
  assert.equal(f.coordinator.getState().status, 'idle');
  assert.equal(
    f.states.some((state) => state.status === 'available'),
    false,
  );
  assert.equal(f.timers.size, 0);
});

test('revocation wins over delayed preference initialization and an enable save', async () => {
  const load = deferred();
  const save = deferred();
  let saveCalls = 0;
  const f = fixture({
    loadPreferences: () => load.promise,
    savePreferences: async () => {
      if (++saveCalls === 1) await save.promise;
    },
  });
  const initialize = f.coordinator.init();
  const enable = f.coordinator.setAutomaticChecks(true);
  await drain();
  const disable = f.coordinator.setAutomaticChecks(false);
  load.resolve({ isAutomaticCheckEnabled: true });
  await initialize;
  assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
  save.resolve();
  await Promise.all([enable, disable]);
  assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
  assert.equal(f.fetches(), 0);
  assert.equal(f.timers.size, 0);
});

test('failed enable persistence cannot schedule traffic', async () => {
  const f = fixture({
    savePreferences: async () => {
      throw new Error('disk unavailable');
    },
  });
  await assert.rejects(f.coordinator.setAutomaticChecks(true));
  await f.advance(86400000);
  assert.equal(f.fetches(), 0);
  assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
});

test('a restart respects the persisted last-attempt timestamp', async () => {
  const f = fixture({
    loadPreferences: async () => ({
      isAutomaticCheckEnabled: true,
      lastAttemptAt: Date.UTC(2026, 10, 30) - 3600000,
    }),
  });
  await f.coordinator.init();
  await f.advance(60000);
  assert.equal(f.fetches(), 0);
  await f.advance(23 * 3600000);
  assert.equal(f.fetches(), 1);
});

for (const release of [
  {},
  { tag_name: 'v99.0.0<script>' },
  { tag_name: 'v99.0.0-beta' },
  { tag_name: 'v99.0.0', draft: true },
  { tag_name: 'v99.0.0', prerelease: true },
  { tag_name: 'v99999999999999999999.0.0' },
]) {
  test(`rejects malformed or unpublished stable metadata ${JSON.stringify(release)}`, async () => {
    const f = fixture({ fetchLatest: async () => release });
    assert.equal((await f.coordinator.check(true)).status, 'error');
  });
}

test('network failure backs off even repeated manual checks', async () => {
  let attempts = 0;
  const f = fixture({
    fetchLatest: async () => {
      attempts++;
      throw new Error('offline');
    },
  });
  assert.equal((await f.coordinator.check(true)).status, 'error');
  await f.coordinator.check(true);
  assert.equal(attempts, 1);
  await f.advance(3600000);
  await f.coordinator.check(true);
  assert.equal(attempts, 2);
});

test('older and equal stable releases do not offer a downgrade', async () => {
  for (const tag_name of ['v20.2.0', 'v19.0.0']) {
    const f = fixture({ fetchLatest: async () => ({ tag_name }) });
    assert.equal((await f.coordinator.check(true)).status, 'upToDate');
  }
  const f = fixture({ currentVersion: '20.3.0-beta.1' });
  assert.equal((await f.coordinator.check(true)).status, 'available');
});

test('disposal cancels scheduled and in-flight work without publishing late state', async () => {
  const pending = deferred();
  const f = fixture({
    loadPreferences: async () => ({ isAutomaticCheckEnabled: true }),
    fetchLatest: () => pending.promise,
  });
  const check = f.coordinator.check();
  await drain();
  f.coordinator.dispose();
  const count = f.states.length;
  pending.resolve({ tag_name: 'v99.0.0' });
  await check;
  assert.equal(f.states.length, count);
  assert.equal(f.timers.size, 0);
});

for (const channel of ['win-store', 'mac-store', 'linux-snap', null]) {
  test(`excluded channel ${channel} ignores persisted consent and manual requests`, async () => {
    const f = fixture({
      capability: getUpdateCapability({
        channel,
        isPackaged: true,
        isDisabledByPolicy: false,
      }),
      loadPreferences: async () => ({ isAutomaticCheckEnabled: true }),
    });
    await f.coordinator.init();
    await f.coordinator.check(true);
    await f.advance(86400000);
    await assert.rejects(f.coordinator.setAutomaticChecks(true));
    assert.equal(f.fetches(), 0);
    assert.equal(f.timers.size, 0);
  });
}

for (const scope of [undefined, false, 'true']) {
  test(`old checks-only consent with scope ${scope} never becomes download consent`, async () => {
    const f = fixture({
      capability: 'self-install',
      loadPreferences: async () => ({
        isAutomaticCheckEnabled: true,
        isAutomaticDownloadEnabled: scope,
      }),
    });
    await f.coordinator.init();
    assert.equal(f.coordinator.getState().isAutomaticCheckEnabled, false);
    assert.equal(f.coordinator.getState().isAutomaticDownloadEnabled, false);
    assert.equal(f.timers.size, 0);
    assert.equal(f.downloads(), 0);
  });
}

test('fresh scoped consent schedules and downloads once, never installs', async () => {
  const f = fixture({ capability: 'self-install' });
  await f.coordinator.setAutomaticChecks(true, true);
  assert.equal(f.saves.at(-1).isAutomaticDownloadEnabled, true);
  assert.equal(f.fetches(), 0);
  [...f.timers][0].callback();
  await drain();
  assert.equal(f.downloads(), 1);
  assert.equal(f.coordinator.getState().status, 'ready');
  assert.equal(f.coordinator.getState().isAutomaticDownloadEnabled, true);
  await f.coordinator.check(true);
  assert.equal(f.fetches(), 1, 'ready candidate cannot be replaced under the installer');
});

test('manual check and download grant no background consent; install requires ready', async () => {
  const f = fixture({ capability: 'self-install' });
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
      capability: 'self-install',
      download: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    });
    await f.coordinator.check(true);
    const pending = f.coordinator.download();
    await drain();
    await f.coordinator.check(true);
    assert.equal(f.fetches(), 1);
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
    capability: 'self-install',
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

test('only verified direct installs gain self-install capability; other channels retain their owner', () => {
  const capability = (channel, options = {}) =>
    getUpdateCapability({
      channel,
      isPackaged: true,
      isDisabledByPolicy: false,
      ...options,
    });
  for (const channel of ['win-nsis', 'win-portable', 'mac-dmg', 'linux-appimage']) {
    assert.equal(capability(channel), 'manual-download');
  }
  assert.equal(capability('linux-flatpak'), 'package-manager');
  assert.equal(capability('linux-native'), 'package-manager');
  assert.equal(capability('mac-dmg', { isPackaged: false }), 'unavailable');
  assert.equal(capability('win-nsis', { isDisabledByPolicy: true }), 'disabled');
  for (const channel of ['win-nsis', 'mac-dmg']) {
    assert.equal(capability(channel, { hasInstallOwnership: true }), 'self-install');
    assert.equal(
      capability(channel, { hasInstallOwnership: true, isPackaged: false }),
      'unavailable',
    );
    assert.equal(
      capability(channel, { hasInstallOwnership: true, isDisabledByPolicy: true }),
      'disabled',
    );
  }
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
    assert.notEqual(capability(channel, { hasInstallOwnership: true }), 'self-install');
  }
});
