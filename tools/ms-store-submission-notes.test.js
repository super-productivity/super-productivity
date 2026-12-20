const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { setReleaseNotes } = require('./ms-store-submission-notes');

test('sets en-us release notes in PascalCase submission JSON', () => {
  const submission = {
    Id: '1',
    Listings: {
      'en-us': { BaseListing: { Title: 'Super Productivity', ReleaseNotes: 'old' } },
      de: { BaseListing: { ReleaseNotes: 'alt' } },
    },
  };

  const result = setReleaseNotes(submission, 'new notes');

  assert.deepEqual(result, {
    Id: '1',
    Listings: {
      'en-us': {
        BaseListing: { Title: 'Super Productivity', ReleaseNotes: 'new notes' },
      },
      de: { BaseListing: { ReleaseNotes: 'alt' } },
    },
  });
  // input stays untouched
  assert.equal(submission.Listings['en-us'].BaseListing.ReleaseNotes, 'old');
});

test('adds ReleaseNotes when the en-US listing has none', () => {
  const submission = { Listings: { 'en-US': { BaseListing: { Title: 'SP' } } } };

  assert.deepEqual(setReleaseNotes(submission, 'notes'), {
    Listings: { 'en-US': { BaseListing: { Title: 'SP', ReleaseNotes: 'notes' } } },
  });
});

test('throws when the submission has no en-us listing', () => {
  assert.throws(
    () => setReleaseNotes({ Listings: { de: { BaseListing: {} } } }, 'x'),
    /en-us/,
  );
});

test('CLI writes Windows-relevant notes from the markdown into the submission file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-store-notes-'));
  const file = path.join(dir, 'submission.json');
  const notesFile = path.join(dir, 'notes.md');
  fs.writeFileSync(file, JSON.stringify({ Listings: { 'en-us': { BaseListing: {} } } }));
  fs.writeFileSync(notesFile, '## Fixes\n\n- Fix the timer\n');

  execFileSync(process.execPath, [
    path.join(__dirname, 'ms-store-submission-notes.js'),
    file,
    notesFile,
  ]);

  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.rmSync(dir, { recursive: true });
  assert.match(written.Listings['en-us'].BaseListing.ReleaseNotes, /Fix the timer/);
});
