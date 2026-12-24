const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

require('ts-node/register/transpile-only');

const openUrlPath = path.resolve(__dirname, 'open-url.ts');
const originalModuleLoad = Module._load;

let openPathCalls = [];
let openExternalCalls = [];

const installMocks = () => {
  openPathCalls = [];
  openExternalCalls = [];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        shell: {
          openPath: (p) => {
            openPathCalls.push(p);
            return Promise.resolve('');
          },
          openExternal: (url) => {
            openExternalCalls.push(url);
            return Promise.resolve();
          },
        },
      };
    }
    return originalModuleLoad.call(this, request, parent, isMain);
  };
};

const restoreMocks = () => {
  Module._load = originalModuleLoad;
};

const loadModule = () => {
  delete require.cache[openUrlPath];
  installMocks();
  try {
    return require(openUrlPath);
  } finally {
    restoreMocks();
  }
};

test('isLocalFileUrl detects local file: URLs (case-insensitive, leading space)', () => {
  const { isLocalFileUrl } = loadModule();
  assert.equal(isLocalFileUrl('file:///D:/x'), true);
  assert.equal(isLocalFileUrl('FILE:///D:/x'), true);
  assert.equal(isLocalFileUrl('  file:///D:/x'), true);
  assert.equal(isLocalFileUrl('https://example.com'), false);
  assert.equal(isLocalFileUrl('C:\\Projects\\x'), false);
  assert.equal(isLocalFileUrl('/home/x'), false);
});

// NOTE: these decode tests run on Linux CI, where fileURLToPath returns POSIX
// form ("/D:/Projects/Grüne") and does NOT do the drive-letter + backslash
// conversion ("D:\\Projects\\Grüne") that is the actual Windows behavior. They
// verify percent-decoding (the mechanism that was broken); the Windows-specific
// path conversion relies on Node's documented cross-platform fileURLToPath
// contract and can only be confirmed on-device.
test('openLocalPath decodes non-ASCII chars in a file: URL (issue #8695)', () => {
  const { openLocalPath } = loadModule();
  // The umlaut arrives percent-encoded from the WHATWG URL parser (ü → %C3%BC).
  openLocalPath('file:///D:/Projects/Gr%C3%BCne');
  assert.equal(openPathCalls.length, 1);
  // openPath must receive the DECODED name, never the literal %-escape that
  // ShellExecute would treat as the folder name.
  assert.ok(openPathCalls[0].includes('Grüne'), openPathCalls[0]);
  assert.ok(!openPathCalls[0].includes('%C3%BC'), openPathCalls[0]);
});

test('openLocalPath decodes spaces in a file: URL (issue #8695)', () => {
  const { openLocalPath } = loadModule();
  openLocalPath('file:///D:/Projects/Another%20One');
  assert.equal(openPathCalls.length, 1);
  assert.ok(openPathCalls[0].includes('Another One'), openPathCalls[0]);
  assert.ok(!openPathCalls[0].includes('%20'), openPathCalls[0]);
});

test('openLocalPath accepts a raw (unencoded) file: URL with backslashes', () => {
  const { openLocalPath } = loadModule();
  openLocalPath('file:///D:\\Projects\\Grüne');
  assert.equal(openPathCalls.length, 1);
  assert.ok(openPathCalls[0].includes('Grüne'), openPathCalls[0]);
});

test('openLocalPath passes a plain filesystem path through unchanged', () => {
  const { openLocalPath } = loadModule();
  openLocalPath('/home/user/Grüne Ordner/notes.txt');
  assert.deepEqual(openPathCalls, ['/home/user/Grüne Ordner/notes.txt']);
});

test('openLocalPath blocks executable file: URLs', () => {
  const { openLocalPath } = loadModule();
  openLocalPath('file:///C:/tmp/evil.exe');
  openLocalPath('file:///C:/tmp/evil.bat');
  assert.deepEqual(openPathCalls, []);
});

// Explorer's "Copy as path" quotes a path; the quote must not hide the extension.
test('openLocalPath blocks a quoted executable path', () => {
  const { openLocalPath } = loadModule();
  openLocalPath('"C:\\tmp\\evil.bat"');
  openLocalPath('C:\\tmp\\evil.bat"');
  openLocalPath('"C:\\tmp\\evil.exe". ');
  assert.deepEqual(openPathCalls, []);
});

test('openLocalPath blocks UNC paths', () => {
  const { openLocalPath } = loadModule();
  openLocalPath('\\\\host\\share\\file.txt');
  openLocalPath('//host/share/file.txt');
  assert.deepEqual(openPathCalls, []);
});

test('openLocalPath blocks a path-based UNC file: URL (four slashes)', () => {
  const { openLocalPath } = loadModule();
  // The OPEN_PATH sink has no isExternalUrlSchemeAllowed pre-gate, so
  // openLocalPath alone must block this NTLM-leak vector (GHSA-hr87-735w-hfq3):
  // file:////host/share decodes to //host/share, which isUncPath rejects.
  openLocalPath('file:////host/share');
  assert.deepEqual(openPathCalls, []);
});

test('openLocalPath blocks an executable hidden behind a percent-encoded dot', () => {
  const { openLocalPath } = loadModule();
  // fileURLToPath decodes %2E → "." so the executable guard sees the real
  // ".bat" extension. (Stricter than the old openExternal path, where the
  // encoded dot hid the extension.)
  openLocalPath('file:///C:/tmp/evil%2Ebat');
  assert.deepEqual(openPathCalls, []);
});

