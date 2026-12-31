const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

require('ts-node/register/transpile-only');

const { UUID } = require('builder-util-runtime');
const { IPC } = require('./shared-with-frontend/ipc-events.const.ts');

const SETUP = Buffer.from('signed installer');
const GENUINE = {
  status: 'Valid',
  signer: 'CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US',
  product: 'Super Productivity',
  productVersion: '20.5.0',
};

let tmp;
let handlers;
let appEvents;
let ipcMain;
let state;

const originalLoad = Module._load;

const release = (over = {}) => ({
  tag_name: 'v20.5.0',
  assets: [
    {
      name: 'Super-Productivity-Setup.exe',
      size: SETUP.length,
      digest: `sha256:${createHash('sha256').update(SETUP).digest('hex')}`,
    },
  ],
  ...over,
});

const load = () => {
  const modulePath = require.resolve('./self-update.ts');
  delete require.cache[modulePath];
  const loaded = require(modulePath);
  loaded.initSelfUpdate();
  return loaded;
};

test.beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-self-update-'));
  fs.mkdirSync(path.join(tmp, 'install'));
  handlers = new Map();
  appEvents = new EventEmitter();
  ipcMain = new EventEmitter();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  state = {
    channel: 'win-nsis',
    registered: 'True',
    signature: GENUINE,
    release: release(),
    body: SETUP,
    requests: [],
    progress: [],
    closeRequests: 0,
    spawned: [],
  };
  const mocks = {
    electron: {
      app: Object.assign(appEvents, {
        isPackaged: true,
        getVersion: () => '20.4.0',
        getPath: (name) =>
          name === 'exe'
            ? path.join(tmp, 'install', 'Super Productivity.exe')
            : path.join(tmp, name),
      }),
      ipcMain,
      net: {
        fetch: async (url, init) => {
          state.requests.push({ url, init });
          return url.startsWith('https://api.github.com/')
            ? Response.json(state.release)
            : new Response(state.body);
        },
      },
    },
    'electron-log/main': { log: () => {}, warn: () => {} },
    './main-window': {
      closeWinAndQuit: () => state.closeRequests++,
      getWin: () => ({
        webContents: { send: (_channel, percent) => state.progress.push(percent) },
      }),
    },
    './various-shared': { quitApp: () => {} },
    './shared-with-frontend/get-dist-channel': { getDistChannel: () => state.channel },
    'node:child_process': {
      execFile: (_file, _args, { env }, callback) =>
        callback(null, {
          stdout: env.SP_SETUP_PATH
            ? JSON.stringify(state.signature)
            : `${state.registered}\r\n`,
        }),
      spawn: (file, args, options) => {
        state.spawned.push({ file, args, options });
        return Object.assign(new EventEmitter(), { unref: () => {} });
      },
    },
  };
  Module._load = function (request, ...rest) {
    return mocks[request] ?? originalLoad.call(this, request, ...rest);
  };
});

test.afterEach(() => {
  Module._load = originalLoad;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const download = () => handlers.get(IPC.SELF_UPDATE_DOWNLOAD)();
const install = () => handlers.get(IPC.SELF_UPDATE_INSTALL)();
const updateDir = () => path.join(tmp, 'temp', 'super-productivity-update');

test('looks for the installation where electron-builder registers it', () => {
  const { NSIS_INSTALL_KEY } = load();
  const { appId } = require('js-yaml').load(
    fs.readFileSync(path.join(__dirname, '../electron-builder.yaml'), 'utf8'),
  );
  // ELECTRON_BUILDER_NS_UUID in app-builder-lib's NsisTarget
  const namespace = UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3');
  assert.equal(NSIS_INSTALL_KEY, `Software\\${UUID.v5(appId, namespace)}`);
});

test('is only offered for an installer build that is registered for this user', async () => {
  load();
  const isSupported = handlers.get(IPC.SELF_UPDATE_IS_SUPPORTED);
  assert.equal(await isSupported(), true);
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'install')), []);

  state.registered = 'False';
  assert.equal(await isSupported(), false);

  state.registered = 'True';
  for (const channel of ['win-portable', 'win-store', 'mac-dmg', 'linux-appimage']) {
    state.channel = channel;
    assert.equal(await isSupported(), false, channel);
  }
});

test('is not offered when the installation folder cannot be written', async () => {
  load();
  fs.rmdirSync(path.join(tmp, 'install'));
  assert.equal(await handlers.get(IPC.SELF_UPDATE_IS_SUPPORTED)(), false);
});

