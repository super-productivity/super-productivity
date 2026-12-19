// Derive the plain-text "What's new in this version" for the Microsoft Store
// (Partner Center) from a GitHub release body.
//
// Partner Center caps the field at 1500 characters (textarea#releaseNotes
// maxlength, checked 2026-12). Store users run the Windows build, so lines that
// only concern other platforms and the contributor credits are dropped first;
// if it is still too long, whole lines are cut from the end so the text never
// stops mid-sentence.

const {
  dropEmptyHeadings,
  stripEmoji,
  toPlainText,
  truncateToMaxChars,
} = require('./prepare-appstore-release-notes');

const MAX_CHARS = 1500;

// Matched as whole words; a false positive only drops a line a Windows user would
// rarely miss, a false negative wastes part of the 1500-character budget.
const NON_WINDOWS_PATTERNS = [
  /\bandroid\b/i,
  /\bios\b/i,
  /\biphone\b/i,
  /\bipad\b/i,
  /\bmacos\b/i,
  /\bmac\b/i,
  /\blinux\b/i,
  /\b(wayland|x11|gnome|kde)\b/i,
  /\bflatpak\b/i,
  // Not a bare "snap": that is also an ordinary verb ("no longer snap back").
  /\bsnap(craft| (install|packag\w*|revisions?|store))\b/i,
  /\bappimage\b/i,
  /\bphones?\b/i,
];

const isHeading = (line) => /^\s*#{1,6}\s/.test(line);

// After toPlainText, a heading is a non-bullet line that starts a block (first
// line or after a blank line). Only applied to the last line left by a cut.
const isPlainHeading = (lines, i) =>
  !lines[i].startsWith('• ') && (i === 0 || lines[i - 1].trim() === '');

// Drops the "Contributors" section: GitHub handles mean nothing in the Store.
const dropContributors = (lines) => {
  let inContributors = false;
  return lines.filter((line) => {
    if (isHeading(line)) {
      inContributors = /contributors/i.test(line);
    }
    return !inContributors;
  });
};

const mentionsOnlyOtherPlatforms = (line) =>
  !/\bwindows\b/i.test(line) && NON_WINDOWS_PATTERNS.some((re) => re.test(line));

// Drops lines that only concern other platforms, then the headings they emptied.
const dropNonWindowsLines = (lines) =>
  dropEmptyHeadings(lines.filter((line) => !mentionsOnlyOtherPlatforms(line)));

// Keeps whole lines while they fit, then drops a heading the cut left bare; a
// lone over-long first line is hard-cut. Counts UTF-16 units (.length) because
// that is what the textarea's maxlength counts.
const fitWholeLines = (text, maxChars = MAX_CHARS) => {
  if (text.length <= maxChars) {
    return text;
  }
  const kept = [];
  for (const line of text.split('\n')) {
    if ([...kept, line].join('\n').length > maxChars) {
      break;
    }
    kept.push(line);
  }
  while (
    kept.length &&
    (kept.at(-1).trim() === '' || isPlainHeading(kept, kept.length - 1))
  ) {
    kept.pop();
  }
  return kept.join('\n').trim() || truncateToMaxChars(text, maxChars);
};

/**
 * Converts a GitHub release body (markdown) to Partner Center "What's new" text.
 * @param {string} markdown
 * @returns {string} plain text, at most MAX_CHARS UTF-16 units
 */
const buildMsStoreReleaseNotes = (markdown) => {
  // GitHub returns release bodies with CRLF; "\r" lines would defeat the
  // blank-line collapsing in toPlainText.
  const normalized = stripEmoji(markdown.replace(/\r\n?/g, '\n'));
  const lines = dropNonWindowsLines(dropContributors(normalized.split('\n')));
  // Backticks render literally in the plain-text Store field.
  return fitWholeLines(toPlainText(lines.join('\n')).replace(/`/g, ''));
};

module.exports = { buildMsStoreReleaseNotes, fitWholeLines };
