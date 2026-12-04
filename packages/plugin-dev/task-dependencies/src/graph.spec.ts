import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  depsKey,
  getBlockerCandidates,
  getBlocking,
  getDeleteCleanup,
  getNewlyUnblocked,
  getOpenBlockers,
  parseBlockers,
  serializeBlockers,
  taskIdFromKey,
  wouldCreateCycle,
} from './graph';

const task = (id: string, isDone = false) => ({ id, isDone });

test('keys round-trip and reject foreign keys', () => {
  assert.equal(depsKey('abc'), 'deps:abc');
  assert.equal(taskIdFromKey('deps:abc'), 'abc');
  assert.equal(taskIdFromKey('deps:'), null);
  assert.equal(taskIdFromKey('other:abc'), null);
});

test('serialize/parse round-trips and dedupes', () => {
  assert.equal(serializeBlockers(['a', 'b', 'a']), '{"v":1,"blockedBy":["a","b"]}');
  assert.deepEqual(parseBlockers('{"v":1,"blockedBy":["a","b"]}'), ['a', 'b']);
});

test('parse tolerates corrupt or foreign data', () => {
  assert.deepEqual(parseBlockers(null), []);
  assert.deepEqual(parseBlockers(''), []);
  assert.deepEqual(parseBlockers('not json'), []);
  assert.deepEqual(parseBlockers('null'), []);
  assert.deepEqual(parseBlockers('{"blockedBy":"a"}'), []);
  assert.deepEqual(parseBlockers('{"blockedBy":["a",3,"",null]}'), ['a']);
});

test('getBlocking derives the reverse direction', () => {
  const deps = { b: ['a'], c: ['a', 'b'], d: [] };
  assert.deepEqual(getBlocking(deps, 'a'), ['b', 'c']);
  assert.deepEqual(getBlocking(deps, 'd'), []);
});

test('wouldCreateCycle detects self, direct and transitive cycles', () => {
  // b waits on a, c waits on b
  const deps = { b: ['a'], c: ['b'] };
  assert.equal(wouldCreateCycle(deps, 'a', 'a'), true);
  assert.equal(wouldCreateCycle(deps, 'a', 'b'), true); // a blocked by b, b blocked by a
  assert.equal(wouldCreateCycle(deps, 'a', 'c'), true); // a → c → b → a
  assert.equal(wouldCreateCycle(deps, 'c', 'a'), false); // already implied, no cycle
  assert.equal(wouldCreateCycle(deps, 'd', 'c'), false);
});

test('wouldCreateCycle terminates on an existing (synced-in) cycle', () => {
  const deps = { a: ['b'], b: ['a'] };
  assert.equal(wouldCreateCycle(deps, 'x', 'a'), false);
  assert.equal(wouldCreateCycle(deps, 'a', 'b'), true);
});

test('getBlockerCandidates excludes self, done, linked and cycle-closing tasks', () => {
  const tasks = [task('a'), task('b'), task('c'), task('done', true), task('e')];
  const deps = { a: ['b'], c: ['a'] };
  // for a: not a (self), not b (linked), not c (c waits on a), not done
  assert.deepEqual(
    getBlockerCandidates(tasks, deps, 'a').map((t) => t.id),
    ['e'],
  );
});

test('getOpenBlockers treats missing (archived/deleted) and done blockers as resolved', () => {
  const tasks = [task('a'), task('b', true), task('c')];
  const deps = { c: ['a', 'b', 'gone'] };
  assert.deepEqual(getOpenBlockers(tasks, deps, 'c'), ['a']);
  assert.deepEqual(getOpenBlockers(tasks, deps, 'a'), []);
});

test('getNewlyUnblocked returns only tasks with no other open blocker', () => {
  const tasks = [task('a'), task('b'), task('c'), task('d'), task('e', true)];
  // c waits only on a; d waits on a and b; e is already done
  const deps = { c: ['a'], d: ['a', 'b'], e: ['a'] };
  // tasks snapshot is stale: a still shows open
  assert.deepEqual(getNewlyUnblocked(tasks, deps, 'a'), ['c']);
});

test('getDeleteCleanup clears own record and prunes references', () => {
  const deps = { a: ['x'], b: ['a', 'c'], c: [], d: ['c'] };
  assert.deepEqual(getDeleteCleanup(deps, ['a']), { a: [], b: ['c'] });
  assert.deepEqual(getDeleteCleanup(deps, ['c']), { b: ['a'], d: [] });
  assert.deepEqual(getDeleteCleanup(deps, ['nope']), {});
});
