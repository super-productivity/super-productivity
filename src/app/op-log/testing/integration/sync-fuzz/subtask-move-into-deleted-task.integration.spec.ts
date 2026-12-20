import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { addSubTask, moveSubTask } from '../../../../features/tasks/store/task.actions';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/**
 * Device A moves subtasks from r1 into q1 while device B, before either syncs,
 * deletes q1. The move declares only the subtask and the delete only q1, so no
 * conflict is detected and each device applies the other's op on its own.
 */
const INBOX = 'INBOX_PROJECT';

/** Title, done flag and sorted subtasks by `parent/id`; the order may differ. */
type Tree = Record<string, string>;
type Step = () => Promise<void>;

interface Scenario {
  name: string;
  /** Runs on the mover after the move, and on the deleter around the delete. */
  moverThen?: Step;
  deleterFirst?: Step;
  remove?: Step;
  deleterThen?: Step;
  /** The mover's later steps run after the delete instead of before it. */
  isMoverLast?: boolean;
  moved?: string[];
  expected: Tree;
}

describe('subtask moved into a concurrently deleted task (#12633)', () => {
  let harness: SyncFuzzHarness;
  let mover: FuzzDevice;
  let deleter: FuzzDevice;

  const tasks = async (): Promise<Record<string, Task>> =>
    (
      (await harness.state()) as unknown as {
        tasks: { entities: Record<string, Task> };
      }
    ).tasks.entities;

  const treeOn = (device: FuzzDevice): Promise<Tree> =>
    harness.as(device, async () =>
      Object.fromEntries(
        Object.values(await tasks())
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((t) => [
            t.parentId ? `${t.parentId}/${t.id}` : t.id,
            [t.title, t.isDone ? 'done' : 'open', [...t.subTaskIds].sort()].join(' '),
          ]),
      ),
    );

  const addMain = (id: string): Promise<void> =>
    harness.dispatch(
      TaskSharedActions.addTask({
        task: { ...DEFAULT_TASK, id, title: id, projectId: INBOX, created: Date.now() },
        workContextId: INBOX,
        workContextType: WorkContextType.PROJECT,
        isAddToBacklog: false,
        isAddToBottom: true,
      }),
    );

  const addSub = (id: string, parentId: string): Promise<void> =>
    harness.dispatch(
      addSubTask({
        task: { ...DEFAULT_TASK, id, title: id, projectId: INBOX, created: Date.now() },
        parentId,
      }),
    );

  const update = (id: string, changes: Partial<Task>): Promise<void> =>
    harness.dispatch(TaskSharedActions.updateTask({ task: { id, changes } }));

  const move = (taskId: string): Promise<void> =>
    harness.dispatch(
      moveSubTask({ taskId, srcTaskId: 'r1', targetTaskId: 'q1', afterTaskId: null }),
    );

  const withSubTasks = async (id: string): Promise<Task & { subTasks: Task[] }> => {
    const entities = await tasks();
    const task = entities[id];
    return { ...task, subTasks: task.subTaskIds.map((subId) => entities[subId]) };
  };

  const deleteOne = async (id: string): Promise<void> =>
    harness.dispatch(TaskSharedActions.deleteTask({ task: await withSubTasks(id) }));

  beforeEach(async () => {
    harness = await SyncFuzzHarness.create();
    mover = await harness.addDevice('A');
    deleter = await harness.addDevice('B');
    await harness.as(mover, async () => {
      await addMain('r1');
      await addSub('s1', 'r1');
      await addSub('s2', 'r1');
      await addSub('s3', 'r1');
      await addMain('q1');
      await addSub('y1', 'q1');
    });
    expect(await harness.sync(mover)).toBe(true);
    expect(await harness.sync(deleter)).toBe(true);
    expect(await treeOn(deleter)).toEqual(await treeOn(mover));
  }, 60_000);

  afterEach(() => SyncFuzzHarness.dispose());

  const kept: Tree = {
    r1: 'r1 open s1,s2,s3',
    ['r1/s1']: 's1 open ',
    ['r1/s2']: 's2 open ',
    ['r1/s3']: 's3 open ',
  };

  const scenarios: Scenario[] = [
    { name: 'one subtask', expected: kept },
    { name: 'two subtasks', moved: ['s1', 's3'], expected: kept },
    {
      name: 'bulk delete from an old release, without task data',
      remove: () => harness.dispatch(TaskSharedActions.deleteTasks({ taskIds: ['q1'] })),
      expected: kept,
    },
    {
      name: 'bulk delete',
      remove: async () => {
        const { subTasks, ...q1 } = await withSubTasks('q1');
        await harness.dispatch(
          TaskSharedActions.deleteTasks({ taskIds: ['q1'], tasks: [q1, ...subTasks] }),
        );
      },
      expected: kept,
    },
    {
      // The move is the newer edit of the subtask, and the row is written whole.
      name: 'the deleter renames the subtask before',
      deleterFirst: () => update('s1', { title: 'new' }),
      expected: kept,
    },
    {
      name: 'the deleter renames the subtask after',
      deleterThen: () => update('s1', { title: 'new' }),
      expected: { ...kept, ['r1/s1']: 'new open ' },
    },
    {
      name: 'the mover renames the subtask',
      moverThen: () => update('s1', { title: 'new' }),
      expected: { ...kept, ['r1/s1']: 'new open ' },
    },
    {
      name: 'the mover renames the deleted task before the delete',
      moverThen: () => update('q1', { title: 'new' }),
      expected: kept,
    },
    {
      name: 'the mover renames the deleted task after the delete',
      moverThen: () => update('q1', { title: 'new' }),
      isMoverLast: true,
      expected: {
        ['q1/s1']: 's1 open ',
        ['q1/y1']: 'y1 open ',
        q1: 'new open s1,y1',
        r1: 'r1 open s2,s3',
        ['r1/s2']: 's2 open ',
        ['r1/s3']: 's3 open ',
      },
    },
    {
      name: 'the old parent is deleted too',
      deleterThen: () => deleteOne('r1'),
      expected: {},
    },
  ];

  for (const first of ['mover', 'deleter'] as const) {
    for (const scenario of scenarios) {
      it(`${scenario.name} / ${first} syncs first`, async () => {
        const onMover = async (step?: Step): Promise<void> => {
          harness.tick();
          if (step) await harness.as(mover, step);
        };
        const onDeleter = async (step?: Step): Promise<void> => {
          harness.tick();
          if (step) await harness.as(deleter, step);
        };
        await onDeleter(scenario.deleterFirst);
        await onMover(async () => {
          for (const id of scenario.moved ?? ['s1']) await move(id);
        });
        if (!scenario.isMoverLast) await onMover(scenario.moverThen);
        await onDeleter(scenario.remove ?? (() => deleteOne('q1')));
        await onDeleter(scenario.deleterThen);
        if (scenario.isMoverLast) await onMover(scenario.moverThen);

        const order = first === 'mover' ? [mover, deleter] : [deleter, mover];
        for (let round = 0; round < 2; round++) {
          for (const device of order) await harness.sync(device);
        }
        const synced = { mover: await treeOn(mover), deleter: await treeOn(deleter) };
        for (const device of order) await harness.restart(device);
        const restarted = { mover: await treeOn(mover), deleter: await treeOn(deleter) };
        const late = await harness.addDevice('C');
        await harness.sync(late);
        const actual = { synced, restarted, late: await treeOn(late) };
        const both = { mover: scenario.expected, deleter: scenario.expected };
        expect(actual).toEqual({
          synced: both,
          restarted: both,
          late: scenario.expected,
        });
      }, 60_000);
    }
  }
});
