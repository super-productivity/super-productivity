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
 *
 * This finds changes that an honest author did not think about. It is no wall against a
 * hostile one, who can always write code that no pattern knows. That is why people get
 * onto the list for automatic merging by name, see FIX_AUTO_MERGE in the workflow.
 */

const MAX_APP_LINES = 60;
// GitHub lists at most 3000 files, and a small fix needs far fewer.
const MAX_FILES = 20;

const UNIT_TEST = /^src\/app\/.*\.spec\.ts$/;
const E2E_TEST = /^e2e\/tests\/.*\.spec\.ts$/;
const DOCS_FILE = /^docs\/wiki\/.*\.md$/;
const APP_FILE = /^src\/app\/(features|ui|pages|core-ui|util)\/.*\.ts$/;

// Inside the app folders above, but never merged unattended.
const OWNED_BY_MAINTAINER = [
  // A reducer change alters what released clients make of the same operations;
  // actions, effects and models are the sync wire and the data on disk.
  [/\/store\/(?!.*\.selectors\.ts$)/, 'synced or stored data'],
  [/(reducer|actions?|effects?|model)\b[^/]*$/i, 'synced or stored data'],
  [
    /(^|[/.-])(sync|archive|migrations?|persistence|backup)([/.-]|$)/i,
    'synced or stored data',
  ],
  [/^src\/app\/features\/(android|ios|mobile|widget)\//, 'the phone apps'],
  [/(^|[/.-])(electron|ipc|android|ios|capacitor)([/.-]|$)/i, 'a native app'],
  [/^src\/app\/features\/config\//, 'settings, defaults or shortcuts'],
  [
    /(default|shortcut|keyboard|constants?|\.const\b)[^/]*$/i,
    'settings, defaults or shortcuts',
  ],
];

// What a changed line of app code may not hold.
const SENSITIVE_LINES = [
  [/\bDEFAULT_|\bdefault[A-Z]/, 'changes a default'],
  [
    /HostListener|addEventListener|fromEvent|key(down|up|press)|KeyboardEvent/i,
    'changes a key or gesture',
  ],
  [
    /^\s*(template|styles|host)\s*:|HostBinding|^\s*['"][[(@]/,
    'can change how the app looks',
  ],
  [
    /\b(eval|Function|fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts|bypassSecurityTrust\w*|innerHTML|outerHTML|insertAdjacentHTML|createElement|Image|localStorage|indexedDB|_?[hH]ttp\w*|cookie|ea|eslint-disable|ts-ignore|ts-expect-error)\b|\bimport\s*\(|\.src\b|\/\/[\w-]+\.\w/,
    'touches network, storage, HTML or lint-exception code',
  ],
];

const INLINE_TEMPLATE = /\btemplate\s*:\s*`/;
const SILENCED_TEST =
  /\b(xit|xdescribe|fit|fdescribe|pending)\s*\(|\.(skip|only|fixme|fail)\b/;
// A browser test is Node code, which later runs on master too.
const NODE_CODE = /\bnode:|\b(require|process|child_process|globalThis)\b|\bimport\s*\(/;
const NEW_TEST = /^\s*(it|test)\s*\(/;
const IMPORT = /^\s*(import\s+[\w{*'"]|\} from ')/;
const STARTS_TEST = /^\s*(it|test|describe|test\.describe)\s*\(/;

const linesOf = (file) => {
  const added = [];
  const removed = [];
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
};

const isCode = (line) => !/^\s*(\/\/.*|\/?\*.*)?$/.test(line);

/** Whether an existing test file only gains imports and whole tests of its own. */
const onlyAddsTests = (patch) => {
  let isInBlock = false;
  for (const line of patch.split('\n')) {
    const text = line.slice(1);
    if (line.startsWith('-') && isCode(text) && !IMPORT.test(text)) return false;
    if (!line.startsWith('+')) isInBlock = false;
    else if (!isInBlock && isCode(text)) {
      if (STARTS_TEST.test(text)) isInBlock = true;
      else if (!IMPORT.test(text)) return false;
    }
  }
  return true;
};

/** Whether a changed browser test could do more on a CI runner than use the app. */
const hasNodeCode = (file) =>
  /^e2e\//.test(file.filename) &&
  (!file.patch ||
    linesOf(file).added.some(
      (line) => NODE_CODE.test(line) || /\bfrom '(?!\.|@playwright\/test')/.test(line),
    ));

/**
 * @param {Array<{filename: string, status: string, additions: number, deletions: number, patch?: string}>} files
 * @param {(path: string) => string | null} readMaster content of a file on master
 * @returns {string[]} why the fix goes to the maintainer; empty if it may merge unattended
 */
const reasonsForMaintainer = (files, readMaster) => {
  if (files.length > MAX_FILES) {
    return [`changes ${files.length} files (limit ${MAX_FILES})`];
  }
  const reasons = new Set();
  let appLines = 0;
  let hasNewTest = false;

  for (const file of files) {
    const { filename: path, status } = file;
    if (status !== 'added' && status !== 'modified') {
      reasons.add(`deletes or moves \`${path}\``);
      continue;
    }
    // Missing for a large change, and for one that Git takes for binary: a single
    // NUL byte in a comment hides everything else in the file.
    if (!file.patch) {
      reasons.add(`has a change that GitHub does not show (\`${path}\`)`);
      continue;
    }
    const isChanged = status === 'modified';
    const { added, removed } = linesOf(file);

    if (UNIT_TEST.test(path) || E2E_TEST.test(path)) {
      if (isChanged && !onlyAddsTests(file.patch)) {
        reasons.add(`changes an existing test (\`${path}\`)`);
      }
      if (added.some((line) => SILENCED_TEST.test(line))) {
        reasons.add(`switches a test off (\`${path}\`)`);
      }
      if (hasNodeCode(file)) {
        reasons.add(`has a test that does more than use the app (\`${path}\`)`);
      }
      hasNewTest ||= added.some((line) => NEW_TEST.test(line));
    } else if (DOCS_FILE.test(path)) {
      if (removed.length) reasons.add(`changes what the docs say (\`${path}\`)`);
    } else if (/\.(scss|css|html)$/.test(path)) {
      reasons.add(`can change how the app looks (\`${path}\`)`);
    } else if (!APP_FILE.test(path)) {
      reasons.add(`touches \`${path}\``);
    } else {
      const owned = OWNED_BY_MAINTAINER.find(([pattern]) => pattern.test(path));
      if (owned) reasons.add(`touches ${owned[1]} (\`${path}\`)`);
      const changed = [...added, ...removed].filter((line) => !IMPORT.test(line));
      for (const [pattern, what] of SENSITIVE_LINES) {
        if (changed.some((line) => pattern.test(line)))
          reasons.add(`${what} (\`${path}\`)`);
      }
      if (INLINE_TEMPLATE.test(readMaster(path) ?? '')) {
        reasons.add(`can change how the app looks (\`${path}\`)`);
      }
      appLines += added.length + removed.length;
    }
  }

  if (!appLines) reasons.add('changes no app code');
  if (appLines > MAX_APP_LINES) {
    reasons.add(`changes ${appLines} lines of app code (limit ${MAX_APP_LINES})`);
  }
  if (!hasNewTest) reasons.add('adds no test for the bug');
  return [...reasons];
};

module.exports = { MAX_APP_LINES, hasNodeCode, reasonsForMaintainer };
