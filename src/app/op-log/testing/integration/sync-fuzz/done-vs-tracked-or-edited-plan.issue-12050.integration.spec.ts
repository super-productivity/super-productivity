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
const TRACKED_MS = 3000;
const RENAMED = 'renamed on phone';

/** What the phone does to the unscheduled task while the desktop marks it done. */
type PhoneSide = 'track' | 'planThenRename';

/**
 * #12050 cases 1-3: the desktop marks a task done; the phone, unsynced, either
 * starts the timer on it (which plans it for today beside a time delta) or adds
 * it to Today and then renames it. Every device must end with the done, the
 * due day, and the phone's time or title.
 */
describe('#12050 a done crossing a tracked or edited "add to today"', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const providerId of [undefined, SyncProviderId.Dropbox]) {
    for (const phoneSide of ['track', 'planThenRename'] as PhoneSide[]) {
      for (const [doneIsNewer, desktopSyncsFirst] of [
        [true, true],
        [false, true],
        [true, false],
        [false, false],
      ]) {
        const order = `done is ${doneIsNewer ? 'newer' : 'older'}, ${desktopSyncsFirst ? 'desktop' : 'phone'} syncs first`;
        const provider = providerId ?? 'SuperSync';
        it(`keeps every edit on every device (${provider}, phone: ${phoneSide}, ${order})`, async () => {
          const harness = await SyncFuzzHarness.create(providerId && { providerId });
          const desktop = await harness.addDevice('D');
          const phone = await harness.addDevice('P');
          const run = (device: FuzzDevice, intent: Intent): Promise<unknown> =>
            harness.as(device, () => executeIntent(harness, intent));

          for (const intent of SETUP_INTENTS) await run(desktop, intent);
          await harness.sync(desktop);
          await harness.sync(phone);

          const onPhone = async (): Promise<void> => {
            if (phoneSide === 'track') {
              await run(phone, ['track', TASK_ID, TRACKED_MS]);
              return;
            }
            await harness.as(phone, () =>
              harness.dispatch(
                TaskSharedActions.planTasksForToday({
                  taskIds: [TASK_ID],
                  today: fuzzDay(),
                  startOfNextDayDiffMs: 0,
                }),
              ),
            );
            harness.tick();
            await run(phone, ['renameTask', TASK_ID, RENAMED]);
          };
          const onDesktop = (): Promise<unknown> =>
            run(desktop, ['doneTask', TASK_ID, true]);
          if (doneIsNewer) {
            await onPhone();
            harness.tick();
            await onDesktop();
          } else {
            await onDesktop();
            harness.tick();
            await onPhone();
          }
          const [first, second] = desktopSyncsFirst ? [desktop, phone] : [phone, desktop];
          await harness.sync(first);
          await harness.sync(second);

          for (let round = 0; round < 3; round++) {
            harness.tick();
            await harness.sync(desktop);
            await harness.sync(phone);
          }
          await harness.restart(phone);
          await harness.restart(desktop);
          const reinstalled = await harness.addDevice('N');
          await harness.sync(reinstalled);

          const taskOn = (
            device: FuzzDevice,
          ): Promise<Record<string, unknown> | undefined> =>
            harness.as(device, async () => {
              const t = viewOf(await harness.state()).tasks.find((x) => x.id === TASK_ID);
              return (
                t && {
                  isDone: t.isDone,
                  dueDay: t.dueDay ?? null,
                  title: t.title,
                  timeSpent: t.timeSpent,
                }
              );
            });
          const expected = {
            isDone: true,
            dueDay: fuzzDay(),
            title: phoneSide === 'planThenRename' ? RENAMED : jasmine.any(String),
            timeSpent: phoneSide === 'track' ? TRACKED_MS : 0,
          };
          // Beyond the edits: the whole task and the Today order converge too.
          // `modified` is each device's own arrival time, and a cleared field
          // may be kept as an undefined key, so compare the wire form without it.
          const fullStateOn = (device: FuzzDevice): Promise<unknown> =>
            harness.as(device, async () => {
              const root = await harness.state();
              const tags = root['tag'] as {
                entities: Record<string, { taskIds: string[] } | undefined>;
              };
              const { modified, ...task } = viewOf(root).tasks.find(
                (x) => x.id === TASK_ID,
              )!;
              void modified;
              return JSON.parse(
                JSON.stringify({ task, todayOrder: tags.entities['TODAY']?.taskIds }),
              );
            });
          const desktopFull = await fullStateOn(desktop);
          expect(await fullStateOn(phone)).toEqual(desktopFull);
          expect(await fullStateOn(reinstalled)).toEqual(desktopFull);
          expect(harness.events).toEqual([]);
          expect({
            desktop: await taskOn(desktop),
            phone: await taskOn(phone),
            reinstalled: await taskOn(reinstalled),
          }).toEqual({ desktop: expected, phone: expected, reinstalled: expected });
        });
      }
    }
  }
});
