const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node/register/transpile-only');
const { parseDesktopUpdateMessages } = require('./desktop-update-messages.ts');
const english = require('../src/assets/i18n/en.json');

test('native update dialogs use canonical English translation keys', () => {
  const messages = parseDesktopUpdateMessages(english);
  assert.equal(messages.CONFIRM_TITLE, 'Restart to update?');
  assert.equal(messages.RESTART_APP, 'Restart app');
});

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
