import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { getRepeatableTaskId } from '../../../../features/task-repeat-cfg/get-repeatable-task-id.util';
import { addTaskRepeatCfgToTask } from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { DEFAULT_TASK_REPEAT_CFG } from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { moveSubTask } from '../../../../features/tasks/store/task.actions';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const DAY = '2099-01-04';
const NEXT_DAY = '2099-01-05';
const LATER_DAY = '2099-01-09';
const APPOINTMENT = new Date(2099, 2, 7, 15).getTime();
const CFG_ID = 'cfg1';
const TASK_ID = getRepeatableTaskId(CFG_ID, DAY);
const INBOX = 'INBOX_PROJECT';

type DeviceName = 'A' | 'B';
type Step = [
  DeviceName,
  (
    | 'add'
    | 'plan'
    | 'planLater'
    | 'planBack'
    | 'setTime'
    | 'rename'
    | 'track'
    | 'done'
    | 'delete'
    | 'addSubTask'
    | 'convertInto'
    | 'moveInto'
    | 'sync'
  ),
];

interface Scenario {
  name: string;
  steps: Step[];
  expected: { dueDay?: string; dueWithTime?: number };
  /** Not kept yet when B syncs first, as before #12926. */
  isOnlyWhenASyncsFirst?: boolean;
}

/**
 * #12926: A and B both add the same copy of a repeating task, and only A plans
 * it. Planner ops declare `PLANNER`, so they are in no conflict of the task.
 */
const SCENARIOS: Scenario[] = [
  {
    name: 'a plan made before the other copy was added',
    steps: [
      ['A', 'add'],
      ['A', 'plan'],
      ['B', 'add'],
    ],
    expected: { dueDay: NEXT_DAY },
  },
  {
    name: 'a plan made after the other copy was added',
    steps: [
      ['A', 'add'],
      ['B', 'add'],
      ['A', 'plan'],
    ],
    expected: { dueDay: NEXT_DAY },
  },
  {
    name: 'a newer appointment on the other copy',
    steps: [
      ['A', 'add'],
      ['A', 'plan'],
      ['B', 'add'],
      ['B', 'setTime'],
    ],
    expected: { dueWithTime: APPOINTMENT },
  },
  {
    name: 'a plan uploaded after its copy',
    steps: [
      ['A', 'add'],
      ['A', 'sync'],
      ['B', 'add'],
      ['A', 'plan'],
    ],
    expected: { dueDay: NEXT_DAY },
    // B then resolves the two copies before the plan reaches it, and its row
    // meets A's pending plan: a row is never compared with a planner op (#12634).
    isOnlyWhenASyncsFirst: true,
  },
  {
    name: 'the newer plan when both copies are planned',
    steps: [
      ['A', 'add'],
      ['B', 'add'],
      ['A', 'plan'],
      ['B', 'planLater'],
    ],
    expected: { dueDay: LATER_DAY },
  },
  {
    name: 'the newer plan when it repeats one the other device gave up',
    steps: [
      ['A', 'add'],
      ['B', 'add'],
      ['A', 'plan'],
      ['A', 'planLater'],
      ['B', 'plan'],
    ],
    expected: { dueDay: NEXT_DAY },
  },
  // The first plan is on the other device already when the user changes it.
  ...(['planBack', 'planLater'] as const).flatMap((again): Scenario[] =>
    [[], [['A', 'track']], [['A', 'done']]].map((more) => ({
      name: `"${again}" after an uploaded plan${more.length ? ` and "${more[0][1]}"` : ''}`,
      steps: [
        ['A', 'add'],
        ['A', 'plan'],
        ['A', 'sync'],
        ['B', 'add'],
        ['A', again],
        ...(more as Step[]),
      ],
      expected: { dueDay: again === 'planBack' ? DAY : LATER_DAY },
    })),
  ),
];

/**
 * A plan is weaker than any other edit of the older copy: only a win of that
 * copy keeps the edit (#11645). Not about the day, which can still differ here
 * (#12634).
 */
const KEPT_EDITS: { edit: Step[1]; isKept: (task?: Task) => boolean }[] = [
  { edit: 'rename', isKept: (task) => task?.title === 'renamed' },
  { edit: 'track', isKept: (task) => task?.timeSpent === 5000 },
  { edit: 'done', isKept: (task) => task?.isDone === true },
  { edit: 'delete', isKept: (task) => !task },
];

/** The whole copy must not win for its plan: that would drop subtasks of the other one. */
const SUBTASKS: { name: string; steps: Step[]; child: string }[] = [
  ...(
    [
      ['addSubTask', 'sub1'],
      ['convertInto', 't2'],
      ['moveInto', 'sub0'],
    ] as const
  ).map(([what, child]) => ({
    name: `the subtask of "${what}" on the other copy`,
    steps: [
      ['A', 'add'],
      ['A', 'plan'],
      ['B', 'add'],
      ['B', what],
    ] as Step[],
    child,
  })),
  {
    name: 'a subtask added after the other copy was uploaded',
    steps: [
      ['A', 'add'],
      ['B', 'add'],
      ['B', 'sync'],
      ['A', 'plan'],
      ['A', 'sync'],
      ['B', 'addSubTask'],
    ],
    child: 'sub1',
  },
];

