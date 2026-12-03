const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { BeforeCloseTracker } = require('./before-close-tracker.ts');

test('cancel A then begin B: delayed A, missing, duplicate and unknown ACKs cannot release B', () => {
  const tracker = new BeforeCloseTracker();
  tracker.register('SYNC');
  const a = tracker.begin();
  tracker.reset();
  assert.equal(tracker.done('SYNC', a.attemptId), false);
  const b = tracker.begin();
  assert.notEqual(a.attemptId, b.attemptId);
  assert.equal(tracker.done('SYNC', a.attemptId), false);
  assert.equal(tracker.done('SYNC', undefined), false);
  assert.equal(tracker.done('UNKNOWN', b.attemptId), false);
  assert.deepEqual(tracker.request, b);
  assert.equal(tracker.done('SYNC', b.attemptId), true);
  assert.equal(tracker.done('SYNC', b.attemptId), false);
  assert.deepEqual(tracker.request.ids, []);
});

test('repeated quit keeps attempt identity and completed holds stay completed', () => {
  const tracker = new BeforeCloseTracker();
  tracker.register('FINISH');
  tracker.register('SYNC');
  const a = tracker.begin();
  assert.deepEqual(tracker.begin(), a);
  assert.equal(tracker.done('FINISH', a.attemptId), true);
  assert.deepEqual(tracker.begin(), { attemptId: a.attemptId, ids: ['SYNC'] });
  tracker.reset();
  assert.deepEqual(tracker.begin().ids, ['FINISH', 'SYNC']);
});

test('registration changes affect the active attempt and future attempts', () => {
  const tracker = new BeforeCloseTracker();
  tracker.register('SYNC');
  const a = tracker.begin();
  tracker.register('FINISH');
  assert.deepEqual(tracker.request.ids, ['SYNC', 'FINISH']);
  tracker.unregister('FINISH');
  assert.equal(tracker.done('FINISH', a.attemptId), false);
  tracker.reset();
  assert.deepEqual(tracker.begin().ids, ['SYNC']);
});
