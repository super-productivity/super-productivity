import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, fuzzDay, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const TASK_ID = 't3';
const OTHER_DAY = '2099-01-05';
const APPOINTMENT = new Date(2099, 2, 7, 15).getTime();

type DeviceName = 'B' | 'C';
type Edit =
  | 'planForDay'
  | 'planForToday'
  | 'setTime'
  | 'moveTime'
  | 'dismissReminder'
  | 'clear'
  | 'rename'
  | 'track';
type Step = [DeviceName, Edit];

interface Scenario {
  name: string;
  /** Synced to both devices before they go offline. */
  before?: Step[];
  steps: Step[];
  expected: { dueDay?: string; dueWithTime?: number; remindAt?: number };
}

const onDay = (dueDay: string): Scenario['expected'] => ({ dueDay });
const APPOINTED = { dueWithTime: APPOINTMENT, remindAt: APPOINTMENT };
const CLEARED = {};

/**
 * #12634: planning a task for a day declares `PLANNER`, every other edit of the same
 * task declares `TASK`, so the two are never compared as a conflict although
 * both write the task's plan.
 */
const SCENARIOS: Scenario[] = [
  // Two devices plan the same task: the newest plan is kept.
  {
    name: 'a newer appointment beside a day plan',
    steps: [
      ['B', 'planForDay'],
      ['C', 'setTime'],
    ],
    expected: APPOINTED,
  },
  {
    name: 'a newer day plan beside an appointment',
    steps: [
      ['C', 'setTime'],
      ['B', 'planForDay'],
    ],
    expected: onDay(OTHER_DAY),
  },
  {
    name: 'a newer, moved appointment beside a day plan',
    before: [['C', 'setTime']],
    steps: [
      ['B', 'planForDay'],
      ['C', 'moveTime'],
    ],
    expected: {
      dueWithTime: APPOINTMENT + 3600000,
      remindAt: APPOINTMENT + 3600000,
    },
  },
  {
    name: 'a dismissed reminder of a newer appointment beside a day plan',
    steps: [
      ['B', 'planForDay'],
      ['C', 'setTime'],
      ['C', 'dismissReminder'],
    ],
    expected: { dueWithTime: APPOINTMENT },
  },
  {
    name: 'a newer clear beside a day plan',
    before: [['C', 'planForToday']],
    steps: [
      ['B', 'planForDay'],
      ['C', 'clear'],
    ],
    expected: CLEARED,
  },
  {
    name: 'a newer day plan beside a clear',
    before: [['C', 'planForToday']],
    steps: [
      ['C', 'clear'],
      ['B', 'planForDay'],
    ],
    expected: onDay(OTHER_DAY),
  },
  // One device changes its own plan while the other edits something else.
  ...(['rename', 'track'] as const).flatMap((edit): Scenario[] => [
    {
      name: `a plan cleared again beside "${edit}"`,
      before: [['C', 'planForToday']],
      steps: [
        ['B', edit],
        ['C', 'planForDay'],
        ['C', 'clear'],
      ],
      expected: CLEARED,
    },
    {
      name: `a plan given a time beside "${edit}"`,
      before: [['C', 'planForToday']],
      steps: [
        ['B', edit],
        ['C', 'planForDay'],
        ['C', 'setTime'],
      ],
      expected: APPOINTED,
    },
  ]),
];

describe('a day plan crossing another edit of the same task', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const taskOf = async (harness: SyncFuzzHarness): Promise<Task> =>
    viewOf(await harness.state()).tasks.find((t) => t.id === TASK_ID) as Task;

  const edit = async (harness: SyncFuzzHarness, what: Edit): Promise<void> => {
    const task = await taskOf(harness);
    switch (what) {
      case 'planForDay':
        return harness.dispatch(PlannerActions.planTaskForDay({ task, day: OTHER_DAY }));
      case 'planForToday':
        return harness.dispatch(
          TaskSharedActions.planTasksForToday({
            taskIds: [TASK_ID],
            today: fuzzDay(),
            startOfNextDayDiffMs: 0,
            parentTaskMap: { [TASK_ID]: undefined },
          }),
        );
      case 'setTime':
        return harness.dispatch(
          TaskSharedActions.scheduleTaskWithTime({
            task,
            dueWithTime: APPOINTMENT,
            remindAt: APPOINTMENT,
            isMoveToBacklog: false,
          }),
        );
      case 'moveTime':
        return harness.dispatch(
          TaskSharedActions.reScheduleTaskWithTime({
            task,
            dueWithTime: APPOINTMENT + 3600000,
            remindAt: APPOINTMENT + 3600000,
            isMoveToBacklog: false,
          }),
        );
      case 'dismissReminder':
        return harness.dispatch(TaskSharedActions.dismissReminderOnly({ id: TASK_ID }));
      case 'clear':
        return harness.dispatch(
          TaskSharedActions.unscheduleTask({ id: TASK_ID, today: fuzzDay() }),
        );
      case 'rename':
        return void (await executeIntent(harness, ['renameTask', TASK_ID, 'renamed']));
      case 'track':
        return void (await executeIntent(harness, ['track', TASK_ID, 2000]));
    }
  };

  const syncRounds = async (
    harness: SyncFuzzHarness,
    devices: FuzzDevice[],
  ): Promise<void> => {
    for (let round = 0; round < 3; round++) {
      harness.tick();
      for (const device of devices) await harness.sync(device);
    }
  };

  const expectPlanEverywhere = async (
    { before = [], steps, expected }: Scenario,
    firstToSync: DeviceName,
    providerId?: SyncProviderId.Dropbox,
  ): Promise<void> => {
    // Any options object selects the file transport, so SuperSync passes none.
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const C = await harness.addDevice('C');
    const B = await harness.addDevice('B');
    const run = async ([name, what]: Step): Promise<void> => {
      harness.tick();
      await harness.as(name === 'B' ? B : C, () => edit(harness, what));
    };

    await harness.as(C, async () => {
      for (const intent of SETUP_INTENTS) await executeIntent(harness, intent);
    });
    for (const step of before) await run(step);
    await harness.sync(C);
    await harness.sync(B);
    for (const step of steps) await run(step);

    const devices = firstToSync === 'B' ? [B, C] : [C, B];
    await syncRounds(harness, devices);
    // Further syncs write nothing: no device keeps answering the other one.
    const uploaded = harness.wire.latestSeq;
    await syncRounds(harness, devices);
    expect(harness.wire.latestSeq).withContext('ops uploaded').toBe(uploaded);
    for (const device of devices) await harness.restart(device);
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);

    // Only the plan: the older edit beside it can still be lost (#10379), and the
    // planner's list can keep the task on its old day (#12072).
    for (const device of [...devices, fresh]) {
      const { dueDay, dueWithTime, remindAt } = await harness.as(device, () =>
        taskOf(harness),
      );
      expect([dueDay ?? undefined, dueWithTime ?? undefined, remindAt ?? undefined])
        .withContext(device.name)
        .toEqual([expected.dueDay, expected.dueWithTime, expected.remindAt]);
    }
    expect(harness.events).toEqual([]);
  };

  for (const scenario of SCENARIOS) {
    for (const firstToSync of ['B', 'C'] as const) {
      for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
        it(`keeps ${scenario.name} (${providerId ?? 'SuperSync'}, ${firstToSync} syncs first)`, () =>
          expectPlanEverywhere(scenario, firstToSync, providerId));
      }
    }
  }
});
