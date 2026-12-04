const test = require('node:test');
const assert = require('node:assert');
const { extractHighlights, updateMetainfo } = require('./flathub-release-description');

test('extracts only Highlights bullets', () => {
  const md =
    '### Highlights\n\n- **Sync:** faster <b>\n- [Link](http://x) ok\n\n### Fixes\n\n- other\n\nFor all current downloads, x';
  assert.deepStrictEqual(extractHighlights(md), ['Sync: faster <b>', 'Link ok']);
});

test('falls back to all bullets without a Highlights heading', () => {
  assert.deepStrictEqual(extractHighlights('### Fixes\n\n- a\n- b'), ['a', 'b']);
});

test('replaces release element with description and escapes', () => {
  const xml =
    '<releases>\n    <release version="1.0.0" date="2026-01-01"/>\n    <release version="0.9.0" date="2025-01-01"/>\n  </releases>';
  const out = updateMetainfo(xml, '1.0.0', ['A & <B>']);
  assert.match(out, /<release version="1.0.0" date="2026-01-01">/);
  assert.match(out, /<li>A &amp; &lt;B&gt;<\/li>/);
  assert.match(out, /<release version="0.9.0" date="2025-01-01"\/>/);
});

test('throws when release is missing', () => {
  assert.throws(() => updateMetainfo('<releases/>', '1.0.0', ['a']));
});
