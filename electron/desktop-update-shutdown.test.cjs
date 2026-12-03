const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const { MacUpdater } = require('electron-updater');
require('ts-node/register/transpile-only');
const { DesktopUpdateShutdown } = require('./desktop-update-shutdown.ts');
const { configureUpdateEngine } = require('./update-engine.ts');

// Only the native OS boundary is substituted. If the dependency invokes a late
// quit, our writer fence must still hold; an upstream fix that disarms that quit
// after an error must not fail this test just for changing library behavior.
const createEngine = (onNativeQuit) => {
  const native = new EventEmitter();
  native.setFeedURL = () => {};
  native.checkForUpdates = () => {};
  native.quitAndInstall = onNativeQuit;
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
  return { updater, native };
};

const fixture = (overrides = {}) => {
  const calls = [];
  const timers = new Set();
  const shutdown = new DesktopUpdateShutdown({
    createToken: () => 'attempt-1',
    sendPrepare: (token) => calls.push(['prepare', token]),
    destroyWriters: () => calls.push(['destroy']),
    install: () => calls.push(['install']),
    onStatus: (status) => calls.push(['status', status]),
    onPreparationFailed: () => calls.push(['failed']),
    recoverInFreshProcess: () => calls.push(['recover']),
    schedule: (callback, delay) => {
      const timer = { callback, delay };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    ...overrides,
  });
  const fire = (delay) => {
    for (const timer of [...timers])
      if (timer.delay === delay) {
        timers.delete(timer);
        timer.callback();
      }
  };
  return { shutdown, calls, timers, fire };
};

test('ordinary close unchanged; update waits for holds, destroys writers before exactly one native install', () => {
  const f = fixture();
  assert.equal(f.shutdown.interceptFinalClose(), false);
  assert.equal(f.shutdown.begin(), true);
  assert.equal(f.shutdown.begin(), false);
  assert.equal(
    f.shutdown.commit('attempt-1'),
    false,
    'cannot skip interactive close holds',
  );
  assert.equal(f.shutdown.interceptFinalClose(), true);
  assert.equal(f.shutdown.interceptFinalClose(), true);
  assert.deepEqual(f.calls, [['prepare', 'attempt-1']]);
  assert.equal(f.shutdown.commit('foreign'), false);
  assert.equal(f.shutdown.commit('attempt-1'), true);
  assert.equal(f.shutdown.commit('attempt-1'), false);
  assert.deepEqual(f.calls.slice(1), [['destroy'], ['status', 'nativeHandoffPending']]);
  f.fire(0);
  assert.deepEqual(f.calls.at(-1), ['install']);
  assert.equal(f.shutdown.cancel(), false);
  assert.equal(f.shutdown.begin(), false);
});

for (const phase of ['waitingHolds', 'awaitingCommit']) {
  test(`cancel during ${phase} invalidates late ACK and never invokes native installer`, () => {
    const f = fixture();
    f.shutdown.begin();
    if (phase === 'awaitingCommit') f.shutdown.interceptFinalClose();
    assert.equal(f.shutdown.cancel(), true);
    assert.equal(f.shutdown.commit('attempt-1'), false);
    if (phase === 'waitingHolds')
      assert.equal(
        f.shutdown.interceptFinalClose(),
        true,
        'suppress stale final before-close callback',
      );
    assert.equal(f.shutdown.interceptFinalClose(), false);
    f.fire(0);
    f.fire(120000);
    assert.equal(
      f.calls.some(([event]) => event === 'install'),
      false,
    );
  });
}

test('a new explicit ordinary close can supersede canceled close prompts', () => {
  const f = fixture();
  f.shutdown.begin();
  f.shutdown.cancel();
  f.shutdown.beforeNewClose();
  assert.equal(f.shutdown.interceptFinalClose(), false);
});

test('preparation timeout and storage failures stay editable and invalidate late commit', () => {
  for (const failure of ['timeout', 'storage']) {
    const f = fixture();
    f.shutdown.begin();
    f.shutdown.interceptFinalClose();
    if (failure === 'timeout') f.fire(120000);
    else f.shutdown.failPreparation('attempt-1');
    assert.equal(f.shutdown.commit('attempt-1'), false);
    assert.deepEqual(f.calls.slice(-2), [['status', 'ready'], ['failed']]);
    assert.equal(
      f.calls.some(([event]) => event === 'destroy'),
      false,
    );
    assert.equal(f.shutdown.begin(), true, 'retry only before native handoff');
  }
});

for (const failure of ['event', 'timeout', 'throw']) {
  test(`${failure} after handoff requires fresh-process recovery; never releases writer fence or retries`, () => {
    const f = fixture(
      failure === 'throw'
        ? {
            install: () => {
              throw new Error('synthetic');
            },
          }
        : {},
    );
    f.shutdown.begin();
    f.shutdown.interceptFinalClose();
    f.shutdown.commit('attempt-1');
    f.fire(0);
    if (failure === 'timeout') f.fire(120000);
    else if (failure === 'event') f.shutdown.nativeError();
    f.shutdown.nativeError();
    f.shutdown.failPreparation('attempt-1');
    assert.equal(f.shutdown.cancel(), false);
    assert.equal(f.shutdown.begin(), false);
    assert.equal(f.shutdown.commit('attempt-1'), false);
    assert.deepEqual(f.calls.slice(-2), [
      ['status', 'nativeHandoffUncertain'],
      ['recover'],
    ]);
    assert.equal(f.calls.filter(([event]) => event === 'recover').length, 1);
    assert.equal(
      f.calls.some(([event, status]) => event === 'status' && status === 'ready'),
      false,
    );
  });
}

test('destruction failure never invokes the installer or returns to editing', () => {
  const f = fixture({
    destroyWriters: () => {
      throw new Error('synthetic');
    },
  });
  f.shutdown.begin();
  f.shutdown.interceptFinalClose();
  assert.equal(f.shutdown.commit('attempt-1'), true, 'main must not unblock renderer');
  f.fire(0);
  assert.equal(
    f.calls.some(([event]) => event === 'install'),
    false,
  );
  assert.equal(f.shutdown.cancel(), false);
  assert.deepEqual(f.calls.slice(-2), [
    ['status', 'nativeHandoffUncertain'],
    ['recover'],
  ]);
});

for (const failure of ['none', 'error', 'timeout']) {
  test(`real MacUpdater + shutdown controller: ${failure} and late native completion never resume editing`, async () => {
    let editable = true;
    let handoffs = 0;
    let nativeQuits = 0;
    const engine = createEngine(() => {
      nativeQuits++;
      assert.equal(
        editable,
        false,
        'native quit must never interrupt an editable writer',
      );
    });
    let recoveries = 0;
    const statuses = [];
    const timers = new Set();
    const shutdown = new DesktopUpdateShutdown({
      createToken: () => 'attempt',
      sendPrepare: () => {},
      destroyWriters: () => {
        editable = false;
      },
      install: () => {
        handoffs++;
        engine.updater.quitAndInstall();
      },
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
    assert.equal(handoffs, 1);
    assert.equal(nativeQuits, 0);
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
    if (failure === 'none')
      assert.equal(nativeQuits, 1, 'successful handoff reaches native quit');
    assert.equal(
      handoffs,
      1,
      'errors and late events must not initiate a second handoff',
    );
    assert.equal(editable, false, 'late completion must not release the writer fence');
  });
}
