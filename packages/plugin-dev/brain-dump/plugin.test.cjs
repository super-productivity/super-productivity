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
