import { execFileSync } from 'child_process';
import * as path from 'path';
import { TextDecoder, TextEncoder } from 'util';
import { BatchOperation, BatchUpdateRequest, Task } from '@super-productivity/plugin-api';
import { readTasksFile, writeTasksFile } from '../helper/file-utils';
import { importContent } from './import-content';
import { spToMd } from '../sync/sp-to-md';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const REDUCERS = './src/app/root-store/meta/task-shared-meta-reducers';
const CONFIG = { filePath: '/test/tasks.md', projectId: 'project1' };

interface AppState {
  tasks: { ids: string[]; entities: Record<string, Task> };
  projects: {
    entities: Record<string, { id: string; taskIds: string[]; backlogTaskIds: string[] }>;
  };
}
type Reducer = (state: AppState, action: unknown) => AppState;
interface App {
  reducer: Reducer;
  initialState: AppState;
  splitBatchOperations: (operations: BatchOperation[]) => BatchOperation[][];
}

/**
 * Bundle the app's real batch reducer. The app is ESM and Angular, which jest can't
 * load directly; a hand-written fake would hide how the reducer treats subtasks.
 */
const loadApp = (): App => {
  const entry = `
    import '@angular/compiler';
    import { taskBatchUpdateMetaReducer } from '${REDUCERS}/task-batch-update.reducer';
    import { createBaseState } from '${REDUCERS}/test-utils';
    export { splitBatchOperations } from '${REDUCERS}/split-batch-operations';
    export const reducer = taskBatchUpdateMetaReducer((state) => state);
    export const initialState = createBaseState();`;
  const code = execFileSync(
    require.resolve('esbuild/bin/esbuild'),
    [
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--loader=ts',
      '--log-level=error',
      `--tsconfig=${path.join(REPO_ROOT, 'tsconfig.json')}`,
    ],
    { input: entry, cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 2 ** 26 },
  );
  // The app's dependencies expect these browser globals, which jsdom lacks
  Object.assign(globalThis, { TextDecoder, TextEncoder });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
  return mod.exports as App;
};

export interface AppSimulator {
  file: string;
  /** Number of batches sent to the app so far; each one is a synced operation. */
  batchCount: number;
  getTasks: () => Task[];
  find: (title: string, parentTitle?: string) => Task | undefined;
  setTask: (id: string, changes: Partial<Task>) => void;
  getProject: () => { taskIds: string[]; backlogTaskIds: string[] };
  moveToBacklog: (id: string) => void;
  /** Remove a task from the project's list, as an outdated list from another device can. */
  unlist: (id: string) => void;
  /** Add a task as another device or an undo does: without the plugin and its hooks. */
  addTask: (task: Partial<Task> & { id: string; title: string }) => void;
  /** Remove a task and its subtasks, as archiving or a deletion elsewhere does. */
  removeTask: (id: string) => void;
  /** Tasks the user can restore, as they were when the plugin deleted them. */
  restorable: Task[];
  /** Bring back what the last `PluginAPI.deleteTask` removed, with its place. */
  undoDelete: () => void;
  /** Make a task a subtask, or a top-level task if there is no parent. */
  moveTask: (id: string, parentId: string | null) => void;
  setRootOrder: (ids: string[]) => void;
  importFile: () => Promise<void>;
  exportFile: () => Promise<void>;
}

