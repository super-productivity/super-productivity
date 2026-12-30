import { TestBed } from '@angular/core/testing';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { addSubTask, moveSubTask } from '../../../../features/tasks/store/task.actions';
import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import { addProject } from '../../../../features/project/store/project.actions';
import {
  syncTimeSpent,
  TimeTrackingActions,
} from '../../../../features/time-tracking/store/time-tracking.actions';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { OperationLogSyncService } from '../../../sync/operation-log-sync.service';
import { SyncSessionValidationService } from '../../../sync/sync-session-validation.service';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/**
 * Device A moves subtasks from r1 into q1 while device B, before either syncs,
 * deletes q1. The move declares only the subtask and the delete only q1, so no
 * conflict is detected and each device applies the other's op on its own.
 */
const INBOX = 'INBOX_PROJECT';

const DAY = '2026-01-05';

/**
 * Title, done flag, sorted subtasks (the order may differ), tracked time and
 * project other than the inbox, by `parent/id`.
 */
type Tree = Record<string, string>;
type Step = () => Promise<void>;

interface Scenario {
  name: string;
  /** Runs on the mover, and is synced to the deleter, before anything else. */
  setup?: Step;
  /** Runs on the mover after the move, and on the deleter around the delete. */
  moverThen?: Step;
  deleterFirst?: Step;
  remove?: Step;
  deleterThen?: Step;
  /**
   * Runs on the deleter after the first round of syncs, and is synced at once: the
   * mover gets it together with the delete. Use with `onlyFirst: 'mover'`.
   */
  deleterLater?: Step;
  /**
   * Like `deleterLater`, but the mover already has the delete then and was cut off
   * before it could upload.
   */
  deleterMeanwhile?: Step;
  /** The mover's later steps run after the delete instead of before it. */
  isMoverLast?: boolean;
  /** The mover's moves; s1 from r1 to q1 if not set. */
  moves?: Step;
  /** Runs only with this device syncing first; both orders if not set. */
  onlyFirst?: 'mover' | 'deleter';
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
            [t.title, t.isDone ? 'done' : 'open', t.subTaskIds].join(' ') +
              (t.timeSpent ? ` ${t.timeSpent}ms` : '') +
              (t.dueDay ? ` due ${t.dueDay}` : '') +
              (t.projectId === INBOX ? '' : ` in ${t.projectId}`),
          ]),
      ),
    );

  const downloadOnly = (device: FuzzDevice): Promise<void> =>
    harness.as(device, () =>
      TestBed.inject(SyncSessionValidationService).withSession(async () => {
        await TestBed.inject(OperationLogSyncService).downloadRemoteOps(device.client, {
          isNeverSynced: false,
          keepDecryptedPrefix: true,
        });
      }),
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

  const move = (taskId: string, srcTaskId = 'r1', targetTaskId = 'q1'): Promise<void> =>
    harness.dispatch(moveSubTask({ taskId, srcTaskId, targetTaskId, afterTaskId: null }));

  const addP2 = (): Promise<void> =>
    harness.dispatch(
      addProject({ project: { ...DEFAULT_PROJECT, id: 'p2', title: 'p2' } }),
    );

  const moveToP2 = async (id: string): Promise<void> =>
    harness.dispatch(
      TaskSharedActions.moveToOtherProject({
        task: await withSubTasks(id),
        targetProjectId: 'p2',
      }),
    );

  const withSubTasks = async (id: string): Promise<Task & { subTasks: Task[] }> => {
    const entities = await tasks();
    const task = entities[id];
    return { ...task, subTasks: task.subTaskIds.map((subId) => entities[subId]) };
  };

  const deleteOne = async (id: string): Promise<void> =>
    harness.dispatch(TaskSharedActions.deleteTask({ task: await withSubTasks(id) }));

  const deleteInBulk = async (...taskIds: string[]): Promise<void> => {
    const all: Task[] = [];
    for (const id of taskIds) {
      const { subTasks, ...task } = await withSubTasks(id);
      all.push(task, ...subTasks);
    }
    await harness.dispatch(TaskSharedActions.deleteTasks({ taskIds, tasks: all }));
  };

  const track = async (id: string, duration: number): Promise<void> => {
    const task = (await tasks())[id];
    const tick = { task, date: DAY, duration, isFromTrackingReminder: false };
    await harness.dispatch(TimeTrackingActions.addTimeSpent(tick));
    await harness.dispatch(syncTimeSpent({ taskId: id, date: DAY, duration }));
  };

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

  // The mover puts s1 last among its siblings, and every device takes that order.
  const kept: Tree = {
    r1: 'r1 open s2,s3,s1',
    ['r1/s1']: 's1 open ',
    ['r1/s2']: 's2 open ',
    ['r1/s3']: 's3 open ',
  };

  const scenarios: Scenario[] = [
    { name: 'one subtask', expected: kept },
    {
      name: 'two subtasks',
      moves: async () => {
        await move('s1');
        await move('s3');
      },
      expected: kept,
    },
    { name: 'bulk delete', remove: () => deleteInBulk('q1'), expected: kept },
    {
      name: 'the mover renames another task of the bulk delete after it',
      setup: () => addMain('q2'),
      remove: () => deleteInBulk('q1', 'q2'),
      moverThen: () => update('q2', { title: 'new' }),
      isMoverLast: true,
      // Known gap: if the mover syncs first, the delete loses q2 to the rename on
      // the deleter and is written again for q1 only. Nothing in it then shows
      // that it did not know of the move (#12633).
      onlyFirst: 'deleter',
      expected: { ...kept, q2: 'new open ' },
    },
    {
      name: 'the deleted task is in another project, with time on the subtask',
      setup: async () => {
        await addP2();
        await moveToP2('q1');
        await track('s1', 1000);
      },
      moverThen: () => track('s1', 2000),
      expected: {
        ...kept,
        r1: 'r1 open s2,s3,s1 3000ms',
        ['r1/s1']: 's1 open  3000ms',
      },
    },
    {
      // As without a delete: the mover's newer move wins over the whole rename.
      name: 'the deleter renames the subtask before',
      deleterFirst: () => update('s1', { title: 'new' }),
      onlyFirst: 'deleter',
      expected: kept,
    },
    {
      // As without a delete: the deleter merges its rename with the move.
      name: 'the deleter renames the subtask before',
      deleterFirst: () => update('s1', { title: 'new' }),
      onlyFirst: 'mover',
      expected: { ...kept, ['r1/s1']: 'new open ' },
    },
    {
      name: 'the deleter renames the subtask after',
      deleterThen: () => update('s1', { title: 'new' }),
      expected: { ...kept, ['r1/s1']: 'new open ' },
    },
    {
      name: 'the mover reorders the subtask in its new parent',
      moverThen: () =>
        harness.dispatch(
          moveSubTask({
            taskId: 's1',
            srcTaskId: 'q1',
            targetTaskId: 'q1',
            afterTaskId: 'y1',
          }),
        ),
      expected: kept,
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
    ...(['deleterLater', 'deleterMeanwhile'] as const).flatMap((when): Scenario[] => [
      {
        name: `the deleter tracks time on the subtask (${when})`,
        onlyFirst: 'mover',
        [when]: () => track('s1', 1000),
        expected: {
          ...kept,
          r1: 'r1 open s2,s3,s1 1000ms',
          ['r1/s1']: 's1 open  1000ms',
        },
      },
      {
        name: `the deleter renames the subtask (${when})`,
        onlyFirst: 'mover',
        [when]: () => update('s1', { title: 'new' }),
        expected: { ...kept, ['r1/s1']: 'new open ' },
      },
      {
        name: `the deleter reorders the subtask (${when})`,
        onlyFirst: 'mover',
        [when]: () => move('s1', 'r1', 'r1'),
        expected: { ...kept, r1: 'r1 open s1,s2,s3' },
      },
      {
        name: `the deleter deletes the subtask (${when})`,
        onlyFirst: 'mover',
        [when]: () => deleteOne('s1'),
        expected: {
          r1: 'r1 open s2,s3',
          ['r1/s2']: 's2 open ',
          ['r1/s3']: 's3 open ',
        },
      },
    ]),
    {
      name: 'the deleter plans the subtask later',
      onlyFirst: 'mover',
      deleterLater: () =>
        harness.dispatch(
          TaskSharedActions.planTasksForToday({
            taskIds: ['s1'],
            today: DAY,
            parentTaskMap: { s1: 'r1' },
          }),
        ),
      expected: { ...kept, ['r1/s1']: `s1 open  due ${DAY}` },
    },
    ...(['deleterThen', 'deleterLater'] as const).map((when) => ({
      name: `the old parent changes its project (${when})`,
      setup: addP2,
      [when]: () => moveToP2('r1'),
      expected: {
        r1: 'r1 open s2,s3,s1 in p2',
        ['r1/s1']: 's1 open  in p2',
        ['r1/s2']: 's2 open  in p2',
        ['r1/s3']: 's3 open  in p2',
      },
    })),
    {
      name: 'the subtask went through another deleted task',
      setup: () => addMain('x1'),
      moves: async () => {
        await move('s1', 'r1', 'x1');
        harness.tick();
        await move('s1', 'x1', 'q1');
      },
      deleterThen: () => deleteOne('x1'),
      expected: kept,
    },
    {
      name: 'the old parent is deleted too',
      deleterThen: () => deleteOne('r1'),
      expected: {},
    },
  ];

  for (const first of ['mover', 'deleter'] as const) {
    for (const scenario of scenarios) {
      if ((scenario.onlyFirst ?? first) !== first) continue;
      it(`${scenario.name} / ${first} syncs first`, async () => {
        const onMover = async (step?: Step): Promise<void> => {
          harness.tick();
          if (step) await harness.as(mover, step);
        };
        const onDeleter = async (step?: Step): Promise<void> => {
          harness.tick();
          if (step) await harness.as(deleter, step);
        };
        if (scenario.setup) {
          await onMover(scenario.setup);
          for (const device of [mover, deleter]) await harness.sync(device);
        }
        await onDeleter(scenario.deleterFirst);
        await onMover(scenario.moves ?? (() => move('s1')));
        if (!scenario.isMoverLast) await onMover(scenario.moverThen);
        await onDeleter(scenario.remove ?? (() => deleteOne('q1')));
        await onDeleter(scenario.deleterThen);
        if (scenario.isMoverLast) await onMover(scenario.moverThen);

        const order = first === 'mover' ? [mover, deleter] : [deleter, mover];
        for (let round = 0; round < 2; round++) {
          for (const device of order) await harness.sync(device);
          if (round === 0 && scenario.deleterLater) {
            await onDeleter(scenario.deleterLater);
            await harness.sync(deleter);
          }
          if (round === 0 && scenario.deleterMeanwhile) {
            await downloadOnly(mover);
            await onDeleter(scenario.deleterMeanwhile);
            await harness.sync(deleter);
          }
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

  for (const remove of [deleteOne, deleteInBulk]) {
    it(`${remove.name} after the move was synced takes the subtask along`, async () => {
      harness.tick();
      await harness.as(mover, () => move('s1'));
      for (const device of [mover, deleter]) await harness.sync(device);
      harness.tick();
      await harness.as(deleter, () => remove('q1'));
      for (const device of [deleter, mover]) await harness.sync(device);
      const late = await harness.addDevice('C');
      await harness.sync(late);

      const gone: Tree = {
        r1: 'r1 open s2,s3',
        ['r1/s2']: 's2 open ',
        ['r1/s3']: 's3 open ',
      };
      for (const device of [mover, deleter, late]) {
        expect(await treeOn(device)).toEqual(gone);
      }
    }, 60_000);
  }
});