test('openLocalPath rejects a file: URL with a remote authority', () => {
  const { openLocalPath } = loadModule();
  // fileURLToPath throws for a remote authority on POSIX; on Windows it yields a
  // UNC path that isPathSafeToOpen then rejects. Either way: never opened.
  openLocalPath('file://host/share');
  assert.deepEqual(openPathCalls, []);
});

test('openLocalPath refuses URL-shaped values that are not file: (GHSA-hr87-735w-hfq3)', () => {
  const { openLocalPath } = loadModule();
  // openPath starts the registered protocol handler for these: Windows passes the
  // string to the shell, Linux to xdg-open.
  [
    'ms-msdt:/id PCWDiagnostic',
    'search-ms:query=x&crumb=location:\\\\host\\share',
    'MS-MSDT:/id',
    '  ms-msdt:/id',
    '\u0001ms-msdt:/id',
    'ms-\tmsdt:/id',
    '"ms-msdt:/id"',
    'shell:Startup',
    'javascript:alert(1)',
    'snapnote://note?uuid=94e74b4d',
    // Allowlisted schemes belong to openExternal, never to openPath.
    'https://example.com/a',
    'zotero://select/items/0_ABCD1234',
  ].forEach((value) => openLocalPath(value));
  assert.deepEqual(openPathCalls, []);
});

test('openLocalPath still opens drive, relative and POSIX paths', () => {
  const { openLocalPath } = loadModule();
  const paths = [
    'C:\\Projects\\notes.txt',
    'c:/Projects/notes.txt',
    'C:\\',
    'D:',
    // Explorer's "Copy as path" adds quotes.
    '"C:\\Projects\\notes.txt"',
    'notes.txt',
    './rel/notes.txt',
    '..\\rel\\notes.txt',
    '/home/user/notes.txt',
    // ":" is a legal POSIX filename character.
    '/home/user/Meeting 10:30.txt',
    './ms-msdt:notes.txt',
  ];
  paths.forEach((value) => openLocalPath(value));
  assert.deepEqual(openPathCalls, paths);
});

test('openPathOrAllowedUrl hands allowlisted URLs to openExternal unchanged', () => {
  const { openPathOrAllowedUrl } = loadModule();
  const urls = [
    'zotero://select/items/0_ABCD1234',
    'joplin://x-callback-url/openNote?id=abc123',
    'siyuan://blocks/20240101000000-abcdefg',
    'https://example.com',
  ];
  urls.forEach((url) => openPathOrAllowedUrl(url));
  assert.deepEqual(openExternalCalls, urls);
  assert.deepEqual(openPathCalls, []);
});

test('openPathOrAllowedUrl opens nothing for disallowed schemes', () => {
  const { openPathOrAllowedUrl } = loadModule();
  ['ms-msdt:/id', 'search-ms:query=x', 'claude://claude.ai/new?q=x'].forEach((url) =>
    openPathOrAllowedUrl(url),
  );
  assert.deepEqual(openExternalCalls, []);
  assert.deepEqual(openPathCalls, []);
});

test('openPathOrAllowedUrl sends paths and file: URLs through the openPath guards', () => {
  const { openPathOrAllowedUrl } = loadModule();
  openPathOrAllowedUrl('C:\\Projects\\notes.txt');
  openPathOrAllowedUrl('file:///home/user/a%20b.txt');
  openPathOrAllowedUrl('file:///home/user/evil.sh');
  assert.deepEqual(openPathCalls, ['C:\\Projects\\notes.txt', '/home/user/a b.txt']);
  assert.deepEqual(openExternalCalls, []);
});

test('OPEN_PATH IPC opens allowlisted URLs and paths, but no disallowed scheme', () => {
  const systemPath = path.resolve(__dirname, 'ipc-handlers/system.ts');
  const handlers = {};
  const opened = [];
  delete require.cache[systemPath];
  delete require.cache[openUrlPath];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: { on: (name, fn) => (handlers[name] = fn), handle: () => {} },
        shell: {
          openPath: async (p) => opened.push(['path', p]),
          openExternal: async (url) => opened.push(['external', url]),
        },
      };
    }
    if (request === '../main-window') {
      return { getWin: () => null };
    }
    return originalModuleLoad.call(this, request, parent, isMain);
  };
  try {
    require(systemPath).initSystemIpc();
  } finally {
    restoreMocks();
  }

  ['ms-msdt:/id', 'zotero://select/items/0_X', 'C:\\a.txt'].forEach((value) =>
    handlers.OPEN_PATH({}, value),
  );
  assert.deepEqual(opened, [
    ['external', 'zotero://select/items/0_X'],
    ['path', 'C:\\a.txt'],
  ]);
});

test('openPathOrAllowedUrl ignores non-string values instead of throwing', () => {
  const { openPathOrAllowedUrl } = loadModule();
  // Synced or imported data can hold anything; a throw here would quit the app.
  [undefined, null, 1, {}].forEach((value) => openPathOrAllowedUrl(value));
  assert.deepEqual(openPathCalls, []);
  assert.deepEqual(openExternalCalls, []);
});
