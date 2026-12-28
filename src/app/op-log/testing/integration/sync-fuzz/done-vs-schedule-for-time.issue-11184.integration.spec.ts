import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const TASK_ID = 't3';
const DUE = 1900000000000;

/**
 * #11184: the desktop marks a task done; the phone, unsynced, plans it for a
 * time. The schedule op carries the whole old task, whose `isDone: false` must
 * not count as an edit. A task without a reminder before: with one, the done
 * also dismisses it, which keeps the whole-entity path (#12050).
 */
describe('#11184 a done crossing "schedule for a time"', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const [providerId, isReschedule] of [
    [undefined, false],
    [SyncProviderId.Dropbox, false],
    [undefined, true],
  ] as const) {
    for (const [doneIsNewer, desktopSyncsFirst] of [
      [true, true],
      [false, true],
      [true, false],
      [false, false],
    ]) {
      const order = `done is ${doneIsNewer ? 'newer' : 'older'}, ${desktopSyncsFirst ? 'desktop' : 'phone'} syncs first`;
      it(`keeps both on every device (${providerId ?? 'SuperSync'}${isReschedule ? ', reschedule' : ''}, ${order})`, async () => {
        const harness = await SyncFuzzHarness.create(providerId && { providerId });
        const desktop = await harness.addDevice('D');
        const phone = await harness.addDevice('P');
        const taskOn = (device: FuzzDevice): Promise<Task | undefined> =>
          harness.as(device, async () =>
            viewOf(await harness.state()).tasks.find((t) => t.id === TASK_ID),
          );
        await harness.as(desktop, async () => {
          for (const intent of SETUP_INTENTS) await executeIntent(harness, intent);
          if (isReschedule) {
            const task = viewOf(await harness.state()).tasks.find(
              (t) => t.id === TASK_ID,
            )!;
            await harness.dispatch(
              TaskSharedActions.scheduleTaskWithTime({
                task,
                dueWithTime: DUE - 1000,
                isMoveToBacklog: false,
              }),
            );
          }
        });
        await harness.sync(desktop);
        await harness.sync(phone);

        const onDesktop = (): Promise<unknown> =>
          harness.as(desktop, () => executeIntent(harness, ['doneTask', TASK_ID, true]));
        const onPhone = async (): Promise<void> => {
          const task = (await taskOn(phone))!;
          const schedule = isReschedule
            ? TaskSharedActions.reScheduleTaskWithTime
            : TaskSharedActions.scheduleTaskWithTime;
          await harness.as(phone, () =>
            harness.dispatch(
              schedule({
                task,
                dueWithTime: DUE,
                remindAt: DUE,
                isMoveToBacklog: false,
              }),
            ),
          );
        };
        const [earlier, later] = doneIsNewer
          ? [onPhone, onDesktop]
          : [onDesktop, onPhone];
        await earlier();
        harness.tick();
        await later();
        const devices = desktopSyncsFirst ? [desktop, phone] : [phone, desktop];
        for (let round = 0; round < 3; round++) {
          harness.tick();
          for (const device of devices) await harness.sync(device);
        }
        await harness.restart(phone);
        await harness.restart(desktop);
        const joined = await harness.addDevice('N');
        await harness.sync(joined);

        expect(harness.events).toEqual([]);
        for (const device of [desktop, phone, joined]) {
          expect(await taskOn(device))
            .withContext(device.name)
            .toEqual(jasmine.objectContaining({ isDone: true, dueWithTime: DUE }));
        }
      });
    }
  }
});
