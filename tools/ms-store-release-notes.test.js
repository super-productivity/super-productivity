const test = require('node:test');
const assert = require('node:assert/strict');

const { buildMsStoreReleaseNotes } = require('./ms-store-release-notes');
const { fitWholeLines } = require('./prepare-appstore-release-notes');

test('converts a release body to plain text without footer and contributors', () => {
  const markdown = [
    'For all current downloads: [see the docs](https://example.com/downloads).',
    '',
    '## Super Productivity 1.2.0',
    '',
    '### Tasks',
    '',
    '- Search opens in a **panel**. (#1)',
    '',
    '### Contributors',
    '',
    'Thanks to everyone: @alice @bob',
  ].join('\n');

  // The version title has no content of its own, so it goes like any empty heading.
  assert.equal(
    buildMsStoreReleaseNotes(markdown),
    'Tasks\n\n• Search opens in a panel. (#1)',
  );
});

test('drops lines for other platforms and the headings they leave empty', () => {
  const markdown = [
    '### Mobile',
    '',
    '- On Android, reminders keep ringing.',
    '- On iOS, tap the status bar to scroll up.',
    '',
    '### Fixes',
    '',
    '- On Linux, the tray icon shows again.',
    '- The app starts faster.',
  ].join('\n');

  assert.equal(buildMsStoreReleaseNotes(markdown), 'Fixes\n\n• The app starts faster.');
});

test('handles CRLF bodies and strips inline-code backticks', () => {
  const markdown =
    '### A\r\n\r\n- On Android, x.\r\n\r\n### B\r\n\r\n- Serve at `/app/`.';

  assert.equal(buildMsStoreReleaseNotes(markdown), 'B\n\n• Serve at /app/.');
});

test('cuts whole lines from the end to stay within the limit', () => {
  assert.equal(fitWholeLines('aaaa\nbbbb\ncccc', 9), 'aaaa\nbbbb');
});

test('keeps lines that mention Windows next to other platforms', () => {
  const markdown =
    '### Fixes\n\n- Fixed the tray icon on Windows and Linux.\n- On Linux, x.';

  assert.equal(
    buildMsStoreReleaseNotes(markdown),
    'Fixes\n\n• Fixed the tray icon on Windows and Linux.',
  );
});

test('drops a heading the cut would leave without content', () => {
  assert.equal(fitWholeLines('• aaaa\n\nFixes\n\n• bbbb', 14), '• aaaa');
});

test('drops the Contributors section in the middle of the body', () => {
  const markdown = '### Contributors\n\nThanks @a\n\n### Fixes\n\n- Faster start.';

  assert.equal(buildMsStoreReleaseNotes(markdown), 'Fixes\n\n• Faster start.');
});

test('hard-cuts a single line that alone exceeds the limit', () => {
  assert.equal(fitWholeLines('abcdefghij', 5), 'abcd…');
});

test('keeps a long release body within 1500 characters', () => {
  const bullet = '- A change that matters to Windows users and is about sixty chars.';
  const markdown = ['### Changes', '', ...Array(40).fill(bullet)].join('\n');

  const text = buildMsStoreReleaseNotes(markdown);

  assert.ok([...text].length <= 1500, `got ${[...text].length} chars`);
  assert.ok(text.endsWith('chars.'), 'ends on a whole line');
});

test('drops Snap package lines but keeps "snap" used as a verb', () => {
  const markdown = [
    '- Prevent two Snap revisions from opening the same local database.',
    '- Run `sudo snap install superproductivity`.',
    '- Fixed Snap packaging.',
    '- Tasks no longer snap back after dragging.',
  ].join('\n');

  assert.equal(
    buildMsStoreReleaseNotes(markdown),
    '• Tasks no longer snap back after dragging.',
  );
});

test('drops lines about Linux desktop environments', () => {
  const markdown = [
    '- Add ext-idle-notify backend for Wayland idle detection.',
    '- Restored the custom title bar on GNOME X11.',
    '- The tray menu opens on KDE.',
    '- The app starts faster.',
  ].join('\n');

  assert.equal(buildMsStoreReleaseNotes(markdown), '• The app starts faster.');
});

test('drops the whole section when its heading names only other platforms', () => {
  const markdown = [
    '### Tasks',
    '',
    '- Restore an archived task.',
    '',
    '### Android widgets',
    '',
    '- Choose a project for each widget.',
    '',
    '### iOS & Android',
    '',
    '- Larger touch targets.',
    '',
    '### Import',
    '',
    '- Start an import from the first tip.',
  ].join('\n');

  assert.equal(
    buildMsStoreReleaseNotes(markdown),
    'Tasks\n\n• Restore an archived task.\n\nImport\n\n• Start an import from the first tip.',
  );
});

test('keeps a mixed heading with its bullets that name no other platform', () => {
  const markdown = '### Sync and Android\n\n- Sync keeps both changes.\n- On Android, x.';

  assert.equal(
    buildMsStoreReleaseNotes(markdown),
    'Sync and Android\n\n• Sync keeps both changes.',
  );
});

test('drops a section for a comma-and list of other platforms', () => {
  const markdown =
    '### Android, iOS, and Linux\n\n- Larger touch targets.\n\n### Fixes\n\n- Faster start.';

  assert.equal(buildMsStoreReleaseNotes(markdown), 'Fixes\n\n• Faster start.');
});

test('drops the "Full Changelog" link when no Contributors section precedes it', () => {
  const markdown =
    '### Fixes\n\n- Faster start.\n\n**Full Changelog**: https://example.com/compare/v1...v2';

  assert.equal(buildMsStoreReleaseNotes(markdown), 'Fixes\n\n• Faster start.');
});
