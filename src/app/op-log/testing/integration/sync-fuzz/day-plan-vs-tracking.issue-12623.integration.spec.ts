import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { addSubTask } from '../../../../features/tasks/store/task.actions';
import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import {
  executeIntent,
  fuzzDay,
  Intent,
  SETUP_INTENTS,
  viewOf,
} from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const TASK_ID = 't3';
const SUB_TASK_ID = 'sub';
const DAY_BEFORE = '2098-12-04';
const OTHER_DAY = '2099-01-05';
const LATER_DAY = '2099-02-06';

interface Order {
  isPlanNewer: boolean;
  plannerSyncsFirst: boolean;
  providerId?: SyncProviderId.Dropbox;
  /** Drags the task onto the day in the planner instead of the context menu. */
  isDrag?: boolean;
  /** The task has a day already; the tracker moves it to Today by hand. */
  isPlannedBefore?: boolean;
  /** An edit of the same task beside the plan, which must survive it. */
  renameOn?: 'planner' | 'tracker';
  /** The tracker's upload lands between the planner's download and upload. */
  isUploadRace?: boolean;
  /** The first device saves a snapshot, as an app start does, before the other syncs. */
  isSnapshotBetween?: boolean;
}

/**
 * #12623: planning a task for a day declares `PLANNER`, the plan for today that
 * tracking adds declares `TASK`, so the two were never compared and each device
 * kept the other one's day.
 */
