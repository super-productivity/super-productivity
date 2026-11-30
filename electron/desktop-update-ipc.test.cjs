const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
require('ts-node/register/transpile-only');
const { IPC } = require('./shared-with-frontend/ipc-events.const.ts');
const modulePath = require.resolve('./desktop-update-ipc.ts');

const fixture = (t, options = {}) => {
  const handlers = new Map();
  const listeners = new Map();
  const sent = [];
  const fetches = [];
  const saves = [];
  let loads = 0;
  const app = new EventEmitter();
  app.isPackaged = true;
  app.getVersion = () => '20.2.0';
  app.whenReady = () => options.ready ?? Promise.resolve();
  const mainFrame = {};
  const webContents = { mainFrame, send: (...args) => sent.push(args) };
  const win = { isDestroyed: () => false, webContents };
  const trusted = { sender: webContents, senderFrame: mainFrame };
  const original = Module._load;
  const previousPolicy = process.env.SP_DISABLE_UPDATES;
  if (options.disabled) process.env.SP_DISABLE_UPDATES = '1';
  else delete process.env.SP_DISABLE_UPDATES;
  delete require.cache[modulePath];
  Module._load = function (request, parent, isMain) {
    if (parent?.filename === modulePath) {
      if (request === 'electron')
        return {
          app,
          ipcMain: {
            on: (channel, callback) => listeners.set(channel, callback),
            handle: (channel, callback) => {
              assert.equal(handlers.has(channel), false);
              handlers.set(channel, callback);
            },
          },
          net: {
            fetch: async (...args) => {
              fetches.push(args);
              return Response.json({ tag_name: 'v20.3.0' });
            },
          },
        };
      if (request === './update-install-ownership')
        return { hasDesktopInstallOwnership: async () => false };
      if (request === './main-window') return { getWin: () => win };
      if (request === './simple-store')
        return {
          loadSimpleStoreAll: async () => {
            loads++;
            return options.stored ?? {};
          },
          saveSimpleStore: async (...args) => {
            if (options.saveFails) throw new Error('/private/userData/secret-path');
            saves.push(args);
          },
        };
      if (request === './shared-with-frontend/get-dist-channel')
        return { getDistChannel: () => options.channel ?? 'win-nsis' };
    }
    return original.call(this, request, parent, isMain);
  };
  const { initDesktopUpdateIpc } = require(modulePath);
  try {
    initDesktopUpdateIpc();
    initDesktopUpdateIpc();
  } finally {
    Module._load = original;
  }
  t.after(() => {
    app.emit('will-quit');
    if (previousPolicy === undefined) delete process.env.SP_DISABLE_UPDATES;
    else process.env.SP_DISABLE_UPDATES = previousPolicy;
    delete require.cache[modulePath];
  });
  return {
    handlers,
    listeners,
    sent,
    fetches,
    saves,
    loads: () => loads,
    invoke: (channel, ...args) => handlers.get(channel)(trusted, ...args),
    trusted,
  };
};

test('main-owned startup loads only local preferences and sends no pre-consent requests', async (t) => {
  const f = fixture(t, { stored: { main: { misc: { isCheckForUpdates: true } } } });
  const state = await f.invoke(IPC.DESKTOP_UPDATE_GET_STATE);
  assert.equal(state.isAutomaticCheckEnabled, false);
  assert.equal(state.capability, 'manual-download');
  assert.equal(f.loads(), 1);
  assert.equal(f.fetches.length, 0);
  assert.equal(f.handlers.size, 6, 'initialization must be idempotent');
});

test('waits for ready before reading preferences from the final userData location', async (t) => {
  let ready;
  const f = fixture(t, {
    ready: new Promise((resolve) => {
      ready = resolve;
    }),
  });
  const state = f.invoke(IPC.DESKTOP_UPDATE_GET_STATE);
  await Promise.resolve();
  assert.equal(f.loads(), 0);
  ready();
  await state;
  assert.equal(f.loads(), 1);
});

