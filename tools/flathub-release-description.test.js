const test = require('node:test');
const assert = require('node:assert');
const { extractItems, updateMetainfo } = require('./flathub-release-description');

const NOTES = `For all current downloads, package links: [see the docs](https://x).

### Tasks and planning

- **Sync:** faster <b>
- [Link](http://x) ok
- Works on Android too

### Android widgets

- Widget thing

### Import and help

- Import help
- Fix on iOS share sheet

### Contributors

Thanks: @a @b

### New Contributors
* @a made their first contribution in https://github.com/x/pull/1

**Full Changelog**: https://x`;

test('flattens desktop bullets round-robin across sections, skips mobile, stops at Contributors', () => {
  assert.deepStrictEqual(extractItems(NOTES), [
    'Sync: faster <b>',
    'Import help',
    'Link ok',
  ]);
});

test('uses Highlights bullets in order and leaves the other sections out', () => {
  const md = [
    '## Highlights',
    '- Gantt plugin',
    '- Second curated',
    '- Third curated',
    '## Tasks',
    '- t1',
    '- t2',
    '## Schedule & UI',
    '- s1',
    '## Integrations',
    '- i1',
    '## Fixes',
    '- f1',
    '## Performance',
    '- p1',
  ].join('\n');
  assert.deepStrictEqual(extractItems(md), [
    'Gantt plugin',
    'Second curated',
    'Third curated',
  ]);
});

test('caps Highlights and still drops other-platform lines inside it', () => {
  const md = [
    '### Highlights',
    '- h1',
    '- h2 on Android',
    '- h3',
    '- h4',
    '- h5',
    '- h6',
    '- h7',
    '- h8',
    '### Tasks',
    '- t1',
  ].join('\n');
  assert.deepStrictEqual(extractItems(md), ['h1', 'h3', 'h4', 'h5', 'h6', 'h7']);
  assert.deepStrictEqual(extractItems(md, { maxItems: 2 }), ['h1', 'h3']);
});

test('falls back to round-robin when Highlights has no desktop bullets', () => {
  const md = [
    '## Highlights',
    '- Android only widget',
    '### Tasks',
    '- t1',
    '### Sync',
    '- y1',
  ].join('\n');
  assert.deepStrictEqual(extractItems(md), ['t1', 'y1']);
});

test('picks round-robin across long sections so later sections are not dropped', () => {
  const md = [
    '### Tasks',
    '- t1',
    '- t2',
    '- t3',
    '- t4',
    '- t5',
    '### Schedule',
    '- s1',
    '- s2',
    '### Sync',
    '- y1',
    '- y2',
    '- y3',
  ].join('\n');
  assert.deepStrictEqual(extractItems(md), ['t1', 's1', 'y1', 't2', 's2', 'y2']);
  assert.deepStrictEqual(extractItems(md, { maxItems: 4 }), ['t1', 's1', 'y1', 't2']);
});

test('caps the list', () => {
  const md = Array.from({ length: 10 }, (_, i) => `- item ${i}`).join('\n');
  assert.strictEqual(extractItems(md).length, 6);
  assert.strictEqual(extractItems(md, { maxItems: 2 }).length, 2);
});

test('accepts a custom platform list', () => {
  assert.deepStrictEqual(
    extractItems('- a on Linux\n- b', { platformPatterns: [/\blinux\b/i] }),
    ['b'],
  );
});

const items = ['A & <B>'];

test('fills an empty description on a v-prefixed release', () => {
  const xml =
    '  <releases>\n    <release version="v1.0.0" date="2026-01-01">\n      <description></description>\n    </release>\n    <release version="v0.9.0" date="2025-01-01">\n      <description/>\n    </release>\n  </releases>';
  const out = updateMetainfo(xml, 'v1.0.0', items);
  assert.match(out, /<li>A &amp; &lt;B&gt;<\/li>/);
  assert.doesNotMatch(out, /<p>/);
  assert.match(out, /<release version="v0.9.0" date="2025-01-01">\n\s+<description\/>/);
  assert.strictEqual((out.match(/<description/g) || []).length, 2);
});

test('fills self-closing description and self-closing release', () => {
  assert.match(
    updateMetainfo(
      '<release version="v1" date="d">\n<description/>\n</release>',
      'v1',
      items,
    ),
    /<li>/,
  );
  assert.match(updateMetainfo('  <release version="v1" date="d"/>', 'v1', items), /<li>/);
});

test('keeps sibling elements inside formatted <release>', () => {
  const xml = [
    '  <releases>',
    '    <release version="v1.0.0" date="2026-01-01">',
    '      <url type="details">https://github.com/super-productivity/super-productivity/releases/tag/v1.0.0</url>',
    '      <description/>',
    '      <artifacts>',
    '        <artifact type="binary"/>',
    '      </artifacts>',
    '    </release>',
    '  </releases>',
  ].join('\n');
  const out = updateMetainfo(xml, 'v1.0.0', items);
  assert.match(
    out,
    /<url type="details">https:\/\/github\.com\/super-productivity\/super-productivity\/releases\/tag\/v1\.0\.0<\/url>/,
  );
  assert.match(out, /<artifacts>\n\s+<artifact type="binary"\/>\n\s+<\/artifacts>/);
  assert.match(out, /<li>A &amp; &lt;B&gt;<\/li>/);
  assert.strictEqual((out.match(/<description/g) || []).length, 1);

  const withoutDesc = [
    '  <releases>',
    '    <release version="v1.0.0" date="2026-01-01">',
    '      <url type="details">https://example.com</url>',
    '    </release>',
    '  </releases>',
  ].join('\n');
  const outNoDesc = updateMetainfo(withoutDesc, 'v1.0.0', items);
  assert.match(outNoDesc, /<url type="details">https:\/\/example\.com<\/url>/);
  assert.match(outNoDesc, /<li>A &amp; &lt;B&gt;<\/li>/);
});

test('keeps an already filled description', () => {
  const xml = '<release version="v1"><description><p>hand</p></description></release>';
  assert.strictEqual(updateMetainfo(xml, 'v1', items), null);
});

test('throws when release is missing', () => {
  assert.throws(() => updateMetainfo('<releases/>', 'v1.0.0', items));
});
