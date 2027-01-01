/**
 * Decides, without a model, whether a fix may be merged without the maintainer.
 *
 * Used by .github/workflows/contributor-fixes.yml and bug-fixer.yml. The input
 * is the file list of a pull request as the GitHub API returns it
 * (`GET /pulls/N/files`), so nothing in the pull request is ever executed.
 *
 * The rule behind every check: what the tests, the docs, the UI text or the
 * defaults of `master` say is behavior somebody wanted. A fix that has to change
 * one of them may still be right, but that is the maintainer's call. An allowlist
 * rather than a denylist, so an unknown path goes to the maintainer too.
 */

const MAX_APP_LINES = 60;

const TEST_FILE = /^(src\/app\/.*\.spec\.ts|e2e\/tests\/.*\.spec\.ts)$/;
const DOCS_FILE = /^docs\/wiki\/.*\.md$/;
const UI_TEXT_FILE = 'src/assets/i18n/en.json';
// `t.const.ts` only holds the keys of en.json.
const KEYS_FILE = 'src/app/t.const.ts';
const APP_FILE = /^src\/app\/(features|ui|pages|core-ui|util)\/.*\.ts$/;

// Inside the app folders above, but never merged unattended.
const OWNED_BY_MAINTAINER = [
  // A reducer change alters what released clients make of the same operations;
  // actions, effects and models are the sync wire and the data on disk.
  [/\.(reducer|meta-reducer|actions|effects|model)\.ts$/, 'synced or stored data'],
  [
    /(^|[/.-])(sync|archive|migrations?|persistence|backup)([/.-]|$)/i,
    'synced or stored data',
  ],
  [/^src\/app\/features\/(android|ios|mobile|widget)\//, 'the phone apps'],
  [/(^|[/.-])(electron|ipc|android|ios|capacitor)([/.-]|$)/i, 'a native app'],
  [/^src\/app\/features\/config\//, 'settings, defaults or shortcuts'],
  [/(default|shortcut|keyboard)[^/]*$/i, 'settings, defaults or shortcuts'],
];

// A small fix by a stranger has no business adding these unattended.
const SENSITIVE_CODE =
  /\b(eval|Function|fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|bypassSecurityTrust\w*|innerHTML|outerHTML|insertAdjacentHTML|localStorage|indexedDB|HttpClient|document\.cookie|window\.ea|eslint-disable|ts-ignore|ts-expect-error)\b|\bimport\s*\(|https?:\/\//;

const SILENCED_TEST = /\b(xit|xdescribe|fit|fdescribe)\s*\(|\.(skip|only|fixme|fail)\b/;
const NEW_TEST = /^\s*(it|test)\s*\(/;
const INLINE_LOOK = /^\s*(template|styles|host)\s*:/;

const linesOf = (file) => {
  const added = [];
  const removed = [];
  for (const line of (file.patch || '').split('\n')) {
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
};

/** Removed lines that do not come back elsewhere in the file, without imports. */
const lostLines = ({ added, removed }) => {
  const back = new Map();
  for (const line of added) back.set(line.trim(), (back.get(line.trim()) || 0) + 1);
  return removed.filter((line) => {
    const text = line.trim();
    if (!text || /^(import\b|\} from ')/.test(text)) return false;
    const left = back.get(text) || 0;
    if (left) back.set(text, left - 1);
    return !left;
  });
};

const jsonEntries = (lines) =>
  lines.map((line) => line.match(/^\s*("[^"]+"\s*:\s*".*?"),?\s*$/)?.[1]).filter(Boolean);

/**
 * @param {Array<{filename: string, status: string, additions: number, deletions: number, patch?: string}>} files
 * @returns {string[]} why the fix goes to the maintainer; empty if it may merge unattended
 */
const reasonsForMaintainer = (files) => {
  const reasons = new Set();
  let appLines = 0;
  let hasNewTest = false;

  for (const file of files) {
    const { filename: path, status } = file;
    const isChanged = status === 'modified';
    const lines = linesOf(file);

    if (status !== 'added' && status !== 'modified') {
      reasons.add(`deletes or moves \`${path}\``);
      continue;
    }
    // GitHub leaves the patch out when it is too large or binary.
    if (!file.patch && file.additions + file.deletions !== 0) {
      reasons.add(`has a change that is too large to check in \`${path}\``);
      continue;
    }

    if (TEST_FILE.test(path)) {
      if (isChanged && lostLines(lines).length) {
        reasons.add(`changes what an existing test expects (\`${path}\`)`);
      }
      if (lines.added.some((line) => SILENCED_TEST.test(line))) {
        reasons.add(`switches a test off (\`${path}\`)`);
      }
      hasNewTest ||= lines.added.some((line) => NEW_TEST.test(line));
    } else if (DOCS_FILE.test(path)) {
      if (isChanged && lostLines(lines).length) {
        reasons.add(`changes what the docs say (\`${path}\`)`);
      }
    } else if (path === UI_TEXT_FILE) {
      const kept = new Set(jsonEntries(lines.added));
      if (jsonEntries(lines.removed).some((entry) => !kept.has(entry))) {
        reasons.add('changes or removes existing text in the app');
      }
    } else if (path === KEYS_FILE) {
      if (lostLines(lines).length) reasons.add('removes a text key');
    } else if (/\.(scss|css|html)$/.test(path)) {
      reasons.add(`can change how the app looks (\`${path}\`), which no test sees`);
    } else if (!APP_FILE.test(path)) {
      reasons.add(`touches \`${path}\``);
    } else {
      const owned = OWNED_BY_MAINTAINER.find(([pattern]) => pattern.test(path));
      if (owned) reasons.add(`touches ${owned[1]} (\`${path}\`)`);
      if ([...lines.added, ...lines.removed].some((line) => INLINE_LOOK.test(line))) {
        reasons.add(`can change how the app looks (\`${path}\`), which no test sees`);
      }
      if (lines.added.some((line) => SENSITIVE_CODE.test(line))) {
        reasons.add(`adds network, storage, HTML or lint-exception code (\`${path}\`)`);
      }
      appLines += file.additions + file.deletions;
    }
  }

  if (!appLines) reasons.add('changes no app code');
  if (appLines > MAX_APP_LINES) {
    reasons.add(`changes ${appLines} lines of app code (limit ${MAX_APP_LINES})`);
  }
  if (!hasNewTest) reasons.add('adds no test for the bug');
  return [...reasons];
};

module.exports = { MAX_APP_LINES, reasonsForMaintainer };
