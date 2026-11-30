const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { promises: fs } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MacUpdater } = require('electron-updater/out/MacUpdater');

require('ts-node/register/transpile-only');
const { configureUpdateEngine } = require('./update-engine.ts');

// Characterize the pinned engine, including its unsafe-to-cancel callback.
// These are not proof of a safe application handoff or real signature checks:
// controller/fence integration and signed Squirrel tests remain release gates.
const createEngine = () => {
  const native = new EventEmitter();
  let checkCalls = 0;
  let quitCalls = 0;
  native.setFeedURL = () => {};
  native.checkForUpdates = () => {
    checkCalls++;
  };
  native.quitAndInstall = () => {
    quitCalls++;
  };
  const app = {
    version: '1.0.0',
    name: 'mac-updater-test',
    isPackaged: true,
    whenReady: async () => {},
  };
  const originalLoad = Module._load;
  let updater;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { autoUpdater: native };
      return originalLoad.call(this, request, parent, isMain);
    };
    updater = new MacUpdater(undefined, app);
  } finally {
    Module._load = originalLoad;
  }
  configureUpdateEngine(updater);
  const errors = [];
  updater.on('error', (error) => errors.push(error.code));
  return { updater, native, errors, checks: () => checkCalls, quits: () => quitCalls };
};

test('cached macOS ZIP is not native readiness; delayed completion quits only after handoff', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-mac-updater-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const downloadedFile = path.join(directory, 'update.zip');
  await fs.writeFile(downloadedFile, 'synthetic ZIP: never install');
  const engine = createEngine();
  t.after(() => engine.updater.closeServerIfExists());
  let downloadEvents = 0;
  engine.updater.on('update-downloaded', () => {
    downloadEvents++;
  });
  await engine.updater.updateDownloaded(
    { url: new URL('https://example.invalid/update.zip'), info: {} },
    { version: '2.0.0', downloadedFile },
  );
  assert.equal(downloadEvents, 1);
  assert.equal(engine.checks(), 0);
  assert.equal(engine.quits(), 0);
  assert.equal(engine.updater.squirrelDownloadedUpdate, false);
  assert.equal(
    engine.updater.quitAndInstall(),
    undefined,
    'native preparation is not awaitable',
  );
  assert.equal(engine.checks(), 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(engine.quits(), 0, 'method return does not mean native readiness');
  engine.native.emit('update-downloaded');
  assert.equal(engine.quits(), 1);
});

test('native signature failure does not disarm a later engine-owned quit callback', () => {
  const engine = createEngine();
  engine.updater.quitAndInstall();
  const error = Object.assign(new Error('synthetic signature rejection'), {
    code: 'SIGNATURE_REJECTED',
  });
  engine.native.emit('error', error);
  assert.deepEqual(engine.errors, ['SIGNATURE_REJECTED']);
  assert.equal(engine.quits(), 0);
  engine.native.emit('update-downloaded');
  assert.equal(
    engine.quits(),
    1,
    'error recovery must not resume editing in this process',
  );
});

test('in-process retries accumulate native quit callbacks in the pinned MacUpdater', () => {
  const engine = createEngine();
  engine.updater.quitAndInstall();
  engine.native.emit('error', new Error('synthetic failure'));
  engine.updater.quitAndInstall();
  assert.equal(engine.checks(), 2);
  engine.native.emit('update-downloaded');
  assert.equal(
    engine.quits(),
    2,
    'controller must forbid retry until a full process restart',
  );
});

test('late completion from an uncertain old instance cannot authorize a fresh-instance retry', async () => {
  const old = createEngine();
  old.updater.quitAndInstall();
  await new Promise((resolve) => setImmediate(resolve));
  // A watchdog cannot cancel the engine callback. A real recovery must terminate
  // this process with its mutation fence held; do not reset it to editable.
  const recovered = createEngine();
  old.native.emit('update-downloaded');
  assert.equal(old.quits(), 1);
  assert.equal(recovered.quits(), 0);
  assert.equal(recovered.checks(), 0, 'restart must not persist install intent');
  recovered.updater.quitAndInstall();
  assert.equal(recovered.checks(), 1);
  old.native.emit('update-downloaded');
  assert.equal(recovered.quits(), 0);
  recovered.native.emit('update-downloaded');
  assert.equal(recovered.quits(), 1);
});

for (const failure of ['none', 'error', 'timeout']) {
  test(`real MacUpdater + shutdown controller: ${failure} and late native completion never resume editing`, async () => {
    const { DesktopUpdateShutdown } = require('./desktop-update-shutdown.ts');
    const engine = createEngine();
    let editable = true;
    let recoveries = 0;
    const statuses = [];
    const timers = new Set();
    const shutdown = new DesktopUpdateShutdown({
      createToken: () => 'attempt',
      sendPrepare: () => {},
      destroyWriters: () => {
        editable = false;
      },
      install: () => engine.updater.quitAndInstall(),
      onStatus: (status) => statuses.push(status),
      onPreparationFailed: () => assert.fail('native failure must not undo preparation'),
      recoverInFreshProcess: () => {
        recoveries++;
      },
      schedule: (callback, delay) => {
        const timer = { callback, delay };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    });
    engine.updater.on('error', () => shutdown.nativeError());
    shutdown.begin();
    shutdown.interceptFinalClose();
    shutdown.commit('attempt');
    for (const timer of [...timers])
      if (timer.delay === 0) {
        timers.delete(timer);
        timer.callback();
      }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(engine.checks(), 1);
    assert.equal(engine.quits(), 0);
    assert.equal(editable, false, 'method return must not release the fence');
    assert.equal(statuses.at(-1), 'nativeHandoffPending');
    if (failure === 'error')
      engine.native.emit('error', new Error('synthetic native failure'));
    if (failure === 'timeout')
      for (const timer of [...timers])
        if (timer.delay === 120000) {
          timers.delete(timer);
          timer.callback();
        }
    if (failure !== 'none') {
      assert.equal(statuses.at(-1), 'nativeHandoffUncertain');
      assert.equal(recoveries, 1);
    }
    assert.equal(shutdown.cancel(), false);
    assert.equal(shutdown.begin(), false, 'old engine instance must never retry');
    engine.native.emit('update-downloaded');
    assert.equal(engine.quits(), 1, 'the real retained callback still fires');
    assert.equal(editable, false, 'late native quit has no editable writer to interrupt');
  });
}
