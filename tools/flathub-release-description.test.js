const test = require('node:test');
const assert = require('node:assert');
const { extractSections, updateMetainfo } = require('./flathub-release-description');

const NOTES = `For all current downloads, package links: [see the docs](https://x).

### Tasks and planning

- **Sync:** faster <b>
- [Link](http://x) ok

### Android widgets

- Widget thing

### Contributors

Thanks: @a @b

### New Contributors
* @a made their first contribution in https://github.com/x/pull/1

**Full Changelog**: https://x`;

test('extracts all sections and stops at Contributors', () => {
  assert.deepStrictEqual(extractSections(NOTES), [
    { heading: 'Tasks and planning', items: ['Sync: faster <b>', 'Link ok'] },
    { heading: 'Android widgets', items: ['Widget thing'] },
  ]);
});

const sections = [{ heading: 'Fixes', items: ['A & <B>'] }];

test('fills an empty description on a v-prefixed release', () => {
  const xml =
    '  <releases>\n    <release version="v1.0.0" date="2026-01-01">\n      <description></description>\n    </release>\n    <release version="v0.9.0" date="2025-01-01">\n      <description/>\n    </release>\n  </releases>';
  const out = updateMetainfo(xml, 'v1.0.0', sections);
  assert.match(out, /<p>Fixes<\/p>/);
  assert.match(out, /<li>A &amp; &lt;B&gt;<\/li>/);
  assert.match(out, /<release version="v0.9.0" date="2025-01-01">\n\s+<description\/>/);
  assert.strictEqual((out.match(/<description/g) || []).length, 2);
});

test('fills self-closing description and self-closing release', () => {
  assert.match(
    updateMetainfo(
      '<release version="v1" date="d">\n<description/>\n</release>',
      'v1',
      sections,
    ),
    /<li>/,
  );
  assert.match(
    updateMetainfo('  <release version="v1" date="d"/>', 'v1', sections),
    /<li>/,
  );
});

test('keeps an already filled description', () => {
  const xml = '<release version="v1"><description><p>hand</p></description></release>';
  assert.strictEqual(updateMetainfo(xml, 'v1', sections), null);
});

test('throws when release is missing', () => {
  assert.throws(() => updateMetainfo('<releases/>', 'v1.0.0', sections));
});
