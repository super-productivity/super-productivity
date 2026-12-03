const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { parseDesktopUpdateMessages } = require('./desktop-update-messages.ts');
const english = require('../src/assets/i18n/en.json');

test('partial/missing translations fall back per key, not to renderer-supplied text', () => {
  const localized = {
    APP: { UPDATE_CHECK: { NATIVE: { CANCEL: 'Abbrechen', CONFIRM_DETAIL: null } } },
  };
  const messages = parseDesktopUpdateMessages(english, localized);
  assert.equal(messages.CANCEL, 'Abbrechen');
  assert.equal(messages.CONFIRM_TITLE, english.APP.UPDATE_CHECK.NATIVE.CONFIRM_TITLE);
  assert.equal(messages.CONFIRM_DETAIL, english.APP.UPDATE_CHECK.NATIVE.CONFIRM_DETAIL);
  assert.deepEqual(
    parseDesktopUpdateMessages(english, null),
    parseDesktopUpdateMessages(english),
  );
});

test('missing mandatory confirmation/recovery copy fails closed', () => {
  assert.throws(() => parseDesktopUpdateMessages({}), /UPDATE_MESSAGES_UNAVAILABLE/);
});
