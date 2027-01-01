// Runs plugin.js against a stub PluginAPI that places tasks like the app does:
// addTask prepends a top-level task to the list and appends a sub-task to its
// parent (task-shared-crud.reducer addTaskToList / task.reducer addSubTask).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'plugin.js'), 'utf8');

const submit = async (text) => {
  const elements = {
    'bd-input': { value: text },
    'bd-project': { value: '' },
    'bd-due': { value: '' },
  };
  const tasks = {};
  const listIds = [];
  let nextId = 0;
  const PluginAPI = {
    registerMenuEntry() {},
    registerShortcut() {},
    showSnack() {},
    async persistDataSynced() {},
    async addTask(data) {
      const id = 't' + nextId++;
      tasks[id] = { title: data.title, subTaskIds: [] };
      if (data.parentId) {
        tasks[data.parentId].subTaskIds.push(id);
      } else {
        listIds.unshift(id);
      }
      return id;
    },
  };
  const context = vm.createContext({
    PluginAPI,
    document: { getElementById: (id) => elements[id] || null },
  });
  vm.runInContext(source, context);
  await context.submitTasks();
  return listIds.map((id) => ({
    title: tasks[id].title,
    subTasks: tasks[id].subTaskIds.map((subId) => tasks[subId].title),
  }));
};

test('creates top-level tasks in the order written', async () => {
  const list = await submit('First\nSecond\nThird');
  assert.deepEqual(
    list.map((t) => t.title),
    ['First', 'Second', 'Third'],
  );
});

test('creates bullet tasks and their sub-tasks in the order written', async () => {
  const list = await submit(
    ['- A', '    - A1', '    - A2', '- B', '- C', '    - C1', '    - C2'].join('\n'),
  );
  assert.deepEqual(list, [
    { title: 'A', subTasks: ['A1', 'A2'] },
    { title: 'B', subTasks: [] },
    { title: 'C', subTasks: ['C1', 'C2'] },
  ]);
});

// Opens the dialog and returns the due date field's value. `store` is the
// plugin's synced data, `fields` the dialog's current inputs.
const openDialog = async (store, fields = {}) => {
  let dialog;
  const context = vm.createContext({
    PluginAPI: {
      registerMenuEntry() {},
      registerShortcut() {},
      showSnack() {},
      async getAllProjects() {
        return [{ id: 'INBOX_PROJECT', title: 'Inbox' }];
      },
      async loadSyncedData() {
        return store.data;
      },
      async persistDataSynced(data) {
        store.data = data;
      },
      async addTask() {
        return 't';
      },
      openDialog(cfg) {
        dialog = cfg;
      },
    },
    document: { getElementById: (id) => fields[id] || null },
    setInterval() {},
    clearInterval() {},
    setTimeout() {},
  });
  vm.runInContext(source, context);
  context.escapeHtml = String; // the original needs a real DOM
  await context.openBrainDump();
  return {
    today: context.todayStr(),
    dueDay: /id="bd-due" value="([^"]*)"/.exec(dialog.htmlContent)[1],
    click: (label) => dialog.buttons.find((b) => b.label === label).onClick(),
  };
};

const fieldsWith = (text, dueDay) => ({
  'bd-input': { value: text },
  'bd-project': { value: 'INBOX_PROJECT' },
  'bd-due': { value: dueDay },
});

test('defaults the due date to today again after tasks were added', async () => {
  const store = {};
  const first = await openDialog(store, fieldsWith('Task', '2020-01-01'));
  assert.equal(first.dueDay, first.today);
  await first.click('Add Tasks');
  const second = await openDialog(store);
  assert.equal(second.dueDay, second.today);
});

test('does not keep the due date of a cancelled dialog without text', async () => {
  const store = {};
  await (await openDialog(store, fieldsWith('', '2020-01-01'))).click('Cancel');
  const { dueDay, today } = await openDialog(store);
  assert.equal(dueDay, today);
});

test('restores the due date of a draft with text', async () => {
  for (const savedDueDay of ['2020-01-01', '']) {
    const store = {};
    await (await openDialog(store, fieldsWith('Draft', savedDueDay))).click('Cancel');
    assert.equal((await openDialog(store)).dueDay, savedDueDay);
  }
});
