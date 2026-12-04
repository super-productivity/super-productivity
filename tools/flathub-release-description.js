#!/usr/bin/env node
// Fill the <description> of a release in the Flathub metainfo from the
// sections and bullets of the GitHub release notes (Contributors excluded).
//
// Usage: node tools/flathub-release-description.js <metainfo.xml> <version> <notesFile>
//   <version> must match the metainfo entry verbatim (e.g. "v20.2.0").

const fs = require('fs');

const DOWNLOADS_NOTE_PATTERN = /^\s*for all current downloads/i;

const escapeXml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const stripMarkdown = (text) =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

// Sections (heading + bullets) of the release notes, up to the Contributors
// headings. Bullets before any heading are kept under a null heading.
const extractSections = (markdown) => {
  const sections = [];
  let current = { heading: null, items: [] };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.trim().match(/^#{1,6}\s+(.+?)\s*$/);
    if (heading) {
      if (/contributors/i.test(heading[1])) {
        break;
      }
      sections.push(current);
      current = { heading: stripMarkdown(heading[1]), items: [] };
      continue;
    }
    if (/^\s*[-*]\s+/.test(line) && !DOWNLOADS_NOTE_PATTERN.test(line)) {
      const text = stripMarkdown(line.replace(/^\s*[-*]\s+/, ''));
      if (text) {
        current.items.push(text);
      }
    }
  }
  sections.push(current);
  return sections.filter((s) => s.items.length > 0);
};

const buildDescription = (sections, indent) => {
  const i1 = `${indent}  `;
  const body = sections
    .map(({ heading, items }) => {
      const p = heading ? `${i1}  <p>${escapeXml(heading)}</p>\n` : '';
      const lis = items.map((t) => `${i1}    <li>${escapeXml(t)}</li>`).join('\n');
      return `${p}${i1}  <ul>\n${lis}\n${i1}  </ul>`;
    })
    .join('\n');
  return `${i1}<description>\n${body}\n${i1}</description>`;
};

// Only fills an empty or missing <description>, so a hand-edited one survives
// a workflow re-run.
const updateMetainfo = (xml, version, sections) => {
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
  const replacement = `${indent}${openTag.trimStart()}>${restTrimmed.startsWith('\n') ? '\n' : restTrimmed}${buildDescription(sections, indent)}\n${indent}</release>`;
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
  const sections = extractSections(fs.readFileSync(notesFile, 'utf8'));
  if (sections.length === 0) {
    console.log('No release notes bullets found; leaving metainfo unchanged.');
    return;
  }
  const xml = fs.readFileSync(metainfoPath, 'utf8');
  const updated = updateMetainfo(xml, version, sections);
  if (updated === null) {
    console.log(`Description for ${version} already filled; leaving it.`);
    return;
  }
  fs.writeFileSync(metainfoPath, updated);
  console.log(`Wrote ${sections.length} section(s) for ${version}.`);
};

if (require.main === module) {
  main();
}

module.exports = { extractSections, updateMetainfo };
