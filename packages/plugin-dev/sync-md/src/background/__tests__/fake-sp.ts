import {
  BatchOperation,
  BatchUpdateRequest,
  BatchUpdateResult,
  PluginHooks,
  Project,
  Task,
} from '@super-productivity/plugin-api';

type TaskProps = Partial<Task> & { id: string; title: string };
type HookFn = () => void;

export const PROJECT_ID = 'project';

/** The app applies a larger batch in several steps, see MAX_BATCH_OPERATIONS_SIZE there. */
const MAX_OPERATIONS_PER_STEP = 50;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const isTempId = (id: string): boolean => id.startsWith('temp_');

/**
 * In-memory Super Productivity with one project. `batchUpdateForProject` follows
 * task-batch-update.reducer.ts and
 * validate-and-fix-data-consistency-after-batch-update.ts in the app, including
 * the parts that surprise: a batch resets the project order unless it contains a
 * `reorder`, a listed `subTaskIds` detaches every subtask it leaves out, and a subtask
 * whose parent doesn't exist is deleted.
 */
export class FakeSp {
  readonly tasks = new Map<string, Task>();
  readonly project: Project;
  readonly archive: Task[] = [];
  /** Tasks deleted the way the UI does it, so the user can restore them. */
  readonly restorableIds: string[] = [];
  readonly batches: BatchOperation[][] = [];
  readonly snacks: { msg: string; type?: string }[] = [];
  onWindowFocusChange: ((isFocused: boolean) => void) | null = null;
  /** The background script's answer to a message of the settings form. */
  onMessage: ((message: unknown) => unknown) | null = null;

  private _hooks: { hook: string; fn: HookFn }[] = [];
  private _createdCount = 0;

  constructor(private readonly _runScript: (script: string, args: unknown[]) => unknown) {
    this.project = {
      id: PROJECT_ID,
      title: 'Project',
      taskIds: [],
      backlogTaskIds: [],
      isEnableBacklog: true,
    } as unknown as Project;
  }

  /** Adds a task without telling the plugin, as when it arrives through sync. */
  add(props: TaskProps, isBacklog = false): void {
    const task = {
      projectId: PROJECT_ID,
      isDone: false,
      notes: '',
      subTaskIds: [],
      tagIds: [],
      timeEstimate: 0,
      timeSpent: 0,
      created: 1,
      ...props,
    } as unknown as Task;
    this.tasks.set(task.id, task);
    if (task.parentId) {
      const parent = this.get(task.parentId);
      this.change(parent.id, { subTaskIds: [...(parent.subTaskIds ?? []), task.id] });
    } else if (task.projectId === PROJECT_ID) {
      this.project[isBacklog ? 'backlogTaskIds' : 'taskIds'].push(task.id);
    }
  }

