/**
 * Tests for require-ime-check ESLint rule
 */
const { RuleTester } = require('eslint');
const rule = require('./require-ime-check');

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

ruleTester.run('require-ime-check', rule, {
  valid: [
    `const onKey = (ev) => { if (isImeKeyEvent(ev)) return; if (ev.key === 'Enter') save(); };`,
    `const onKey = (ev) => { if (ev.key === 'Enter' && !isImeKeyEvent(ev)) save(); };`,
    `const onKey = (ev) => { if (ev.key !== 'Enter' || isImeKeyEvent(ev)) return; save(); };`,
    // The check in an outer function covers a callback inside it.
    `function onKey(ev) { if (isImeKeyEvent(ev)) return; run(() => ev.key === 'Enter' && save()); }`,
    // A button: Enter and Space do the same.
    `const onKey = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') toggle(); };`,
    `const onKey = (ev) => { if (ev.code === 'Space' || ev.code === 'Enter') toggle(); };`,
    `const onKey = (ev) => { if (ev.key !== 'Enter' && ev.key !== ' ') return; toggle(); };`,
    `const onKey = (ev) => { switch (ev.key) { case ' ': case 'Enter': toggle(); } };`,
    `const onKey = (ev) => { switch (ev.key) { case 'Enter': case ' ': toggle(); } };`,
    // Other keys.
    `const onKey = (ev) => { if (ev.key === 'Escape') close(); };`,
    // Pinned blind spots: 13 is never an IME key, and a copied key is not followed.
    `const onKey = (ev) => { if (ev.keyCode === 13) save(); };`,
    `const onKey = ({ key }) => { if (key === 'Enter') save(); };`,
  ],
  invalid: [
    {
      code: `const onKey = (ev) => { if (ev.key === 'Enter') save(); };`,
      errors: [{ messageId: 'missingCheck' }],
    },
    {
      code: `const onKey = (ev) => { if ('Enter' === ev.code) save(); };`,
      errors: [{ messageId: 'missingCheck' }],
    },
    {
      code: `const onKey = (ev) => { if (ev.key !== 'Enter') return; save(); };`,
      errors: [{ messageId: 'missingCheck' }],
    },
    {
      code: `const onKey = (ev) => { switch (ev.key) { case 'Enter': save(); } };`,
      errors: [{ messageId: 'missingCheck' }],
    },
    // Space next to Enter with a body of its own is still a text field.
    {
      code: `const onKey = (ev) => { switch (ev.key) { case ' ': space(); break; case 'Enter': save(); } };`,
      errors: [{ messageId: 'missingCheck' }],
    },
    // A check in another function, or only in a callback, does not count.
    {
      code: `const a = (ev) => isImeKeyEvent(ev); const b = (ev) => { if (ev.key === 'Enter') save(); };`,
      errors: [{ messageId: 'missingCheck' }],
    },
    // The half check.
    {
      code: `const onKey = (ev) => { if (ev.key === 'Enter' && !ev.isComposing) save(); };`,
      errors: [{ messageId: 'missingCheck' }, { messageId: 'useHelper' }],
    },
  ],
});