test('rejects other windows, subframes and caller-supplied update arguments', async (t) => {
  const f = fixture(t);
  for (const channel of [
    IPC.DESKTOP_UPDATE_GET_STATE,
    IPC.DESKTOP_UPDATE_CHECK,
    IPC.DESKTOP_UPDATE_SET_AUTOMATIC,
    IPC.DESKTOP_UPDATE_DOWNLOAD,
    IPC.DESKTOP_UPDATE_CANCEL,
    IPC.DESKTOP_UPDATE_INSTALL,
  ]) {
    await assert.rejects(
      f.handlers.get(channel)({ sender: {}, senderFrame: {} }, true),
      /UPDATES_UNAUTHORIZED/,
    );
    await assert.rejects(
      f.handlers.get(channel)({ sender: f.trusted.sender, senderFrame: {} }, true),
      /UPDATES_UNAUTHORIZED/,
    );
  }
  await assert.rejects(
    f.invoke(IPC.DESKTOP_UPDATE_CHECK, 'https://attacker.invalid/feed'),
    /UPDATES_INVALID_INPUT/,
  );
  await assert.rejects(
    f.invoke(IPC.DESKTOP_UPDATE_SET_AUTOMATIC, 'true'),
    /UPDATES_INVALID_INPUT/,
  );
  await assert.rejects(
    f.invoke(IPC.DESKTOP_UPDATE_SET_AUTOMATIC, true, {}),
    /UPDATES_INVALID_INPUT/,
  );
  for (const channel of [
    IPC.DESKTOP_UPDATE_DOWNLOAD,
    IPC.DESKTOP_UPDATE_INSTALL,
    IPC.DESKTOP_UPDATE_CANCEL,
  ]) {
    await assert.rejects(
      f.invoke(channel, '/tmp/untrusted-installer'),
      /UPDATES_INVALID_INPUT/,
    );
  }
  for (const channel of [
    IPC.DESKTOP_UPDATE_COMMIT,
    IPC.DESKTOP_UPDATE_PREPARATION_FAILED,
  ]) {
    const foreign = { sender: {}, senderFrame: {}, returnValue: undefined };
    f.listeners.get(channel)(foreign, 'stolen-attempt-token');
    if (channel === IPC.DESKTOP_UPDATE_COMMIT) assert.equal(foreign.returnValue, false);
  }
  assert.equal(f.fetches.length, 0);
  assert.equal(f.saves.length, 0);
});

test('manual checking uses only the fixed public endpoint without cookies or identifiers', async (t) => {
  const f = fixture(t);
  const result = await f.invoke(IPC.DESKTOP_UPDATE_CHECK);
  assert.equal(result.status, 'available');
  assert.equal(result.isAutomaticCheckEnabled, false);
  assert.equal(f.fetches.length, 1);
  const [url, options] = f.fetches[0];
  assert.equal(
    url,
    'https://api.github.com/repos/super-productivity/super-productivity/releases/latest',
  );
  assert.deepEqual(options.headers, { Accept: 'application/vnd.github+json' });
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  assert.equal(f.saves[0][0], 'desktopUpdates');
});

test('policy-disabled and store builds never request releases even with saved consent', async (t) => {
  for (const options of [{ disabled: true }, { channel: 'mac-store' }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const f = fixture(t, {
        ...options,
        stored: { desktopUpdates: { isAutomaticCheckEnabled: true } },
      });
      const result = await f.invoke(IPC.DESKTOP_UPDATE_CHECK);
      assert.equal(result.isAutomaticCheckEnabled, false);
      assert.equal(f.fetches.length, 0);
    });
  }
});

test('preference failures return bounded errors, not private filesystem paths', async (t) => {
  const f = fixture(t, { saveFails: true });
  await assert.rejects(f.invoke(IPC.DESKTOP_UPDATE_SET_AUTOMATIC, true), {
    message: 'UPDATE_PREFERENCE_SAVE_FAILED',
  });
  const state = await f.invoke(IPC.DESKTOP_UPDATE_GET_STATE);
  assert.equal(state.isAutomaticCheckEnabled, false);
  assert.equal(f.fetches.length, 0);
});
