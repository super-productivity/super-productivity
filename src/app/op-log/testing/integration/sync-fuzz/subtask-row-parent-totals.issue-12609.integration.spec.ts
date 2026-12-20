import { addSubTask, moveSubTask } from '../../../../features/tasks/store/task.actions';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import {
  executeIntent,
  fuzzDay,
  Intent,
  SETUP_INTENTS,
  viewOf,
} from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const PARENT = 't3';
const OTHER_PARENT = 't2';
const SUB = 's4';
const SIBLING = 's5';
const ESTIMATE = 20000;
/** Steps that `executeIntent` lacks, because its own setup has no subtasks. */
type Step = Intent | ['moveSubTask'] | ['deleteSubTask', string];

/** Tracked on `SUB` before the devices part, so a move carries time too. */
const BASE = 1000;

const RENAME: Intent = ['renameTask', SUB, 'renamed'];

interface Totals {
  timeSpent: number;
  timeEstimate?: number;
}

interface Crossing {
  name: string;
  /** What each device does offline, the older side first. */
  older: Step[];
  newer: Step[];
  expected: Record<string, Totals>;
}

/**
 * No estimate where both time and estimate inputs cross: a parent's stored
 * estimate already depends on the order in which those arrive, without any row.
 */
const CROSSINGS: Crossing[] = [
  {
    name: 'tracked and renamed, then tracked elsewhere',
    older: [['track', SUB, 2000], RENAME],
    newer: [['track', SUB, 5000]],
    expected: { [PARENT]: { timeSpent: 8000 } },
  },
  {
    name: 'tracked, then tracked and renamed elsewhere',
    older: [['track', SUB, 5000]],
    newer: [['track', SUB, 2000], RENAME],
    expected: { [PARENT]: { timeSpent: 8000 } },
  },
  {
    name: 'tracked and renamed, then completed elsewhere',
    older: [['track', SUB, 2000], RENAME],
    newer: [['doneTask', SUB, true]],
    expected: { [PARENT]: { timeSpent: 3000, timeEstimate: ESTIMATE } },
  },
  {
    name: 'renamed, then moved to another parent elsewhere',
    older: [RENAME],
    newer: [['moveSubTask']],
    expected: {
      [PARENT]: { timeSpent: 0, timeEstimate: ESTIMATE },
      [OTHER_PARENT]: { timeSpent: BASE, timeEstimate: ESTIMATE - BASE },
    },
  },
  {
    // Each row brings one back below a parent that has its own time now.
    name: 'all subtasks deleted and the parent tracked, then both renamed elsewhere',
    older: [
      ['deleteSubTask', SIBLING],
      ['deleteSubTask', SUB],
      ['track', PARENT, 4000],
    ],
    newer: [RENAME, ['renameTask', SIBLING, 'renamed too']],
    expected: { [PARENT]: { timeSpent: BASE + 4000 } },
  },
];

const runStep = async (harness: SyncFuzzHarness, step: Step): Promise<void> => {
  if (step[0] === 'moveSubTask') {
    await harness.dispatch(
      moveSubTask({
        taskId: SUB,
        srcTaskId: PARENT,
        targetTaskId: OTHER_PARENT,
        afterTaskId: null,
      }),
    );
  } else if (step[0] === 'deleteSubTask') {
    const { tasks } = viewOf(await harness.state());
    const task = tasks.find(({ id }) => id === step[1]) as Task;
    await harness.dispatch(
      TaskSharedActions.deleteTask({ task: { ...task, subTasks: [] } }),
    );
  } else {
    await executeIntent(harness, step);
  }
};

/**
 * #12609, subtask case: the winning side of such a crossing uploads the whole
 * subtask as an LWW row. Receivers wrote it without recalculating the totals
 * its parent stores, so those stayed right only on the device that had won.
 */
describe('#12609 parent totals of a subtask synced as an LWW row', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const expectTotals = async (
    crossing: Crossing,
    isOlderFirst: boolean,
  ): Promise<void> => {
    const harness = await SyncFuzzHarness.create();
    const older = await harness.addDevice('C');
    const newer = await harness.addDevice('B');
    const run = async (device: FuzzDevice, steps: readonly Step[]): Promise<void> => {
      for (const step of steps) {
        harness.tick();
        await harness.as(device, () => runStep(harness, step));
      }
    };

    await run(older, SETUP_INTENTS);
    for (const [id, timeSpent] of [
      [SUB, BASE],
      [SIBLING, 0],
    ] as const) {
      const task = {
        ...DEFAULT_TASK,
        id,
        title: id,
        projectId: 'INBOX_PROJECT',
        timeEstimate: ESTIMATE,
        timeSpent,
        timeSpentOnDay: timeSpent ? { [fuzzDay()]: timeSpent } : {},
      };
      await harness.as(older, () =>
        harness.dispatch(addSubTask({ task, parentId: PARENT })),
      );
    }
    await harness.sync(older);
    await harness.sync(newer);
    await run(older, crossing.older);
    await run(newer, crossing.newer);

    const devices = isOlderFirst ? [older, newer] : [newer, older];
    for (let round = 0; round < 3; round++) {
      harness.tick();
      for (const device of devices) await harness.sync(device);
    }
    const expectOn = async (device: FuzzDevice, when: string): Promise<void> => {
      const { tasks } = viewOf(await harness.as(device, () => harness.state()));
      for (const [id, { timeSpent, timeEstimate }] of Object.entries(crossing.expected)) {
        expect(tasks.find((task) => task.id === id))
          .withContext(`${id} on ${device.name}, ${when}`)
          .toEqual(
            jasmine.objectContaining({
              timeSpent,
              timeSpentOnDay: timeSpent ? { [fuzzDay()]: timeSpent } : {},
              ...(timeEstimate === undefined ? {} : { timeEstimate }),
            }),
          );
      }
    };
    for (const device of devices) {
      await expectOn(device, 'live');
      await harness.restart(device);
      await expectOn(device, 'restarted');
    }
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);
    await expectOn(fresh, 'fresh');
    expect(harness.events).toEqual([]);
  };

  for (const crossing of CROSSINGS) {
    for (const isOlderFirst of [true, false]) {
      it(`match on every device (${crossing.name}; the ${isOlderFirst ? 'older' : 'newer'} side syncs first)`, () =>
        expectTotals(crossing, isOlderFirst));
    }
  }
});