describe('#12623 a task planned for another day while another device tracks it', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const taskOf = async (harness: SyncFuzzHarness, id = TASK_ID): Promise<Task> =>
    viewOf(await harness.state()).tasks.find((t) => t.id === id) as Task;

  const dragToOtherDay = async (harness: SyncFuzzHarness): Promise<void> => {
    const task = await taskOf(harness);
    return harness.dispatch(
      PlannerActions.transferTask({
        task,
        prevDay: task.dueDay ?? '',
        newDay: OTHER_DAY,
        targetIndex: 0,
        today: fuzzDay(),
      }),
    );
  };

  const planForToday = (
    harness: SyncFuzzHarness,
    id = TASK_ID,
    parentId?: string,
  ): Promise<void> =>
    harness.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: [id],
        today: fuzzDay(),
        startOfNextDayDiffMs: 0,
        parentTaskMap: { [id]: parentId },
      }),
    );

  const planFor = async (
    harness: SyncFuzzHarness,
    day = OTHER_DAY,
    id = TASK_ID,
  ): Promise<void> =>
    harness.dispatch(
      PlannerActions.planTaskForDay({ task: await taskOf(harness, id), day }),
    );

  const plannerDaysOf = async (harness: SyncFuzzHarness): Promise<string[]> => {
    const { days } = (await harness.state())['planner'] as {
      days: Record<string, string[]>;
    };
    return Object.keys(days).filter((day) => days[day].includes(TASK_ID));
  };

  const todayOrderOf = async (harness: SyncFuzzHarness): Promise<string[]> => {
    const { entities } = (await harness.state())['tag'] as {
      entities: Record<string, { taskIds: string[] }>;
    };
    return entities['TODAY'].taskIds;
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

  /** Further syncs write nothing: no device keeps answering another one. */
  const expectSettled = async (
    harness: SyncFuzzHarness,
    devices: FuzzDevice[],
  ): Promise<void> => {
    const uploaded = harness.wire.latestSeq;
    await syncRounds(harness, devices);
    expect(harness.wire.latestSeq).withContext('ops uploaded').toBe(uploaded);
    for (const device of devices) {
      expect(await harness.pendingOpCount(device))
        .withContext(device.name)
        .toBe(0);
    }
  };

  const expectNewestDayEverywhere = async (order: Order): Promise<void> => {
    const { isPlanNewer, plannerSyncsFirst, providerId, renameOn } = order;
    // Any options object selects the file transport, so SuperSync passes none.
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const tracker = await harness.addDevice('C');
    const planner = await harness.addDevice('B');
    const run = async (device: FuzzDevice, intent: Intent): Promise<void> => {
      harness.tick();
      await harness.as(device, () => executeIntent(harness, intent));
    };

    for (const intent of SETUP_INTENTS) await run(tracker, intent);
    if (order.isPlannedBefore) {
      await harness.as(tracker, () => planFor(harness, DAY_BEFORE));
    }
    await harness.sync(tracker);
    await harness.sync(planner);

    const track = async (): Promise<void> => {
      await run(tracker, ['track', TASK_ID, 2000]);
      // Tracking leaves a planned task on its day.
      if (order.isPlannedBefore) {
        await harness.as(tracker, () => planForToday(harness));
      }
    };
    if (isPlanNewer) await track();
    harness.tick();
    await harness.as(planner, () =>
      order.isDrag ? dragToOtherDay(harness) : planFor(harness),
    );
    if (!isPlanNewer) await track();
    if (renameOn) {
      const device = renameOn === 'planner' ? planner : tracker;
      await run(device, ['renameTask', TASK_ID, 'renamed']);
    }

    const devices = plannerSyncsFirst ? [planner, tracker] : [tracker, planner];
    if (order.isUploadRace) {
      const download = planner.client.downloadOps.bind(planner.client);
      planner.client.downloadOps = async (sinceSeq) => {
        planner.client.downloadOps = download;
        return { ops: [], hasMore: false, latestSeq: sinceSeq };
      };
    }
    if (order.isSnapshotBetween) {
      await harness.sync(devices[0]);
      await harness.compact(devices[0]);
    }
    await syncRounds(harness, devices);
    await expectSettled(harness, devices);
    for (const device of devices) await harness.restart(device);
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);

    const todayOrder = await harness.as(fresh, () => todayOrderOf(harness));
    for (const device of [...devices, fresh]) {
      expect(await harness.as(device, () => todayOrderOf(harness)))
        .withContext(`Today order on ${device.name}`)
        .toEqual(todayOrder);
      const { dueDay, timeSpent, title } = await harness.as(device, () =>
        taskOf(harness),
      );
      const plannerDays = await harness.as(device, () => plannerDaysOf(harness));
      expect({ dueDay, timeSpent, title, plannerDays })
        .withContext(device.name)
        .toEqual({
          dueDay: isPlanNewer ? OTHER_DAY : fuzzDay(),
          timeSpent: 2000,
          title: renameOn ? 'renamed' : TASK_ID,
          plannerDays: isPlanNewer ? [OTHER_DAY] : [],
        });
    }
    expect(harness.events).toEqual([]);
  };

  for (const isPlanNewer of [true, false]) {
    for (const plannerSyncsFirst of [true, false]) {
      const order = { isPlanNewer, plannerSyncsFirst };
      const name = `plan ${isPlanNewer ? 'newer' : 'older'}, syncs ${plannerSyncsFirst ? 'first' : 'last'}`;

      it(`keeps the newest day (SuperSync, ${name})`, () =>
        expectNewestDayEverywhere(order));

      it(`keeps the newest day (Dropbox, ${name})`, () =>
        expectNewestDayEverywhere({ ...order, providerId: SyncProviderId.Dropbox }));

      it(`keeps the newest day when the task was dragged in the planner (${name})`, () =>
        expectNewestDayEverywhere({ ...order, isDrag: true }));

      it(`keeps the newest day when the task was dragged from another day (${name})`, () =>
        expectNewestDayEverywhere({ ...order, isDrag: true, isPlannedBefore: true }));

      it(`keeps the newest day when the first device saved a snapshot since (${name})`, () =>
        expectNewestDayEverywhere({ ...order, isSnapshotBetween: true }));

      it(`keeps a rename beside the plan (${name})`, () =>
        expectNewestDayEverywhere({ ...order, renameOn: 'planner' }));

      it(`keeps a rename beside the tracking (${name})`, () =>
        expectNewestDayEverywhere({ ...order, renameOn: 'tracker' }));
    }
  }

  for (const isPlanNewer of [true, false]) {
    it(`keeps the newest day when the tracker uploads during the planner's sync (plan ${isPlanNewer ? 'newer' : 'older'})`, () =>
      expectNewestDayEverywhere({
        isPlanNewer,
        plannerSyncsFirst: false,
        isUploadRace: true,
      }));
  }

  /** Crosses an older plan on one device with a newer plan for today. */
  const crossWithThirdDevice = async (options: {
    plannerSyncsFirst: boolean;
    providerId?: SyncProviderId.Dropbox;
    /** Crosses the plans on a subtask whose parent is in Today already. */
    isSubTask?: boolean;
    /** Plans the task once more after the crossing has settled. */
    laterPlanOn?: 'planner' | 'tracker';
    expectedDay: string;
  }): Promise<void> => {
    const { providerId, isSubTask } = options;
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const tracker = await harness.addDevice('C');
    const planner = await harness.addDevice('B');
    const observer = await harness.addDevice('D');
    const id = isSubTask ? SUB_TASK_ID : TASK_ID;
    const on = async (device: FuzzDevice, fn: () => Promise<unknown>): Promise<void> => {
      harness.tick();
      await harness.as(device, fn);
    };

    for (const intent of SETUP_INTENTS) {
      await on(tracker, () => executeIntent(harness, intent));
    }
    if (isSubTask) {
      await on(tracker, async () => {
        const task = { ...(await taskOf(harness)), id, title: id };
        await harness.dispatch(addSubTask({ task, parentId: TASK_ID }));
      });
      await on(tracker, () => planForToday(harness));
    }
    for (const device of [tracker, planner, observer]) await harness.sync(device);

    await on(planner, () => planFor(harness, OTHER_DAY, id));
    await on(tracker, () => planForToday(harness, id, isSubTask ? TASK_ID : undefined));
    const devices = options.plannerSyncsFirst ? [planner, tracker] : [tracker, planner];
    await syncRounds(harness, devices);
    if (options.laterPlanOn) {
      const device = options.laterPlanOn === 'planner' ? planner : tracker;
      await on(device, () => planFor(harness, LATER_DAY));
      await syncRounds(harness, devices);
    }
    await syncRounds(harness, [observer, ...devices]);
    await expectSettled(harness, [observer, ...devices]);
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);

    for (const device of [...devices, observer, fresh]) {
      const { dueDay } = await harness.as(device, () => taskOf(harness, id));
      expect(dueDay).withContext(device.name).toBe(options.expectedDay);
    }
    expect(harness.events).toEqual([]);
  };

  for (const plannerSyncsFirst of [true, false]) {
    const name = `planner syncs ${plannerSyncsFirst ? 'first' : 'last'}`;

    it(`reaches a third device that synced before (SuperSync, ${name})`, () =>
      crossWithThirdDevice({ plannerSyncsFirst, expectedDay: fuzzDay() }));

    it(`reaches a third device that synced before (Dropbox, ${name})`, () =>
      crossWithThirdDevice({
        plannerSyncsFirst,
        providerId: SyncProviderId.Dropbox,
        expectedDay: fuzzDay(),
      }));

    // Planning a subtask for today does nothing while its parent is in Today.
    it(`keeps the older day when the newer plan did nothing (${name})`, () =>
      crossWithThirdDevice({
        plannerSyncsFirst,
        isSubTask: true,
        expectedDay: OTHER_DAY,
      }));

    for (const laterPlanOn of ['planner', 'tracker'] as const) {
      it(`takes a later plan made on the ${laterPlanOn} (${name})`, () =>
        crossWithThirdDevice({ plannerSyncsFirst, laterPlanOn, expectedDay: LATER_DAY }));
    }
  }
});