  get(id: string): Task {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`No task ${id}`);
    return task;
  }

  change(id: string, changes: Partial<Task>): void {
    this.tasks.set(id, { ...this.get(id), ...changes });
  }

  remove(id: string): Task[] {
    const task = this.get(id);
    const removed = [
      task,
      ...(task.subTaskIds ?? []).flatMap((s) => this.tasks.get(s) ?? []),
    ];
    removed.forEach((t) => this.tasks.delete(t.id));
    this.project.taskIds = this.project.taskIds.filter((i) => i !== id);
    this.project.backlogTaskIds = this.project.backlogTaskIds.filter((i) => i !== id);
    const parent = task.parentId ? this.tasks.get(task.parentId) : undefined;
    if (parent) {
      const subTaskIds = (parent.subTaskIds ?? []).filter((i) => i !== id);
      this.change(parent.id, { subTaskIds });
    }
    return removed;
  }

  archiveTask(id: string): void {
    this.archive.push(...this.remove(id));
  }

  /** Tells the plugin about a change made by the user on this device. */
  notifyPlugin(changeHook = PluginHooks.ANY_TASK_UPDATE): void {
    this._hooks.filter(({ hook }) => hook === changeHook).forEach(({ fn }) => fn());
  }

  /** What the user sees: one line per task, subtasks indented. */
  outline(): string[] {
    const format = (task: Task): string => `${task.isDone ? 'x' : '-'} ${task.title}`;
    return this.project.taskIds.flatMap((id) => {
      const task = this.get(id);
      const subTasks = (task.subTaskIds ?? []).map((s) => `  ${format(this.get(s))}`);
      return [format(task), ...subTasks];
    });
  }

  /** Tasks that are invisible or shown twice, because the lists and `parentId` disagree. */
  inconsistencies(): string[] {
    const { taskIds, backlogTaskIds } = this.project;
    return [...this.tasks.values()].flatMap((task) => {
      const siblings = task.parentId
        ? (this.tasks.get(task.parentId)?.subTaskIds ?? [])
        : task.projectId === PROJECT_ID
          ? [...taskIds, ...backlogTaskIds]
          : [task.id];
      const count = siblings.filter((id) => id === task.id).length;
      return count === 1 ? [] : [`${task.title || task.id} is listed ${count} times`];
    });
  }

  byTitle(title: string): Task {
    const matches = [...this.tasks.values()].filter((t) => t.title === title);
    if (matches.length !== 1) throw new Error(`${matches.length} tasks named "${title}"`);
    return matches[0];
  }

  readonly api = {
    Hooks: {},
    getTasks: jest.fn(async () => clone([...this.tasks.values()])),
    getArchivedTasks: jest.fn(async () => clone(this.archive)),
    getAllProjects: jest.fn(async () => [clone(this.project)]),
    showSnack: jest.fn((snack: { msg: string; type?: string }) => {
      this.snacks.push(snack);
    }),
    registerHook: jest.fn((hook: string, fn: HookFn) => {
      this._hooks.push({ hook, fn });
    }),
    onWindowFocusChange: jest.fn((fn: (isFocused: boolean) => void) => {
      this.onWindowFocusChange = fn;
    }),
    onReady: jest.fn((fn: () => void) => fn()),
    onMessage: jest.fn((fn: (message: unknown) => unknown) => {
      this.onMessage = fn;
    }),
    executeNodeScript: jest.fn(
      async ({ script, args = [] }: { script: string; args?: unknown[] }) => ({
        success: true,
        result: this._runScript(script, args),
      }),
    ),
    updateTask: jest.fn(async (id: string, changes: Partial<Task>) => {
      const doneOn = changes.isDone && !this.get(id).isDone ? { doneOn: Date.now() } : {};
      this.change(id, { ...changes, ...doneOn });
      this.notifyPlugin();
    }),
    deleteTask: jest.fn(async (id: string) => {
      this.restorableIds.push(...this.remove(id).map((t) => t.id));
      this.snacks.push({ msg: 'Deleted task', type: 'UNDO' });
      this.notifyPlugin();
    }),
    reorderTasks: jest.fn(async (ids: string[], contextId: string, type: string) => {
      if (type !== 'project' || contextId !== PROJECT_ID) throw new Error('Unexpected');
      this.project.taskIds = [...ids];
    }),
    batchUpdateForProject: jest.fn(
      async (request: BatchUpdateRequest): Promise<BatchUpdateResult> => {
        if (request.projectId !== this.project.id) {
          throw new Error(`Project not found: ${request.projectId}`);
        }
        const operations = clone(request.operations);
        this.batches.push(operations);
        const createdTaskIds: Record<string, string> = {};
        for (const op of operations) {
          if (op.type === 'create')
            createdTaskIds[op.tempId] = `new${++this._createdCount}`;
        }
        for (let i = 0; i < operations.length; i += MAX_OPERATIONS_PER_STEP) {
          this._batchUpdate(
            operations.slice(i, i + MAX_OPERATIONS_PER_STEP),
            createdTaskIds,
          );
        }
        return { success: true, createdTaskIds };
      },
    ),
  };

  private _batchUpdate(
    operations: BatchOperation[],
    created: Record<string, string>,
  ): void {
    const resolve = (id: string): string =>
      isTempId(id) && created[id] ? created[id] : id;

    const before = new Map(this.tasks);
    const added: Task[] = [];
    const changes = new Map<string, Partial<Task>>();
    const deletedIds: string[] = [];
    let order: string[] | null = null;
    const merge = (id: string, change: Partial<Task>): void => {
      changes.set(id, { ...changes.get(id), ...change });
    };
    const subTaskIdsOf = (id: string): string[] =>
      changes.get(id)?.subTaskIds ?? before.get(id)?.subTaskIds ?? [];

    const creates = operations.filter((op) => op.type === 'create');
    const others = operations.filter((op) => op.type !== 'create');
    creates.sort((a, b) => Number(!!a.data.parentId) - Number(!!b.data.parentId));

    for (const op of [...creates, ...others]) {
      if (op.type === 'create') {
        if (!op.data.title.trim()) continue;
        const parentId = op.data.parentId ? resolve(op.data.parentId) : undefined;
        added.push({
          subTaskIds: [],
          tagIds: [],
          timeEstimate: 0,
          timeSpent: 0,
          created: 2,
          ...op.data,
          isDone: !!op.data.isDone,
          notes: op.data.notes ?? '',
          id: created[op.tempId],
          projectId: PROJECT_ID,
          parentId,
        } as unknown as Task);
        if (parentId) {
          merge(parentId, {
            subTaskIds: [...subTaskIdsOf(parentId), created[op.tempId]],
          });
        }
      } else if (op.type === 'update') {
        const task = before.get(op.taskId);
        if (!task) continue;
        const { parentId, subTaskIds, ...fields } = op.updates;
        const updates: Partial<Task> = { ...fields };
        if (subTaskIds) updates.subTaskIds = subTaskIds.map(resolve);
        if (parentId !== undefined) {
          if (task.parentId && before.has(task.parentId)) {
            const rest = subTaskIdsOf(task.parentId).filter((id) => id !== op.taskId);
            merge(task.parentId, { subTaskIds: rest });
          }
          const newParentId = parentId ? resolve(parentId) : undefined;
          if (newParentId && before.has(newParentId)) {
            const siblings = changes.get(newParentId)?.subTaskIds;
            // Only a list that this step has changed before is checked for duplicates.
            if (!siblings?.includes(op.taskId)) {
              merge(newParentId, {
                subTaskIds: [...subTaskIdsOf(newParentId), op.taskId],
              });
            }
          }
          updates.parentId = newParentId;
        }
        merge(op.taskId, updates);
      } else if (op.type === 'delete') {
        const task = before.get(op.taskId);
        if (!task) continue;
        deletedIds.push(op.taskId, ...(task.subTaskIds ?? []));
        if (task.parentId && before.has(task.parentId)) {
          const rest = subTaskIdsOf(task.parentId).filter((id) => id !== op.taskId);
          merge(task.parentId, { subTaskIds: rest });
        }
      } else {
        order = op.taskIds.map(resolve);
      }
    }

    added.forEach((task) => this.tasks.set(task.id, task));
    changes.forEach((change, id) => {
      if (this.tasks.has(id)) this.change(id, change);
    });
    deletedIds.forEach((id) => this.tasks.delete(id));

    const rootIds = [...this.tasks.values()]
      .filter((task) => task.projectId === PROJECT_ID && !task.parentId)
      .map((task) => task.id);
    const ordered = (order ?? []).filter((id) => rootIds.includes(id));
    this.project.taskIds = [...new Set([...ordered, ...rootIds])];

    const listedParents = [...changes].filter(([, change]) => change.subTaskIds);
    for (const [parentId, change] of listedParents) {
      for (const task of [...this.tasks.values()]) {
        if (task.parentId === parentId && !change.subTaskIds!.includes(task.id)) {
          this.change(task.id, { parentId: undefined });
        }
      }
    }
    // Every other list has to contain exactly the tasks that point to its parent.
    for (const parent of [...this.tasks.values()]) {
      if (listedParents.some(([id]) => id === parent.id)) continue;
      const current = parent.subTaskIds ?? [];
      const actual = [...this.tasks.values()]
        .filter((task) => task.parentId === parent.id)
        .map((task) => task.id);
      const isSame =
        current.length === actual.length && actual.every((id) => current.includes(id));
      if (!isSame) this.change(parent.id, { subTaskIds: actual });
    }
    for (const task of [...this.tasks.values()]) {
      if (task.parentId && !this.tasks.has(task.parentId)) this.tasks.delete(task.id);
    }
  }
}
