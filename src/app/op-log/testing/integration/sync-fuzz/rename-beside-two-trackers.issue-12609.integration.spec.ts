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
const RENAMED = 'renamed';

/**
 * #12609: two devices track time on a task that is not planned for today, so
 * each also plans it (`planTasksForToday`), and one of them renames it. Both
 * plans write the due day, so the devices conflict. When the renamer's side
 * lost, its whole group was rejected and the rename stayed on that device.
 */
describe('#12609 a rename beside time tracked on two devices', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const providerId of [undefined, SyncProviderId.Dropbox]) {
    for (const isRenameFirst of [true, false]) {
      for (const [isRenamerNewer, renamerSyncsFirst] of [
        [false, false],
        [false, true],
        [true, false],
        [true, true],
      ]) {
        const edits = isRenameFirst ? 'renames then tracks' : 'tracks then renames';
        const order = `${isRenamerNewer ? 'newer' : 'older'}, syncs ${renamerSyncsFirst ? 'first' : 'last'}`;
        it(`reaches every device (${providerId ?? 'SuperSync'}, renamer ${edits}, is ${order})`, async () => {
          const harness = await SyncFuzzHarness.create({ providerId });
          const renamer = await harness.addDevice('C');
          const tracker = await harness.addDevice('B');
          const run = async (device: FuzzDevice, intent: Intent): Promise<void> => {
            harness.tick();
            await harness.as(device, () => executeIntent(harness, intent));
          };

          for (const intent of SETUP_INTENTS) await run(renamer, intent);
          await harness.sync(renamer);
          await harness.sync(tracker);

          const rename: Intent = ['renameTask', TASK_ID, RENAMED];
          const track: Intent = ['track', TASK_ID, 2000];
          if (isRenamerNewer) await run(tracker, ['track', TASK_ID, 5000]);
          for (const intent of isRenameFirst ? [rename, track] : [track, rename]) {
            await run(renamer, intent);
          }
          if (!isRenamerNewer) await run(tracker, ['track', TASK_ID, 5000]);

          const devices = renamerSyncsFirst ? [renamer, tracker] : [tracker, renamer];
          for (let round = 0; round < 4; round++) {
            harness.tick();
            for (const device of devices) await harness.sync(device);
          }
          for (const device of devices) await harness.restart(device);
          const fresh = await harness.addDevice('N');
          await harness.sync(fresh);

          for (const device of [...devices, fresh]) {
            const task = await harness.as(device, async () =>
              viewOf(await harness.state()).tasks.find((t) => t.id === TASK_ID),
            );
            expect(task)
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
        });
      }
    }
  }
});
