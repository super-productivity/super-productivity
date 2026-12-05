import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addBlocker,
  cleanupDeletedTasks,
  loadAllDeps,
  removeBlocker,
  StorageApi,
} from './store';

/** In-memory stand-in for the host's synced plugin storage. */
const fakeApi = (
  initial: Record<string, string> = {},
  unlisted: string[] = [],
): StorageApi & { data: Record<string, string> } => {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    persistDataSynced: async (dataStr, key) => {
      data[key as string] = dataStr;
    },
    loadSyncedData: async (key) => data[key as string] ?? null,
    listSyncedDataKeys: async (prefix) =>
      Object.keys(data)
        .filter((k) => k.startsWith(prefix ?? '') && !unlisted.includes(k))
        .sort(),
  };
};

test('loadAllDeps skips empty records and foreign keys', async () => {
  const api = fakeApi({
    'deps:a': '{"v":1,"blockedBy":["b"]}',
    'deps:c': '{"v":1,"blockedBy":[]}',
    'other:x': '{"v":1,"blockedBy":["y"]}',
  });
  assert.deepEqual(await loadAllDeps(api), { a: ['b'] });
});

test('loadAllDeps reads requested keys that are not listed yet', async () => {
  const api = fakeApi({ 'deps:a': '{"v":1,"blockedBy":["b"]}' }, ['deps:a']);
  assert.deepEqual(await loadAllDeps(api), {});
  assert.deepEqual(await loadAllDeps(api, ['a']), { a: ['b'] });
});

test('addBlocker appends, refuses duplicates and cycles', async () => {
  const api = fakeApi({ 'deps:b': '{"v":1,"blockedBy":["a"]}' });
  assert.equal(await addBlocker(api, 'c', 'b'), 'added');
  assert.equal(api.data['deps:c'], '{"v":1,"blockedBy":["b"]}');
  assert.equal(await addBlocker(api, 'c', 'b'), 'exists');
  // a → c would close a → c → b → a
  assert.equal(await addBlocker(api, 'a', 'c'), 'cycle');
  assert.equal(api.data['deps:a'], undefined);
});

test('removeBlocker keeps the other blockers and stores an empty list last', async () => {
  const api = fakeApi({ 'deps:c': '{"v":1,"blockedBy":["a","b"]}' });
  await removeBlocker(api, 'c', 'a');
  assert.equal(api.data['deps:c'], '{"v":1,"blockedBy":["b"]}');
  await removeBlocker(api, 'c', 'b');
  assert.equal(api.data['deps:c'], '{"v":1,"blockedBy":[]}');
});

test('cleanupDeletedTasks keeps the links of a task restored by undo', async () => {
  const api = fakeApi({
    'deps:a': '{"v":1,"blockedBy":["b"]}',
    'deps:c': '{"v":1,"blockedBy":["a"]}',
  });
  await cleanupDeletedTasks(api, ['a'], new Set(['a', 'b', 'c']));
  assert.equal(api.data['deps:a'], '{"v":1,"blockedBy":["b"]}');
  assert.equal(api.data['deps:c'], '{"v":1,"blockedBy":["a"]}');
});

test('cleanupDeletedTasks drops the links of a task that stayed deleted', async () => {
  const api = fakeApi({
    'deps:a': '{"v":1,"blockedBy":["b"]}',
    'deps:c': '{"v":1,"blockedBy":["a","b"]}',
  });
  await cleanupDeletedTasks(api, ['a'], new Set(['b', 'c']));
  assert.equal(api.data['deps:a'], '{"v":1,"blockedBy":[]}');
  assert.equal(api.data['deps:c'], '{"v":1,"blockedBy":["b"]}');
});
