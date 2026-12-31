import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderIfChanged } from './dom';

const fakeRoot = (): {
  calls: unknown[][];
  replaceChildren: (...c: unknown[]) => void;
} => {
  const calls: unknown[][] = [];
  return { calls, replaceChildren: (...c: unknown[]) => void calls.push(c) };
};

test('renderIfChanged: skips identical signatures, renders on change', () => {
  const root = fakeRoot();
  const el = root as unknown as Element;
  assert.equal(
    renderIfChanged(el, 'a', () => ['x', null]),
    true,
  );
  assert.equal(
    renderIfChanged(el, 'a', () => ['y']),
    false,
  );
  assert.equal(
    renderIfChanged(el, 'b', () => ['z']),
    true,
  );
  assert.deepEqual(root.calls, [['x'], ['z']]);
});
