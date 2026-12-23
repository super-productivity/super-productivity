import { execFileSync } from 'child_process';
import * as path from 'path';
import { TextDecoder, TextEncoder } from 'util';
import { BatchUpdateRequest, Task } from '@super-productivity/plugin-api';
import { readTasksFile, writeTasksFile } from '../helper/file-utils';
import { mdToSp } from '../sync/md-to-sp';
import { spToMd } from '../sync/sp-to-md';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const REDUCERS = './src/app/root-store/meta/task-shared-meta-reducers';
// MAX_BATCH_OPERATIONS_SIZE in the app
const CHUNK_SIZE = 50;
const CONFIG = { filePath: '/test/tasks.md', projectId: 'project1' };

interface AppState {
  tasks: { ids: string[]; entities: Record<string, Task> };
  projects: {
    entities: Record<string, { id: string; taskIds: string[]; backlogTaskIds: string[] }>;
  };
}
type Reducer = (state: AppState, action: unknown) => AppState;

/**
 * Bundle the app's real batch reducer. The app is ESM and Angular, which jest can't
 * load directly; a hand-written fake would hide how the reducer treats subtasks.
 */
const loadApp = (): { reducer: Reducer; initialState: AppState } => {
  const entry = `
    import '@angular/compiler';
    import { taskBatchUpdateMetaReducer } from '${REDUCERS}/task-batch-update.reducer';
    import { createBaseState } from '${REDUCERS}/test-utils';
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
  return mod.exports as { reducer: Reducer; initialState: AppState };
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
  importFile: () => Promise<void>;
  exportFile: () => Promise<void>;
}

/** The plugin's real import and export around the app's real reducer. */
export const createAppSimulator = (): (() => AppSimulator) => {
  const { reducer, initialState } = loadApp();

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

    const app: AppSimulator = {
      file: '',
      batchCount: 0,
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
      importFile: async () => {
        await mdToSp(app.file, CONFIG.projectId);
      },
      exportFile: () => spToMd(CONFIG),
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
      for (let i = 0; i < request.operations.length; i += CHUNK_SIZE) {
        state = reducer(state, {
          type: '[Task Shared] batchUpdateForProject',
          projectId: request.projectId,
          operations: request.operations.slice(i, i + CHUNK_SIZE),
          createdTaskIds,
          createdTaskTimestamp: 1,
        });
      }
      return { success: true, createdTaskIds: { ...createdTaskIds } };
    };
    Object.assign(PluginAPI, {
      getTasks: async () => getTasks(),
      getAllProjects: async () => Object.values(state.projects.entities),
      batchUpdateForProject,
      // Mirrors PluginBridgeService.reorderTasks for a project
      reorderTasks: async (taskIds: string[], projectId: string): Promise<void> =>
        updateProject(projectId, { taskIds }),
    });
    return app;
  };
};
