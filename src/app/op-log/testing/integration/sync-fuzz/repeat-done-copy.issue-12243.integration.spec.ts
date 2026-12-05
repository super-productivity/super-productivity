import { getRepeatableTaskId } from '../../../../features/task-repeat-cfg/get-repeatable-task-id.util';
import { addTaskRepeatCfgToTask } from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { DEFAULT_TASK_REPEAT_CFG } from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const CFG_ID = 'cfg1';
const PAST_DAY = '2020-01-01';
const TASK_ID = getRepeatableTaskId(CFG_ID, PAST_DAY);
const INBOX = 'INBOX_PROJECT';

/** The copy TaskRepeatCfgService adds for that day (series or #12243 Done). */
const addCopy = (): ReturnType<typeof TaskSharedActions.addTask> =>
  TaskSharedActions.addTask({
    task: {
      ...DEFAULT_TASK,
      id: TASK_ID,
      title: 'Daily',
      projectId: INBOX,
      repeatCfgId: CFG_ID,
      dueDay: PAST_DAY,
      // Noon of the repeat day, as TaskRepeatCfgService sets it.
      created: new Date(2020, 0, 1, 12).getTime(),
    } as Task,
    workContextId: INBOX,
    workContextType: WorkContextType.PROJECT,
    isAddToBacklog: false,
    isAddToBottom: false,
  });

const addSeries = addTaskRepeatCfgToTask({
  taskId: 't3',
  taskRepeatCfg: {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: CFG_ID,
    title: 'Daily',
    projectId: INBOX,
    startDate: '2019-12-01',
  },
});

const createSyncedPair = async (
  provider: 'SuperSync' | 'Dropbox',
): Promise<{ harness: SyncFuzzHarness; desktop: FuzzDevice; phone: FuzzDevice }> => {
  const harness = await SyncFuzzHarness.create(
    provider === 'Dropbox' ? { providerId: SyncProviderId.Dropbox } : undefined,
  );
  const desktop = await harness.addDevice('D');
  const phone = await harness.addDevice('P');
  for (const intent of SETUP_INTENTS) {
    await harness.as(desktop, () => executeIntent(harness, intent));
  }
  await harness.as(desktop, () => harness.dispatch(addSeries));
  await harness.sync(desktop);
  await harness.sync(phone);
  return { harness, desktop, phone };
};

/** ReminderModule: addCopyOfPastOccurrence, then TaskService.setDone. */
const addAndCompleteCopy = (harness: SyncFuzzHarness, phone: FuzzDevice): Promise<void> =>
  harness.as(phone, async () => {
    await harness.dispatch(addCopy());
    await harness.dispatch(
      TaskSharedActions.updateTask({ task: { id: TASK_ID, changes: { isDone: true } } }),
    );
  });

const syncRounds = async (
  harness: SyncFuzzHarness,
  devices: FuzzDevice[],
): Promise<void> => {
  for (let round = 0; round < 3; round++) {
    harness.tick();
    for (const device of devices) await harness.sync(device);
  }
};

/** `isDone` of each copy of PAST_DAY on desktop, phone and a fresh install. */
const copiesEverywhere = async (
  harness: SyncFuzzHarness,
  desktop: FuzzDevice,
  phone: FuzzDevice,
): Promise<Record<string, boolean[]>> => {
  const reinstalled = await harness.addDevice('N');
  await harness.sync(reinstalled);
  const copiesOn = (device: FuzzDevice): Promise<boolean[]> =>
    harness.as(device, async () =>
      viewOf(await harness.state())
        .tasks.filter((t) => t.id === TASK_ID)
        .map((t) => t.isDone),
    );
  return {
    desktop: await copiesOn(desktop),
    phone: await copiesOn(phone),
    reinstalled: await copiesOn(reinstalled),
  };
};

/**
 * #12243: a notification Done for a past repeat day whose copy was never
 * created adds that copy, under the series' deterministic id, and completes it.
 * Another device may create the same day's copy before they sync. Every device
 * must end with one copy, and the user's Done must not be lost. (Adding the
 * copy already done in one op failed this: it lost the Done to the other
 * device's create, or left the devices disagreeing.)
 */
describe('#12243 a done copy and an open copy of the same repeat day', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const provider of ['SuperSync', 'Dropbox'] as const) {
    for (const order of ['open copy first', 'done copy first'] as const) {
      it(`converge on one done copy (${provider}, ${order})`, async () => {
        const { harness, desktop, phone } = await createSyncedPair(provider);
        const addOpen = (): Promise<void> =>
          harness.as(desktop, () => harness.dispatch(addCopy()));
        const addDone = (): Promise<void> => addAndCompleteCopy(harness, phone);
        const [first, second] =
          order === 'open copy first' ? [addOpen, addDone] : [addDone, addOpen];
        await first();
        harness.tick();
        await second();

        await syncRounds(harness, [phone, desktop]);

        expect(harness.events).toEqual([]);
        expect(await copiesEverywhere(harness, desktop, phone)).toEqual({
          desktop: [true],
          phone: [true],
          reinstalled: [true],
        });
      });
    }
  }

  // A plain task delete records no skip, so a later Done re-adds the copy
  // (accepted, #12243). It must still be one copy that every device agrees on.
  for (const provider of ['SuperSync', 'Dropbox'] as const) {
    it(`re-adds a copy deleted on another device, consistently (${provider})`, async () => {
      const { harness, desktop, phone } = await createSyncedPair(provider);
      await harness.as(desktop, () => harness.dispatch(addCopy()));
      await syncRounds(harness, [desktop, phone]);
      await harness.as(desktop, () =>
        harness.dispatch(
          TaskSharedActions.deleteTask({
            task: { ...(addCopy().task as Task), subTasks: [] },
          }),
        ),
      );
      await syncRounds(harness, [desktop, phone]);

      // The phone has synced the delete; the copy is missing when Done runs.
      await addAndCompleteCopy(harness, phone);
      await syncRounds(harness, [phone, desktop]);

      expect(harness.events).toEqual([]);
      expect(await copiesEverywhere(harness, desktop, phone)).toEqual({
        desktop: [true],
        phone: [true],
        reinstalled: [true],
      });
    });
  }
});
