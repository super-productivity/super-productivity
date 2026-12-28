import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { Task } from '../../../../features/tasks/task.model';
import { getParentIdsKeepingSubTasks } from '../../../../features/tasks/util/get-parent-ids-keeping-sub-tasks';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

// A bulk delete (TaskService.removeMultipleTasks, e.g. a subtask whose linked
// issue was deleted remotely) crossing a delete of the parent's other subtask.
// Neither delete empties t3 where it was made, so no device may copy a deleted
// subtask's time onto t3, though each receiver sees its subtask as the last.
// Only a plugin issue provider reaches this delete, so no E2E can drive it.
describe('bulk subtask delete crossing a sibling delete (real sync path)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const first of ['A', 'B'] as const) {
    it(`leaves the emptied parent without inherited time on every device (${first} uploads first)`, async () => {
      const harness = await SyncFuzzHarness.create();
      const [a, b] = await Promise.all(['A', 'B'].map((id) => harness.addDevice(id)));
      const act = (device: FuzzDevice, intent: Intent): Promise<unknown> =>
        harness.as(device, () => executeIntent(harness, intent));
      for (const intent of SETUP_INTENTS) await act(a, intent);
      await act(a, ['addSubTask', 's4', 't3', null]);
      await act(a, ['addSubTask', 's5', 't3', null]);
      await act(a, ['track', 's4', 60_000]);
      await act(a, ['track', 's5', 30_000]);
      await harness.sync(a);
      await harness.sync(b);

      const entities = Object.fromEntries(
        viewOf(await harness.as(a, () => harness.state())).tasks.map((t) => [t.id, t]),
      );
      await harness.as(a, () =>
        harness.dispatch(
          TaskSharedActions.deleteTasks({
            taskIds: ['s4'],
            tasks: [entities['s4'] as Task],
            parentIdsKeepingSubTasks: getParentIdsKeepingSubTasks(['s4'], entities),
          }),
        ),
      );
      await act(b, ['deleteTask', 's5']);
      const order = first === 'A' ? [a, b] : [b, a];
      for (let round = 0; round < 2; round++) {
        for (const device of order) await harness.sync(device);
      }

      for (const device of [a, b]) {
        const tasks = viewOf(await harness.as(device, () => harness.state())).tasks;
        const parent = tasks.find(({ id }) => id === 't3');
        expect(parent)
          .withContext(device.name)
          .toEqual(
            jasmine.objectContaining({
              subTaskIds: [],
              timeSpentOnDay: {},
              timeSpent: 0,
              timeEstimate: 0,
            }),
          );
      }
      expect(harness.events).toEqual([]);
    }, 60_000);
  }
});
