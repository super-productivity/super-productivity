const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { DesktopUpdateShutdown } = require('./desktop-update-shutdown.ts');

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
