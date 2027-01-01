#!/usr/bin/env node
// Fill the <description> of a release in the Flathub metainfo from the
// bullets of the GitHub release notes: desktop-only, flat, capped, no Contributors.
// A Highlights section is used whole; notes without one are round-robin.
//
// Usage: node tools/flathub-release-description.js <metainfo.xml> <version> <notesFile>
//   <version> must match the metainfo entry verbatim (e.g. "v20.2.0").

const fs = require('fs');

const { stripOtherPlatformLines } = require('./prepare-appstore-release-notes');

const MAX_ITEMS = 6;
const DOWNLOADS_NOTE_PATTERN = /^\s*for all current downloads/i;

const escapeXml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const stripMarkdown = (text) =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// Desktop-only notes: sections and lines naming these platforms are dropped.
const EXCLUDED_PLATFORM_PATTERNS = [
  /\bandroid\b/i,
  /\bios\b/i,
  /\biphone\b/i,
  /\bipad\b/i,
  /\bmobile\b/i,
];

// Drop whole sections whose heading names an excluded platform; the shared
// line filter alone would leave their bullets behind under the previous heading.
const dropExcludedSections = (markdown, patterns) => {
  let skipping = false;
  return markdown
    .split(/\r?\n/)
    .filter((line) => {
      if (/^#{1,6}\s/.test(line.trim())) {
        skipping = patterns.some((re) => re.test(line));
      }
      return !skipping;
    })
    .join('\n');
};

// A release that opens with a Highlights section already curates what to show.
// Older notes have no such section: round-robin across the rest so one long
// section cannot crowd out later ones.
const HIGHLIGHTS_HEADING = /^#{1,6}\s+highlights\s*$/i;

const takeRoundRobin = (sections, maxItems) => {
  const items = [];
  for (let round = 0; items.length < maxItems; round++) {
    let added = false;
    for (const section of sections) {
      if (round < section.length && items.length < maxItems) {
        items.push(section[round]);
        added = true;
      }
    }
    if (!added) {
      break;
    }
  }
  return items;
};

// Flat list of bullets up to the Contributors headings, without other-platform
// lines, capped at `maxItems`.
const extractItems = (
  markdown,
  { platformPatterns = EXCLUDED_PLATFORM_PATTERNS, maxItems = MAX_ITEMS } = {},
) => {
  const sections = [];
  const highlights = [];
  let current = [];
  let inHighlights = false;
  const flush = () => {
    if (current.length === 0) {
      return;
    }
    if (inHighlights) {
      highlights.push(...current);
    } else {
      sections.push(current);
    }
    current = [];
  };
  const kept = stripOtherPlatformLines(
    dropExcludedSections(markdown, platformPatterns),
    () => {},
    platformPatterns,
  );
  for (const line of kept.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^#{1,6}\s/.test(trimmed)) {
      if (/^#{1,6}\s.*contributors/i.test(trimmed)) {
        break;
      }
      flush();
      inHighlights = HIGHLIGHTS_HEADING.test(trimmed);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line) && !DOWNLOADS_NOTE_PATTERN.test(line)) {
      const text = stripMarkdown(line.replace(/^\s*[-*]\s+/, ''));
      if (text) {
        current.push(text);
      }
    }
  }
  flush();
  if (highlights.length > 0) {
    return highlights.slice(0, maxItems);
  }
  return takeRoundRobin(sections, maxItems);
};

const buildDescription = (items, indent) => {
  const i1 = `${indent}  `;
  const lis = items.map((t) => `${i1}    <li>${escapeXml(t)}</li>`).join('\n');
  return `${i1}<description>\n${i1}  <ul>\n${lis}\n${i1}  </ul>\n${i1}</description>`;
};

// Only fills an empty or missing <description>, so a hand-edited one survives
// a workflow re-run.
const updateMetainfo = (xml, version, items) => {
  const escVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const releaseRe = new RegExp(
    `([ \\t]*)(<release\\b[^>]*\\bversion="${escVersion}"[^>]*?)(/>|>([\\s\\S]*?)</release>)`,
  );
  const match = xml.match(releaseRe);
  if (!match) {
    throw new Error(`No <release> for version ${version} in metainfo`);
  }
  const [whole, indent, openTag, , inner = ''] = match;
  const existing = inner.match(/<description\b[^>]*?(?:\/>|>([\s\S]*?)<\/description>)/);
  if (existing && (existing[1] ?? '').trim()) {
    return null;
  }
  const rest = inner.replace(
    /\s*<description\b[^>]*?(?:\/>|>[\s\S]*?<\/description>)/,
    '',
  );
  const restTrimmed = rest.trim() ? `${rest.replace(/\s+$/, '')}\n` : '\n';
  const restPrefix = /^\r?\n/.test(restTrimmed) ? restTrimmed : `\n${restTrimmed}`;
  const replacement = `${indent}${openTag.trimStart()}>${restPrefix}${buildDescription(items, indent)}\n${indent}</release>`;
  return xml.replace(whole, () => replacement);
};

const main = () => {
  const [metainfoPath, version, notesFile] = process.argv.slice(2);
  if (!metainfoPath || !version || !notesFile) {
    console.error(
      'Usage: flathub-release-description.js <metainfo> <version> <notesFile>',
    );
    process.exit(2);
  }
  const items = extractItems(fs.readFileSync(notesFile, 'utf8'));
  if (items.length === 0) {
    console.log('No release notes bullets found; leaving metainfo unchanged.');
    return;
  }
  const xml = fs.readFileSync(metainfoPath, 'utf8');
  const updated = updateMetainfo(xml, version, items);
  if (updated === null) {
    console.log(`Description for ${version} already filled; leaving it.`);
    return;
  }
  fs.writeFileSync(metainfoPath, updated);
  console.log(`Wrote ${items.length} bullet(s) for ${version}.`);
};

if (require.main === module) {
  main();
}

module.exports = { extractItems, updateMetainfo };
