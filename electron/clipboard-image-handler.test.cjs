/**
 * Security test for CLIPBOARD_COPY_IMAGE_FILE source validation.
 * The copy source is renderer-supplied; only actual image files may be copied
 * (so a plugin/XSS can't copy a secret into the images dir and read it back).
 * Run with: npm run test:electron
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const Module = require('node:module');

require('ts-node/register/transpile-only');

const modPath = path.resolve(__dirname, 'clipboard-image-handler.ts');
const originalModuleLoad = Module._load;

let handlers = {};
let userDataDir;
let externalDir;
let clipboardText = '';

const installMocks = () => {
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: { handle: (channel, fn) => (handlers[channel] = fn) },
        app: { getPath: () => userDataDir },
        clipboard: {
          readImage: () => ({ isEmpty: () => true }),
          readText: () => clipboardText,
        },
      };
    }
    return originalModuleLoad.call(this, request, parent, isMain);
  };
};

const load = () => {
  delete require.cache[modPath];
  handlers = {};
  require(modPath).initClipboardImageHandlers();
};

test.beforeEach(() => {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cb-ud-'));
  externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cb-src-'));
  clipboardText = '';
  installMocks();
  load();
});

test.afterEach(() => {
  Module._load = originalModuleLoad;
  delete require.cache[modPath];
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.rmSync(externalDir, { recursive: true, force: true });
});

const imagesDir = () => path.join(userDataDir, 'clipboard-images');

test('CLIPBOARD_COPY_IMAGE_FILE refuses a non-image source file', async () => {
  const secret = path.join(externalDir, 'secret.txt');
  fs.writeFileSync(secret, 'topsecret');

  const result = await handlers['CLIPBOARD_COPY_IMAGE_FILE'](
    {},
    { basePath: imagesDir(), filePath: secret },
  );

  assert.equal(result, null, 'returns the error value');
  // Nothing copied into the images dir.
  const copied = fs.existsSync(imagesDir()) ? fs.readdirSync(imagesDir()) : [];
  assert.equal(copied.length, 0);
});

test('CLIPBOARD_COPY_IMAGE_FILE copies an actual image file', async () => {
  const src = path.join(externalDir, 'pic.png');
  fs.writeFileSync(src, 'pngbytes');

  const result = await handlers['CLIPBOARD_COPY_IMAGE_FILE'](
    {},
    { basePath: imagesDir(), filePath: src },
  );

  assert.ok(result && typeof result.id === 'string');
  assert.equal(fs.readdirSync(imagesDir()).length, 1);
});

// Records every source path the handler touches, so tests can prove a UNC path
// is refused before any filesystem access (which on Windows would open an SMB
// connection and leak the user's NTLM hash).
const trackFsCalls = (t) => {
  const touched = [];
  for (const fn of ['lstat', 'stat', 'copyFile', 'realpath']) {
    const orig = fs.promises[fn];
    fs.promises[fn] = (p, ...rest) => {
      touched.push(String(p));
      return orig.call(fs.promises, p, ...rest);
    };
    t.after(() => (fs.promises[fn] = orig));
  }
  const origRealpath = fs.realpathSync.native;
  fs.realpathSync.native = (p, ...rest) => {
    touched.push(String(p));
    return origRealpath(p, ...rest);
  };
  t.after(() => (fs.realpathSync.native = origRealpath));
  return touched;
};

const copy = (filePath) =>
  handlers['CLIPBOARD_COPY_IMAGE_FILE']({}, { basePath: imagesDir(), filePath });

const copiedFiles = () => (fs.existsSync(imagesDir()) ? fs.readdirSync(imagesDir()) : []);

test('CLIPBOARD_COPY_IMAGE_FILE refuses a UNC source without touching it', async (t) => {
  const touched = trackFsCalls(t);
  for (const unc of ['\\\\attacker\\share\\a.png', '//attacker/share/a.png']) {
    assert.equal(await copy(unc), null);
  }
  assert.deepEqual(
    touched.filter((p) => p.includes('attacker')),
    [],
    'no fs call on the UNC path',
  );
  assert.equal(copiedFiles().length, 0);
});

test('CLIPBOARD_COPY_IMAGE_FILE refuses an image-named symlink to a secret', async () => {
  const secret = path.join(externalDir, 'secret.txt');
  fs.writeFileSync(secret, 'topsecret');
  const link = path.join(externalDir, 'innocent.png');
  fs.symlinkSync(secret, link);

  assert.equal(await copy(link), null);
  assert.equal(copiedFiles().length, 0);
});

test('CLIPBOARD_COPY_IMAGE_FILE refuses a source inside userData', async () => {
  const bgDir = path.join(userDataDir, 'bg-images');
  fs.mkdirSync(bgDir);
  const cached = path.join(bgDir, 'deadbeef.png');
  fs.writeFileSync(cached, 'pngbytes');

  assert.equal(await copy(cached), null);
  assert.equal(copiedFiles().length, 0);
});

test('CLIPBOARD_COPY_IMAGE_FILE refuses a directory named like an image', async () => {
  const dir = path.join(externalDir, 'folder.png');
  fs.mkdirSync(dir);

  assert.equal(await copy(dir), null);
  assert.equal(copiedFiles().length, 0);
});

test('CLIPBOARD_LIST refuses a sibling userData subdir', async () => {
  const bgDir = path.join(userDataDir, 'bg-images');
  fs.mkdirSync(bgDir);
  fs.writeFileSync(path.join(bgDir, 'deadbeef.png'), 'pngbytes');

  const listed = await handlers['CLIPBOARD_IMAGE_LIST']({}, { basePath: bgDir });
  assert.deepEqual(listed, []);
  const loaded = await handlers['CLIPBOARD_IMAGE_LOAD'](
    {},
    { basePath: bgDir, imageId: 'deadbeef' },
  );
  assert.equal(loaded, null);
});

test('DELETE / GET_PATH / SAVE refuse a sibling userData subdir', async () => {
  const bgDir = path.join(userDataDir, 'bg-images');
  fs.mkdirSync(bgDir);
  const cached = path.join(bgDir, 'deadbeef.png');
  fs.writeFileSync(cached, 'pngbytes');
  const args = { basePath: bgDir, imageId: 'deadbeef' };

  assert.equal(await handlers['CLIPBOARD_IMAGE_GET_PATH']({}, args), null);
  assert.equal(await handlers['CLIPBOARD_IMAGE_DELETE']({}, args), false);
  assert.ok(fs.existsSync(cached), 'not deleted');
  await assert.rejects(() =>
    handlers['CLIPBOARD_IMAGE_SAVE'](
      {},
      { basePath: bgDir, fileName: 'deadbeef.png', base64Data: 'eA==' },
    ),
  );
  assert.equal(fs.readFileSync(cached, 'utf8'), 'pngbytes', 'not overwritten');
});

test('CLIPBOARD_GET_FILE_PATHS handles filenames with literal % without dropping files', async () => {
  const percentImg = path.join(externalDir, '100%_done.png');
  const spaceImg = path.join(externalDir, 'my pic.png');
  fs.writeFileSync(percentImg, 'pngbytes');
  fs.writeFileSync(spaceImg, 'pngbytes');

  clipboardText = [
    `file://${percentImg}`,
    `file://${spaceImg.replace(/ /g, '%20')}`,
  ].join('\n');

  const result = await handlers['CLIPBOARD_GET_FILE_PATHS']({});
  assert.deepEqual(result, [percentImg, spaceImg]);
});
