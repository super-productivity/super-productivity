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

/**
 * #12280: two 3-device shrunk traces where competing whole-task snapshots used
 * to lose tracked time or revert a newer note edit.
 *
 * 1. Time loss: A edits notes, B tracks 4000ms, C edits notes and syncs, A
 *    tracks 1000ms and syncs. A's kept delta was rejected against C's rejected
 *    loser after A's own timeless snapshot had been accepted, turning into a
 *    replace snapshot that dropped B's 4000ms.
 * 2. Note edit lost: C tracks 4000ms and renames the task while A and B edit
 *    notes concurrently (producing B's patch row). C waived A's plain edit but
 *    rejected B's patch row as a conflict, converging every device to A's older
 *    note instead of B's newer note.
 */
describe('#12280 competing whole-task snapshots preserve time and note edits', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const createCluster = async (
    providerId: SyncProviderId | undefined,
  ): Promise<{
    harness: SyncFuzzHarness;
    a: FuzzDevice;
    b: FuzzDevice;
    c: FuzzDevice;
    run: (device: FuzzDevice, intent: Intent) => Promise<unknown>;
    settleAndAssertConverged: () => Promise<Record<string, unknown>>;
  }> => {
    const harness = await SyncFuzzHarness.create({ providerId });
    const a = await harness.addDevice('A');
    const b = await harness.addDevice('B');
    const c = await harness.addDevice('C');
    const run = (device: FuzzDevice, intent: Intent): Promise<unknown> =>
      harness.as(device, () => executeIntent(harness, intent));

    for (const intent of SETUP_INTENTS) await run(a, intent);
    await harness.sync(a);
    await harness.sync(b);
    await harness.sync(c);

    const taskOn = (device: FuzzDevice): Promise<Record<string, unknown>> =>
      harness.as(device, async () => {
        const { modified, ...task } = viewOf(await harness.state()).tasks.find(
          (t) => t.id === TASK_ID,
        )!;
        void modified;
        return JSON.parse(JSON.stringify(task));
      });

    const settleAndAssertConverged = async (): Promise<Record<string, unknown>> => {
      for (let round = 0; round < 4; round++) {
        harness.tick();
        await harness.sync(a);
        await harness.sync(b);
        await harness.sync(c);
      }
      await harness.restart(a);
      await harness.restart(b);
      await harness.restart(c);
      const fresh = await harness.addDevice('N');
      await harness.sync(fresh);

      const taskA = await taskOn(a);
      expect(await taskOn(b)).toEqual(taskA);
      expect(await taskOn(c)).toEqual(taskA);
      expect(await taskOn(fresh)).toEqual(taskA);
      expect(harness.events).toEqual([]);
      return taskA;
    };

    return { harness, a, b, c, run, settleAndAssertConverged };
  };

  for (const providerId of [undefined, SyncProviderId.Dropbox]) {
    const provider = providerId ?? 'SuperSync';

    it(`preserves both devices' tracked time across a local-win timeless snapshot (${provider})`, async () => {
      const { harness, a, b, c, run, settleAndAssertConverged } =
        await createCluster(providerId);

      await run(a, ['editTaskNotes', TASK_ID, 'A9']);
      harness.tick();
      await run(b, ['track', TASK_ID, 4000]);
      harness.tick();
      await run(c, ['editTaskNotes', TASK_ID, 'C12']);
      await harness.sync(c);
      harness.tick();
      await run(a, ['track', TASK_ID, 1000]);
      await harness.sync(a);

      const task = await settleAndAssertConverged();
      expect(task['timeSpent']).toBe(5000);
      expect(task['timeSpentOnDay']).toEqual({ [fuzzDay()]: 5000 });
      expect(task['dueDay']).toBe(fuzzDay());
    });

    it(`preserves the latest note edit from a patch row beside a tracked rename (${provider})`, async () => {
      const { harness, a, b, c, run, settleAndAssertConverged } =
        await createCluster(providerId);

      await run(c, ['track', TASK_ID, 4000]);
      harness.tick();
      await run(a, ['editTaskNotes', TASK_ID, 'A11']);
      harness.tick();
      await run(b, ['editTaskNotes', TASK_ID, 'B15']);
      harness.tick();
      await run(c, ['renameTask', TASK_ID, 'C17']);

      const task = await settleAndAssertConverged();
      expect(task['notes']).toBe('B15');
      expect(task['title']).toBe('C17');
      expect(task['timeSpent']).toBe(4000);
      expect(task['dueDay']).toBe(fuzzDay());
    });
  }
});
