/**
 * Security tests for createValidatedHandler path/name validation.
 * Closes the grant-file forgery via clipboard image save (fileName='simpleSettings'),
 * the `<userData>-evil` sibling-prefix bypass (containment vs bare startsWith), and
 * `..` traversal out of the images dir. Run with: npm run test:electron
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

require('ts-node/register/transpile-only');

const modPath = path.resolve(__dirname, 'ipc-handler-wrapper.ts');
const originalModuleLoad = Module._load;
const USERDATA = path.resolve('/home/u/.config/sp');

Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return { app: { getPath: () => USERDATA } };
  }
  return originalModuleLoad.call(this, request, parent, isMain);
};

const { createValidatedHandler, validateClipboardImagesPath } = require(modPath);

// A SAVE-like handler (no errorValue): validation failures must reject.
const saveLike = createValidatedHandler(async () => 'WROTE', { validatePath: true });
const call = (args) => saveLike({}, args);

test('validateClipboardImagesPath: only the clipboard-images dir itself', () => {
  assert.equal(
    validateClipboardImagesPath(path.join(USERDATA, 'clipboard-images')),
    true,
  );
  assert.equal(
    validateClipboardImagesPath(path.join(USERDATA, 'clipboard-images') + path.sep),
    true,
  );
  assert.equal(validateClipboardImagesPath(USERDATA), false);
  // Sibling userData subdirs (bg image cache, settings) are out of scope.
  assert.equal(validateClipboardImagesPath(path.join(USERDATA, 'bg-images')), false);
  assert.equal(
    validateClipboardImagesPath(
      path.join(USERDATA, 'clipboard-images', '..', 'bg-images'),
    ),
    false,
  );
  assert.equal(validateClipboardImagesPath(USERDATA + '-evil'), false); // sibling prefix
  assert.equal(validateClipboardImagesPath(path.resolve('/etc')), false);
  assert.equal(validateClipboardImagesPath(undefined), false);
});

test('rejects basePath pointing at a sibling userData subdir', async () => {
  await assert.rejects(
    () =>
      call({
        basePath: path.join(USERDATA, 'bg-images'),
        fileName: 'a.png',
        base64Data: 'x',
      }),
    /Invalid base path/,
  );
});

test('allows a normal clipboard image write', async () => {
  const r = await call({
    basePath: path.join(USERDATA, 'clipboard-images'),
    fileName: 'abc123.png',
    base64Data: 'x',
  });
  assert.equal(r, 'WROTE');
});

test('rejects fileName="simpleSettings" (grant-file forgery)', async () => {
  await assert.rejects(
    () =>
      call({
        basePath: path.join(USERDATA, 'clipboard-images'),
        fileName: 'simpleSettings',
        base64Data: 'x',
      }),
    /Invalid file name/,
  );
});

test('rejects a `..`/separator traversal in fileName', async () => {
  await assert.rejects(
    () =>
      call({
        basePath: path.join(USERDATA, 'clipboard-images'),
        fileName: '../simpleSettings.png',
        base64Data: 'x',
      }),
    /Invalid file name/,
  );
});

test('rejects a non-image fileName even with a safe basename', async () => {
  await assert.rejects(
    () =>
      call({
        basePath: path.join(USERDATA, 'clipboard-images'),
        fileName: 'evil.sh',
        base64Data: 'x',
      }),
    /Invalid file name/,
  );
});

test('rejects basePath outside userData', async () => {
  await assert.rejects(
    () => call({ basePath: path.resolve('/etc'), fileName: 'a.png', base64Data: 'x' }),
    /Invalid base path/,
  );
});

test('rejects an imageId containing a traversal', async () => {
  const loadLike = createValidatedHandler(async () => 'READ', { validatePath: true });
  await assert.rejects(
    () =>
      loadLike(
        {},
        {
          basePath: path.join(USERDATA, 'clipboard-images'),
          imageId: '../../etc/passwd',
        },
      ),
    /Invalid image id/,
  );
});
