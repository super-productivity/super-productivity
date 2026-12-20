import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { Task } from '../../../../features/tasks/task.model';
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
const OTHER_DAY = '2099-01-05';

interface Order {
  isPlanNewer: boolean;
  plannerSyncsFirst: boolean;
  providerId?: SyncProviderId.Dropbox;
  /** Drags the task onto the day in the planner instead of the context menu. */
  isDrag?: boolean;
  /** An edit of the same task beside the plan, which must survive it. */
  renameOn?: 'planner' | 'tracker';
  /** The tracker's upload lands between the planner's download and upload. */
  isUploadRace?: boolean;
}

/**
 * #12623: planning a task for a day declares `PLANNER`, the plan for today that
 * tracking adds declares `TASK`, so the two were never compared and each device
 * kept the other one's day.
 */
describe('#12623 a task planned for another day while another device tracks it', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const taskOf = async (harness: SyncFuzzHarness): Promise<Task> =>
    viewOf(await harness.state()).tasks.find((t) => t.id === TASK_ID) as Task;

  const planForOtherDay = async (
    harness: SyncFuzzHarness,
    isDrag?: boolean,
  ): Promise<void> => {
    const task = await taskOf(harness);
    await harness.dispatch(
      isDrag
        ? PlannerActions.transferTask({
            task,
            prevDay: '',
            newDay: OTHER_DAY,
            targetIndex: 0,
            today: fuzzDay(),
          })
        : PlannerActions.planTaskForDay({ task, day: OTHER_DAY }),
    );
  };

  const plannerDaysOf = async (harness: SyncFuzzHarness): Promise<string[]> => {
    const { days } = (await harness.state())['planner'] as {
      days: Record<string, string[]>;
    };
    return Object.keys(days).filter((day) => days[day].includes(TASK_ID));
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
    await harness.sync(tracker);
    await harness.sync(planner);

    const track = (): Promise<void> => run(tracker, ['track', TASK_ID, 2000]);
    if (isPlanNewer) await track();
    harness.tick();
    await harness.as(planner, () => planForOtherDay(harness, order.isDrag));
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
    for (let round = 0; round < 4; round++) {
      harness.tick();
      for (const device of devices) await harness.sync(device);
    }
    for (const device of devices) await harness.restart(device);
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);

    for (const device of [...devices, fresh]) {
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
});
