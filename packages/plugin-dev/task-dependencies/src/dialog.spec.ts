import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDialogHtml, readDialogForm } from './dialog';

const text = {
  currentBlockers: 'Blocked by',
  none: 'None',
  addBlocker: 'Add',
  choose: 'Choose',
  done: 'done',
};
const t = (id: string, title: string, isDone = false) => ({
  id,
  title,
  projectId: 'p',
  isDone,
});

test('dialog html escapes titles and ids, marks done blockers', () => {
  const html = buildDialogHtml({
    blockers: [t('a"1', '<img src=x>', true)],
    groups: [{ label: 'P & Q', tasks: [t('b', 'Write "spec"')] }],
    text,
  });
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img src=x&gt; (done)'));
  assert.ok(html.includes('value="a&quot;1"'));
  assert.ok(html.includes('<optgroup label="P &amp; Q">'));
  assert.ok(html.includes('Write &quot;spec&quot;'));
});

test('dialog html shows the empty text without blockers', () => {
  assert.ok(
    buildDialogHtml({ blockers: [], groups: [], text }).includes('<li>None</li>'),
  );
});

test('readDialogForm returns unchecked blockers and the picked task', () => {
  const root = {
    querySelectorAll: (sel: string) =>
      sel.includes(':not(:checked)') ? [{ value: 'x' }] : [],
    querySelector: () => ({ value: 'y' }),
  } as unknown as ParentNode;
  assert.deepEqual(readDialogForm(root), { removeIds: ['x'], addId: 'y' });
  const empty = {
    querySelectorAll: () => [],
    querySelector: () => ({ value: '' }),
  } as unknown as ParentNode;
  assert.deepEqual(readDialogForm(empty), { removeIds: [], addId: null });
});