/** The plugin's real import and export around the app's real reducer. */
export const createAppSimulator = (): (() => AppSimulator) => {
  const { reducer, initialState, splitBatchOperations } = loadApp();

  return () => {
    let state = initialState;
    let nextId = 1;
    const getTasks = (): Task[] =>
      Object.values(state.tasks.entities).map((task) => ({ ...task }));

    const getProject = (): AppState['projects']['entities'][string] =>
      state.projects.entities[CONFIG.projectId];
    const updateProject = (
      id: string,
      changes: { taskIds?: string[]; backlogTaskIds?: string[] },
    ): void => {
      const entities = {
        ...state.projects.entities,
        [id]: { ...state.projects.entities[id], ...changes },
      };
      state = { ...state, projects: { ...state.projects, entities } };
    };

    const detach = (id: string): void => {
      const parentId = state.tasks.entities[id]?.parentId;
      if (parentId) {
        const { subTaskIds } = state.tasks.entities[parentId];
        app.setTask(parentId, { subTaskIds: subTaskIds.filter((subId) => subId !== id) });
      }
      app.unlist(id);
    };
    const attach = (id: string, parentId: string | null): void => {
      app.setTask(id, { parentId });
      if (parentId) {
        const { subTaskIds } = state.tasks.entities[parentId];
        app.setTask(parentId, { subTaskIds: [...subTaskIds, id] });
      } else {
        updateProject(CONFIG.projectId, { taskIds: [...getProject().taskIds, id] });
      }
    };

    let beforeDelete = state;

    const app: AppSimulator = {
      file: '',
      batchCount: 0,
      restorable: [],
      undoDelete: () => {
        state = beforeDelete;
      },
      getTasks,
      find: (title, parentTitle) =>
        getTasks().find(
          (t) =>
            t.title === title &&
            (parentTitle === undefined ||
              state.tasks.entities[t.parentId ?? '']?.title === parentTitle),
        ),
      setTask: (id, changes) => {
        const entities = {
          ...state.tasks.entities,
          [id]: { ...state.tasks.entities[id], ...changes },
        };
        state = { ...state, tasks: { ...state.tasks, entities } };
      },
      getProject,
      moveToBacklog: (id) =>
        updateProject(CONFIG.projectId, {
          taskIds: getProject().taskIds.filter((taskId) => taskId !== id),
          backlogTaskIds: [...(getProject().backlogTaskIds ?? []), id],
        }),
      unlist: (id) =>
        updateProject(CONFIG.projectId, {
          taskIds: getProject().taskIds.filter((taskId) => taskId !== id),
        }),
      addTask: ({ parentId = null, ...task }) => {
        const newTask = {
          projectId: CONFIG.projectId,
          isDone: false,
          subTaskIds: [],
          tagIds: [],
          ...task,
        } as unknown as Task;
        const ids = [...state.tasks.ids, task.id];
        const entities = { ...state.tasks.entities, [task.id]: newTask };
        state = { ...state, tasks: { ...state.tasks, ids, entities } };
        attach(task.id, parentId);
      },
      removeTask: (id) => {
        detach(id);
        const removed = new Set([id, ...state.tasks.entities[id].subTaskIds]);
        const ids = state.tasks.ids.filter((taskId) => !removed.has(taskId));
        const entities = Object.fromEntries(
          ids.map((taskId) => [taskId, state.tasks.entities[taskId]]),
        );
        state = { ...state, tasks: { ...state.tasks, ids, entities } };
      },
      moveTask: (id, parentId) => {
        detach(id);
        attach(id, parentId);
      },
      setRootOrder: (taskIds) => updateProject(CONFIG.projectId, { taskIds }),
      importFile: async () => {
        await importContent(app.file, CONFIG.projectId);
      },
      exportFile: async () => {
        await spToMd(CONFIG);
      },
    };

    jest.mocked(readTasksFile).mockImplementation(async () => app.file);
    jest.mocked(writeTasksFile).mockImplementation(async (_path, content) => {
      app.file = content;
    });
    // Mirrors PluginBridgeService.batchUpdateForProject
    const batchUpdateForProject = async (
      request: BatchUpdateRequest,
    ): Promise<unknown> => {
      const createdTaskIds: Record<string, string> = {};
      request.operations.forEach((op) => {
        if (op.type === 'create') {
          createdTaskIds[op.tempId] = `id${nextId++}`;
        }
      });
      app.batchCount++;
      for (const operations of splitBatchOperations(request.operations)) {
        state = reducer(state, {
          type: '[Task Shared] batchUpdateForProject',
          projectId: request.projectId,
          operations,
          createdTaskIds,
          createdTaskTimestamp: 1,
        });
      }
      return { success: true, createdTaskIds: { ...createdTaskIds } };
    };
    // Mirrors PluginBridgeService.deleteTask: unlike a batch, it can be undone
    const deleteTask = jest.fn(async (id: string): Promise<void> => {
      const task = state.tasks.entities[id];
      if (!task) {
        throw new Error(`Task ${id} not found`);
      }
      beforeDelete = state;
      app.restorable.push(task, ...task.subTaskIds.map((i) => state.tasks.entities[i]));
      app.removeTask(id);
    });
    Object.assign(PluginAPI, {
      deleteTask,
      getTasks: async () => getTasks(),
      getArchivedTasks: async () => [],
      getAllProjects: async () => Object.values(state.projects.entities),
      batchUpdateForProject,
      // Mirrors PluginBridgeService.reorderTasks for a project
      reorderTasks: async (taskIds: string[], projectId: string): Promise<void> =>
        updateProject(projectId, { taskIds }),
    });
    return app;
  };
};
