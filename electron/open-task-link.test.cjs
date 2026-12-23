const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

require('ts-node/register/transpile-only');

const systemIpcPath = path.resolve(__dirname, 'ipc-handlers/system.ts');
const originalModuleLoad = Module._load;

// Loads the real OPEN_EXTERNAL sink together with the real protocol handler.
const setup = () => {
  const listeners = {};
  const openedByOs = [];
  const sent = [];
  const win = {
    webContents: { send: (channel, payload) => sent.push([channel, payload]) },
  };
  const mocks = {
    electron: {
      app: {},
      dialog: {},
      ipcMain: { on: (channel, fn) => (listeners[channel] = fn), handle: () => {} },
      shell: { openExternal: (url) => openedByOs.push(url), openPath: () => {} },
    },
    'electron-log/main': { log: () => {} },
    '../main-window': { getWin: () => win },
    './main-window': { getIsAppReady: () => true },
    './various-shared': { showOrFocus: () => {}, toggleWindowVisibility: () => {} },
  };
  Module._load = function patchedLoad(request, parent, isMain) {
    return mocks[request] ?? originalModuleLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[systemIpcPath];
    delete require.cache[path.resolve(__dirname, 'protocol-handler.ts')];
    require(systemIpcPath).initSystemIpc();
  } finally {
    Module._load = originalModuleLoad;
  }
  return { click: (url) => listeners.OPEN_EXTERNAL({}, url), openedByOs, sent };
};

test('a clicked task link opens the task in this app, not via the OS', () => {
  const { click, openedByOs, sent } = setup();
  click('superproductivity://open-task?id=AbC_123-x');
  assert.deepEqual(sent, [['OPEN_TASK_FROM_APP_URI', { taskId: 'AbC_123-x' }]]);
  assert.deepEqual(openedByOs, []);
});

test('a clicked link to any other protocol action does nothing', () => {
  const { click, openedByOs, sent } = setup();
  click('superproductivity://create-task?title=x');
  click('superproductivity://complete-task?title=x');
  click('superproductivity://task-toggle-start');
  click('superproductivity://oauth-callback?code=x');
  assert.deepEqual(sent, []);
  assert.deepEqual(openedByOs, []);
});

test('other allowed links still go to the OS', () => {
  const { click, openedByOs, sent } = setup();
  click('https://example.com');
  assert.deepEqual(openedByOs, ['https://example.com']);
  assert.deepEqual(sent, []);
});
