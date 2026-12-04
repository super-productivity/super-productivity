#!/usr/bin/env node
// Fill the <description> of a release in the Flathub metainfo from the
// "Highlights" of the GitHub release notes.
//
// Usage: node tools/flathub-release-description.js <metainfo.xml> <version> <notesFile>
//   Reads the markdown release notes from <notesFile> and upserts
//   <release version="<version>"><description>...</description></release>.

const fs = require('fs');

const DOWNLOADS_NOTE_PATTERN = /^\s*for all current downloads/i;
const MAX_ITEMS = 10;

const escapeXml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const stripMarkdown = (text) =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// Bullets under the "Highlights" heading; falls back to all bullets when the
// notes have no such heading (grouped Features/Fixes notes).
const extractHighlights = (markdown) => {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s*highlights\s*$/i.test(l.trim()));
  let scope = lines;
  if (start !== -1) {
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^#{1,6}\s/.test(l));
    scope = end === -1 ? rest : rest.slice(0, end);
  }
  return scope
    .filter((l) => /^\s*[-*]\s+/.test(l) && !DOWNLOADS_NOTE_PATTERN.test(l))
    .map((l) => stripMarkdown(l.replace(/^\s*[-*]\s+/, '')))
    .filter(Boolean)
    .slice(0, MAX_ITEMS);
};

const buildDescription = (items, indent) => {
  const i1 = `${indent}  `;
  const i2 = `${i1}  `;
  const lis = items.map((t) => `${i2}  <li>${escapeXml(t)}</li>`).join('\n');
  return `${i1}<description>\n${i2}<ul>\n${lis}\n${i2}</ul>\n${i1}</description>`;
};

const updateMetainfo = (xml, version, items) => {
  const escVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const releaseRe = new RegExp(
    `([ \\t]*)<release\\b[^>]*\\bversion="${escVersion}"[^>]*?(/>|>[\\s\\S]*?</release>)`,
  );
  const match = xml.match(releaseRe);
  if (!match) {
    throw new Error(`No <release> for version ${version} in metainfo`);
  }
  const indent = match[1];
  const openTag = match[0].match(/<release\b[^>]*?(?=\/?>)/)[0];
  const description = buildDescription(items, indent);
  const replacement = `${indent}${openTag.trimStart()}>\n${description}\n${indent}</release>`;
  return xml.replace(releaseRe, () => replacement);
};

const main = () => {
  const [metainfoPath, version, notesFile] = process.argv.slice(2);
  if (!metainfoPath || !version || !notesFile) {
    console.error(
      'Usage: flathub-release-description.js <metainfo> <version> <notesFile>',
    );
    process.exit(2);
  }
  const items = extractHighlights(fs.readFileSync(notesFile, 'utf8'));
  if (items.length === 0) {
    console.log('No highlights found; leaving metainfo unchanged.');
    return;
  }
  const xml = fs.readFileSync(metainfoPath, 'utf8');
  fs.writeFileSync(metainfoPath, updateMetainfo(xml, version, items));
  console.log(`Wrote ${items.length} highlight(s) for ${version}.`);
};

if (require.main === module) {
  main();
}

module.exports = { extractHighlights, updateMetainfo };