describe('a planned copy of a repeating task that two devices add (#12926)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const taskOf = async (harness: SyncFuzzHarness): Promise<Task> =>
    viewOf(await harness.state()).tasks.find((t) => t.id === TASK_ID) as Task;

  const edit = async (harness: SyncFuzzHarness, what: Step[1]): Promise<void> => {
    if (what === 'add') {
      return harness.dispatch(
        TaskSharedActions.addTask({
          // As TaskRepeatCfgService adds it.
          task: {
            ...DEFAULT_TASK,
            id: TASK_ID,
            title: 'Daily',
            projectId: INBOX,
            repeatCfgId: CFG_ID,
            dueDay: DAY,
            created: new Date(2099, 0, 4, 12).getTime(),
          } as Task,
          workContextId: INBOX,
          workContextType: WorkContextType.PROJECT,
          isAddToBacklog: false,
          isAddToBottom: false,
        }),
      );
    }
    if (what === 'rename') {
      return void (await executeIntent(harness, ['renameTask', TASK_ID, 'renamed']));
    }
    if (what === 'track') {
      return void (await executeIntent(harness, ['track', TASK_ID, 5000]));
    }
    if (what === 'done') {
      return void (await executeIntent(harness, ['doneTask', TASK_ID, true]));
    }
    if (what === 'delete') {
      return void (await executeIntent(harness, ['deleteTask', TASK_ID]));
    }
    if (what === 'addSubTask') {
      return void (await executeIntent(harness, ['addSubTask', 'sub1', TASK_ID, null]));
    }
    if (what === 'convertInto') {
      return harness.dispatch(
        TaskSharedActions.convertToSubTask({
          taskId: 't2',
          targetParentId: TASK_ID,
          afterTaskId: null,
        }),
      );
    }
    if (what === 'moveInto') {
      return harness.dispatch(
        moveSubTask({
          taskId: 'sub0',
          srcTaskId: 't1',
          targetTaskId: TASK_ID,
          afterTaskId: null,
        }),
      );
    }
    const task = await taskOf(harness);
    return harness.dispatch(
      what === 'setTime'
        ? TaskSharedActions.scheduleTaskWithTime({
            task,
            dueWithTime: APPOINTMENT,
            remindAt: APPOINTMENT,
            isMoveToBacklog: false,
          })
        : PlannerActions.planTaskForDay({
            task,
            day: { plan: NEXT_DAY, planLater: LATER_DAY, planBack: DAY }[
              what as 'plan' | 'planLater' | 'planBack'
            ],
          }),
    );
  };

  const run = async (
    steps: Step[],
    order: DeviceName[],
    providerId?: SyncProviderId.Dropbox,
  ): Promise<{ harness: SyncFuzzHarness; devices: FuzzDevice[] }> => {
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const devices: Record<DeviceName, FuzzDevice> = {
      A: await harness.addDevice('A'),
      B: await harness.addDevice('B'),
    };
    await harness.as(devices.A, async () => {
      for (const intent of SETUP_INTENTS) await executeIntent(harness, intent);
      await executeIntent(harness, ['addSubTask', 'sub0', 't1', null]);
      await harness.dispatch(
        addTaskRepeatCfgToTask({
          taskId: 't3',
          taskRepeatCfg: {
            ...DEFAULT_TASK_REPEAT_CFG,
            id: CFG_ID,
            title: 'Daily',
            projectId: INBOX,
            startDate: '2098-12-01',
          },
        }),
      );
    });
    await harness.sync(devices.A);
    await harness.sync(devices.B);
    for (const [device, what] of steps) {
      harness.tick();
      if (what === 'sync') await harness.sync(devices[device]);
      else await harness.as(devices[device], () => edit(harness, what));
    }
    const syncAll = async (): Promise<void> => {
      harness.tick();
      for (const device of order) await harness.sync(devices[device]);
    };
    for (let round = 0; round < 3; round++) await syncAll();
    const uploaded = harness.wire.latestSeq;
    await syncAll();
    expect(harness.wire.latestSeq).withContext('ops uploaded').toBe(uploaded);
    await harness.restart(devices.A);
    await harness.restart(devices.B);
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);
    return { harness, devices: [devices.A, devices.B, fresh] };
  };

  for (const { name, steps, expected, isOnlyWhenASyncsFirst } of SCENARIOS) {
    for (const order of [
      ['A', 'B'],
      ['B', 'A'],
    ] as DeviceName[][]) {
      if (isOnlyWhenASyncsFirst && order[0] !== 'A') continue;
      for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
        it(`keeps ${name} (${providerId ?? 'SuperSync'}, ${order[0]} syncs first)`, async () => {
          const { harness, devices } = await run(steps, order, providerId);

          for (const device of devices) {
            const { dueDay, dueWithTime } = await harness.as(device, () =>
              taskOf(harness),
            );
            expect([dueDay ?? undefined, dueWithTime ?? undefined])
              .withContext(device.name)
              .toEqual([expected.dueDay, expected.dueWithTime]);
          }
          expect(harness.events).toEqual([]);
        });
      }
    }
  }

  for (const order of [
    ['A', 'B'],
    ['B', 'A'],
  ] as DeviceName[][]) {
    for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
      const suffix = `(${providerId ?? 'SuperSync'}, ${order[0]} syncs first)`;

      for (const { edit: what, isKept } of KEPT_EDITS) {
        it(`keeps "${what}" on the other, older copy ${suffix}`, async () => {
          const { harness, devices } = await run(
            [
              ['B', 'add'],
              ['B', what],
              ['A', 'add'],
              ['A', 'plan'],
            ],
            order,
            providerId,
          );
          for (const device of devices) {
            const task = await harness.as(device, () => taskOf(harness));
            expect(isKept(task)).withContext(device.name).toBeTrue();
          }
        });
      }

      for (const { name, steps, child } of SUBTASKS) {
        it(`keeps ${name} and the plan ${suffix}`, async () => {
          const { harness, devices } = await run(steps, order, providerId);
          for (const device of devices) {
            const { subTaskIds, dueDay } = await harness.as(device, () =>
              taskOf(harness),
            );
            expect([subTaskIds, dueDay])
              .withContext(device.name)
              .toEqual([[child], NEXT_DAY]);
          }
        });
      }
    }
  }
});
