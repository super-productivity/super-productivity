#!/usr/bin/env node
// Writes "What's new in this version" into a Microsoft Store submission JSON
// (from `msstore submission get`) so CI can send it back with
// `msstore submission update`.
//
// Usage: node tools/ms-store-submission-notes.js <submission.json> [notes.md]
// Source: build/release-notes.md (committed with the release) unless given. Only
// the en-us listing is set; other languages keep their notes.

const fs = require('node:fs');
const path = require('node:path');
const { buildMsStoreReleaseNotes } = require('./ms-store-release-notes');

const DEFAULT_SOURCE_FILE = path.join(__dirname, '..', 'build', 'release-notes.md');
const LOCALE = 'en-us';

// msstore writes PascalCase properties (UpperCaseNamingPolicy); only the
// listing language key comes from the Store as-is, so match that loosely.
const findLocaleKey = (listings) =>
  Object.keys(listings || {}).find((k) => k.toLowerCase() === LOCALE);

/**
 * Returns a copy of the submission with the en-us release notes replaced.
 * @param {Record<string, unknown>} submission
 * @param {string} notes
 * @returns {Record<string, unknown>}
 */
const setReleaseNotes = (submission, notes) => {
  const copy = structuredClone(submission);
  const baseListing = copy.Listings?.[findLocaleKey(copy.Listings)]?.BaseListing;
  if (!baseListing) {
    throw new Error(`Submission has no ${LOCALE} listing to put release notes in.`);
  }
  baseListing.ReleaseNotes = notes;
  return copy;
};

const main = () => {
  const [submissionFile, sourceFile = DEFAULT_SOURCE_FILE] = process.argv.slice(2);
  if (!submissionFile) {
    throw new Error(
      'Usage: node tools/ms-store-submission-notes.js <submission.json> [notes.md]',
    );
  }
  if (!fs.existsSync(sourceFile)) {
    console.warn(`::warning::No ${sourceFile}; leaving Store release notes unchanged.`);
    return;
  }
  const notes = buildMsStoreReleaseNotes(fs.readFileSync(sourceFile, 'utf8'));
  if (!notes) {
    console.warn(
      '::warning::Release notes are empty after processing; leaving them unchanged.',
    );
    return;
  }
  const submission = JSON.parse(fs.readFileSync(submissionFile, 'utf8'));
  const updated = setReleaseNotes(submission, notes);
  fs.writeFileSync(submissionFile, JSON.stringify(updated), 'utf8');
  console.log(`Set ${LOCALE} Store release notes (${notes.length} chars).`);
};

if (require.main === module) {
  main();
}

module.exports = { setReleaseNotes };
