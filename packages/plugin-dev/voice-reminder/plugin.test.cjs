const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const pluginSource = fs.readFileSync(path.join(__dirname, 'plugin.js'), 'utf8');

const createPlugin = (isFocusHookAvailable = true) => {
  const handlers = new Map();
  const intervals = new Map();
  let nextIntervalId = 0;
  let cancelCount = 0;
  let unload;

  const PluginAPI = {
    Hooks: isFocusHookAvailable
      ? { FOCUS_MODE_VOICE_REMINDER_CHANGE: 'focusModeVoiceReminderChange' }
      : {},
    onUnload: (handler) => {
      unload = handler;
    },
    registerConfigHandler: () => undefined,
    registerHook: (hook, handler) => {
      handlers.set(hook, handler);
    },
    loadSyncedData: async () =>
      JSON.stringify({
        isEnabled: true,
        interval: 5000,
        text: 'Task: ${currentTaskTitle}',
        volume: 75,
        voice: '',
      }),
  };

  const window = {
    speechSynthesis: {
      cancel: () => {
        cancelCount += 1;
      },
      getVoices: () => [],
      speak: () => undefined,
    },
  };

  vm.runInNewContext(pluginSource, {
    PluginAPI,
    window,
    console,
    document: {},
    setInterval: (handler) => {
      const id = ++nextIntervalId;
      intervals.set(id, handler);
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: () => 1,
  });

  return {
    cancelCount: () => cancelCount,
    focusModeHandler: handlers.get('focusModeVoiceReminderChange'),
    intervals,
    unload,
  };
};

const flushPluginTasks = () => new Promise((resolve) => setImmediate(resolve));

test('focus-mode permission pauses and resumes voice reminders without changing plugin settings', async () => {
  const plugin = createPlugin();
  await flushPluginTasks();
  await flushPluginTasks();
  assert.equal(plugin.intervals.size, 1);

  await plugin.focusModeHandler({ isEnabled: false });
  assert.equal(plugin.intervals.size, 0);
  assert.equal(plugin.cancelCount(), 1);

  await plugin.focusModeHandler({ isEnabled: true });
  await flushPluginTasks();
  assert.equal(plugin.intervals.size, 1);
});

test('continues to work on hosts without the Focus Mode hook', async () => {
  const plugin = createPlugin(false);
  await flushPluginTasks();
  await flushPluginTasks();

  assert.equal(plugin.intervals.size, 1);
});