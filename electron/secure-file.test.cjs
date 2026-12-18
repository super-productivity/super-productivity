const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');

require('ts-node/register/transpile-only');

const originalModuleLoad = Module._load;
const originalRenameSync = fs.renameSync;
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

test('writeSecretFile copies on Windows when rename fails with EXDEV', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-secure-file-'));
  t.after(() => {
    Module._load = originalModuleLoad;
    fs.renameSync = originalRenameSync;
    Object.defineProperty(process, 'platform', originalPlatform);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron-log/main') {
      return { warn: () => {} };
    }
    return originalModuleLoad.call(this, request, parent, isMain);
  };
  fs.renameSync = () => {
    throw Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), {
      code: 'EXDEV',
    });
  };
  Object.defineProperty(process, 'platform', { value: 'win32' });

  const { writeSecretFile } = require('./secure-file.ts');
  const filePath = path.join(dir, 'token');
  writeSecretFile(filePath, 'first', 'test token');
  writeSecretFile(filePath, 'second', 'test token');

  assert.equal(fs.readFileSync(filePath, 'utf8'), 'second');
  assert.deepEqual(fs.readdirSync(dir), ['token']);
});
