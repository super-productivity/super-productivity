import { addSubTask } from '../../../../features/tasks/store/task.actions';
import { DEFAULT_TASK } from '../../../../features/tasks/task.model';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import {
  executeIntent,
  fuzzDay,
  Intent,
  SETUP_INTENTS,
  viewOf,
} from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';
import { runFuzz } from './sync-fuzz-runner';

const TASK_ID = 't3';
const SUB_TASK_ID = 's1';
const RENAMED = 'renamed';

interface Order {
  isRenameFirst: boolean;
  isRenamerNewer: boolean;
  renamerSyncsFirst: boolean;
  providerId?: SyncProviderId.Dropbox;
  /** Both track and rename a subtask of the task instead. */
  isSubTask?: boolean;
  /** The other device's upload lands between the renamer's download and upload. */
  isUploadRace?: boolean;
}

/** An order in which the rename was lost. */
const LOSING_ORDER: Order = {
  isRenameFirst: true,
  isRenamerNewer: false,
  renamerSyncsFirst: false,
};

/**
 * #12609: two devices track time on a task that is not planned for today, so
 * each also plans it (`planTasksForToday`), and one of them renames it. Both
 * plans write the due day, so the devices conflict. When the renamer's side
 * lost, its whole group was rejected and the rename stayed on that device.
 */
describe('#12609 a rename beside time tracked on two devices', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const expectNothingLost = async (order: Order): Promise<void> => {
    const { isRenameFirst, isRenamerNewer, renamerSyncsFirst } = order;
    const taskId = order.isSubTask ? SUB_TASK_ID : TASK_ID;
    const { providerId } = order;
    // Any options object selects the file transport, so SuperSync passes none.
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const renamer = await harness.addDevice('C');
    const tracker = await harness.addDevice('B');
    const run = async (device: FuzzDevice, intent: Intent): Promise<void> => {
      harness.tick();
      await harness.as(device, () => executeIntent(harness, intent));
    };

    for (const intent of SETUP_INTENTS) await run(renamer, intent);
    if (order.isSubTask) {
      const task = {
        ...DEFAULT_TASK,
        id: taskId,
        title: taskId,
        projectId: 'INBOX_PROJECT',
      };
      await harness.as(renamer, () =>
        harness.dispatch(addSubTask({ task, parentId: TASK_ID })),
      );
    }
    await harness.sync(renamer);
    await harness.sync(tracker);

    const rename: Intent = ['renameTask', taskId, RENAMED];
    const track: Intent = ['track', taskId, 2000];
    if (isRenamerNewer) await run(tracker, ['track', taskId, 5000]);
    for (const intent of isRenameFirst ? [rename, track] : [track, rename]) {
      await run(renamer, intent);
    }
    if (!isRenamerNewer) await run(tracker, ['track', taskId, 5000]);

    const devices = renamerSyncsFirst ? [renamer, tracker] : [tracker, renamer];
    if (order.isUploadRace) {
      const download = renamer.client.downloadOps.bind(renamer.client);
      renamer.client.downloadOps = async (sinceSeq) => {
        renamer.client.downloadOps = download;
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
      const synced = await harness.as(device, async () =>
        viewOf(await harness.state()).tasks.find((t) => t.id === taskId),
      );
      expect(synced)
        .withContext(device.name)
        .toEqual(
          jasmine.objectContaining({
            title: RENAMED,
            timeSpent: 7000,
            timeSpentOnDay: { [fuzzDay()]: 7000 },
            dueDay: fuzzDay(),
          }),
        );
    }
    expect(harness.events).toEqual([]);
  };

  for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
    for (const isRenameFirst of [true, false]) {
      for (const isRenamerNewer of [false, true]) {
        for (const renamerSyncsFirst of [false, true]) {
          const edits = isRenameFirst ? 'renames then tracks' : 'tracks then renames';
          const order = `${isRenamerNewer ? 'newer' : 'older'}, syncs ${renamerSyncsFirst ? 'first' : 'last'}`;
          it(`reaches every device (${providerId ?? 'SuperSync'}, renamer ${edits}, is ${order})`, () =>
            expectNothingLost({
              isRenameFirst,
              isRenamerNewer,
              renamerSyncsFirst,
              providerId,
            }));
        }
      }
    }
  }

  for (const isRenameFirst of [true, false]) {
    it(`reaches every device when the task is a subtask (renamed ${isRenameFirst ? 'before' : 'after'} tracking)`, () =>
      expectNothingLost({ ...LOSING_ORDER, isRenameFirst, isSubTask: true }));
  }

  it('reaches every device when the other device uploads during the sync of the renamer', () =>
    expectNothingLost({ ...LOSING_ORDER, isUploadRace: true }));

  // A single-task move is a readable edit, so it is re-sent as `projectId`.
  // runFuzz compares every device's project lists and checks the move survived.
  it('keeps a project move beside the plan that lost', async () => {
    const { failures } = await runFuzz({
      steps: [
        { d: 'C', a: ['moveTask', TASK_ID, 'p1'] },
        { d: 'C', a: ['track', TASK_ID, 2000] },
        { d: 'B', a: ['track', TASK_ID, 5000] },
        { d: 'B', s: 1 },
        { d: 'C', s: 1 },
        { d: 'B', s: 1 },
      ],
    });
    expect(failures).toEqual([]);
  });
});
