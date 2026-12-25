import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { createAddSubTaskAction } from '../../../../features/tasks/util/create-add-sub-task-action';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { executeIntent, fuzzDay, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const PARENT = 't3';
const OLD = 's4';
const ADDED = 's5';

const subTask = (id: string, timeSpent: number, timeEstimate: number): Task =>
  ({
    ...DEFAULT_TASK,
    id,
    title: id,
    projectId: 'INBOX_PROJECT',
    timeEstimate,
    timeSpent,
    timeSpentOnDay: timeSpent ? { [fuzzDay()]: timeSpent } : {},
  }) as Task;

describe('last subtask deleted while another device adds one (#12604)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const addSubTaskLikeTheApp = async (
    harness: SyncFuzzHarness,
    task: Task,
  ): Promise<void> => {
    await harness.dispatch(
      createAddSubTaskAction(TestBed.inject(Store), { task, parentId: PARENT }),
    );
  };

  for (const first of ['deleter', 'adder'] as const) {
    it(`agrees on time and estimate (${first} uploads first)`, async () => {
      const harness = await SyncFuzzHarness.create();
      const deleter = await harness.addDevice('C');
      const adder = await harness.addDevice('B');
      await harness.as(deleter, async () => {
        for (const step of SETUP_INTENTS) await executeIntent(harness, step);
        await addSubTaskLikeTheApp(harness, subTask(OLD, 60000, 600000));
      });
      await harness.sync(deleter);
      await harness.sync(adder);

      harness.tick();
      await harness.as(deleter, async () => {
        const { tasks } = viewOf(await harness.state());
        const task = tasks.find(({ id }) => id === OLD) as Task;
        await harness.dispatch(
          TaskSharedActions.deleteTask({ task: { ...task, subTasks: [] } }),
        );
      });
      harness.tick();
      await harness.as(adder, () => addSubTaskLikeTheApp(harness, subTask(ADDED, 0, 0)));

      const devices = first === 'deleter' ? [deleter, adder] : [adder, deleter];
      for (let i = 0; i < 3; i++) {
        harness.tick();
        for (const device of devices) await harness.sync(device);
      }
      const expectTotals = async (device: FuzzDevice, when: string): Promise<void> => {
        const { tasks } = viewOf(await harness.as(device, () => harness.state()));
        for (const id of [PARENT, ADDED]) {
          const task = tasks.find((t) => t.id === id) as Task;
          expect([task.timeSpent, task.timeEstimate])
            .withContext(`${device.name} ${when} ${id}`)
            .toEqual([0, 0]);
        }
      };
      for (const device of devices) {
        await expectTotals(device, 'live');
        await harness.restart(device);
        await expectTotals(device, 'restarted');
      }
      const fresh = await harness.addDevice('N');
      await harness.sync(fresh);
      await expectTotals(fresh, 'fresh');
      expect(harness.events).toEqual([]);
    });
  }
});