test('downloads, reports progress and installs only after the app has quit', async () => {
  load();
  assert.equal(await download(), '20.5.0');
  assert.equal(state.progress.at(-1), 100);
  assert.deepEqual(
    state.requests.map(({ url }) => url),
    [
      'https://api.github.com/repos/super-productivity/super-productivity/releases/latest',
      'https://github.com/super-productivity/super-productivity/releases/download/v20.5.0/Super-Productivity-Setup.exe',
    ],
  );
  assert.ok(state.requests.every(({ init }) => init.credentials === 'omit'));

  assert.equal(install(), true);
  assert.equal(state.closeRequests, 1);
  assert.equal(state.spawned.length, 0);

  appEvents.emit('quit', {}, 0);
  assert.equal(state.spawned.length, 1);
  assert.equal(state.spawned[0].file, path.join(updateDir(), 'setup-20.5.0.exe'));
  assert.deepEqual(state.spawned[0].args, ['--updated', '/S', '--force-run']);
});

test('does not install on a quit without a click on restart', async () => {
  load();
  await download();
  appEvents.emit('quit', {}, 0);
  assert.equal(state.spawned.length, 0);
});

test('canceling Restart leaves the next ordinary quit alone', async () => {
  load();
  await download();
  assert.equal(install(), true);
  ipcMain.emit(IPC.BEFORE_CLOSE_CANCELLED);

  appEvents.emit('quit', {}, 0);
  assert.equal(state.spawned.length, 0);
});

test('Restart can be requested again after canceling', async () => {
  load();
  await download();
  install();
  ipcMain.emit(IPC.BEFORE_CLOSE_CANCELLED);

  assert.equal(install(), true);
  appEvents.emit('quit', {}, 0);
  assert.equal(state.spawned.length, 1);
});

test('does not install when the restart was canceled long ago or the app crashed', async (t) => {
  load();
  await download();
  install();
  appEvents.emit('quit', {}, 1);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
  appEvents.emit('quit', {}, 0);
  assert.equal(state.spawned.length, 0);
});

test('uses a finished download again, but not a damaged one', async () => {
  load();
  await download();
  state.requests = [];
  assert.equal(await download(), '20.5.0');
  assert.equal(state.requests.length, 1);

  fs.writeFileSync(path.join(updateDir(), 'setup-20.5.0.exe'), 'damaged');
  state.requests = [];
  assert.equal(await download(), '20.5.0');
  assert.equal(state.requests.length, 2);
});

test('a second request joins the running download', async () => {
  load();
  await Promise.all([download(), download()]);
  assert.equal(state.requests.length, 2);
});

const failures = {
  'an older release': () => (state.release = release({ tag_name: 'v20.3.0' })),
  'the same release': () => (state.release = release({ tag_name: 'v20.4.0' })),
  'a malformed tag': () => (state.release = release({ tag_name: 'v20.5.0/../x' })),
  'a release without the installer': () => (state.release = release({ assets: [] })),
  'a changed file': () => (state.body = Buffer.from('changed installer')),
  'a changed file of the same size': () => (state.body = Buffer.alloc(SETUP.length)),
  'a cut download': () => (state.body = SETUP.subarray(0, 5)),
  'a missing signature': () =>
    (state.signature = { ...GENUINE, status: 'NotSigned', signer: '' }),
  'another signer': () =>
    (state.signature = { ...GENUINE, signer: 'CN=Someone Else, O=SignPath Foundation' }),
  'a similar signer': () =>
    (state.signature = { ...GENUINE, signer: 'CN=SignPath Foundation Ltd, C=US' }),
  'another product by the same signer': () =>
    (state.signature = { ...GENUINE, product: 'Other App' }),
  'another version inside the file': () =>
    (state.signature = { ...GENUINE, productVersion: '20.1.0' }),
};

for (const [name, arrange] of Object.entries(failures)) {
  test(`rejects ${name} and keeps the app running`, async () => {
    load();
    arrange();
    assert.equal(await download(), null);
    assert.equal(install(), false);
    assert.equal(state.closeRequests, 0);
    const files = fs.existsSync(updateDir()) ? fs.readdirSync(updateDir()) : [];
    assert.ok(!files.some((file) => file.endsWith('.part')));
  });
}

test('keeps running when the downloaded file is gone before the restart', async () => {
  load();
  await download();
  fs.rmSync(updateDir(), { recursive: true });
  assert.equal(install(), false);
  assert.equal(state.closeRequests, 0);
});

test('removes installed and unfinished downloads on start', async () => {
  fs.mkdirSync(updateDir(), { recursive: true });
  for (const name of ['setup-20.4.0.exe', 'setup-20.5.0.exe', 'setup-20.5.0.exe.part']) {
    fs.writeFileSync(path.join(updateDir(), name), 'x');
  }
  load();
  state.release = release({ assets: [] });
  await download(); // waits for the cleanup
  assert.deepEqual(fs.readdirSync(updateDir()), ['setup-20.5.0.exe']);
});
