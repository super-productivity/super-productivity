const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const ts = require('typescript');
require('ts-node/register/transpile-only');

// Execute the real preload in an isolated world with an Electron transport seam.
// The real installed-plugin E2E separately checks the contextBridge boundary.
test('updater commands are one-shot private and generic subscriptions cannot reveal preparation tokens', async () => {
  const ipcRenderer = new EventEmitter();
  const invocations = [];
  ipcRenderer.invoke = async (...args) => {
    invocations.push(args);
    return null;
  };
  ipcRenderer.send = () => {};
  ipcRenderer.sendSync = () => {};
  let ea;
  const filename = path.join(__dirname, 'preload.ts');
  const localRequire = createRequire(filename);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(
    source,
    {
      exports: {},
      process,
      require: (name) =>
        name === 'electron'
          ? {
              ipcRenderer,
              webFrame: {},
              webUtils: {},
              contextBridge: {
                exposeInMainWorld: (_name, api) => {
                  ea = api;
                },
              },
            }
          : localRequire(name),
    },
    { filename },
  );
  const api = ea.consumeDesktopUpdateApi();
  assert.ok(api);
  assert.equal(ea.consumeDesktopUpdateApi(), null);
  for (const name of Object.keys(api)) assert.equal(ea[name], undefined, name);
  let leaked = false;
  let prepared;
  ea.on('DESKTOP_UPDATE_PREPARE', () => {
    leaked = true;
  });
  // Node EventEmitter coerces these event names to the private channel.
  // TypeScript's string annotation does not validate contextBridge input.
  ea.on(['DESKTOP_UPDATE_PREPARE'], () => {
    leaked = true;
  });
  ea.on({ toString: () => 'DESKTOP_UPDATE_PREPARE' }, () => {
    leaked = true;
  });
  const unsubscribe = api.onDesktopUpdatePrepare((token) => {
    prepared = token;
  });
  ipcRenderer.emit('DESKTOP_UPDATE_PREPARE', {}, 'one-shot-token');
  assert.equal(leaked, false);
  assert.equal(prepared, 'one-shot-token');
  unsubscribe();
  assert.equal(ipcRenderer.listenerCount('DESKTOP_UPDATE_PREPARE'), 0);
  await api.setDesktopAutomaticUpdates(true, 'checks-and-downloads');
  assert.deepEqual(invocations.at(-1), [
    'DESKTOP_UPDATE_SET_AUTOMATIC',
    true,
    'checks-and-downloads',
  ]);
});
