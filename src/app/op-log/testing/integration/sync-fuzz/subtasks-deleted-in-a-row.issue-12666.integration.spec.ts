import { Task } from '../../../../features/tasks/task.model';
import { moveSubTask } from '../../../../features/tasks/store/task.actions';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const PARENT = 't3';
const LAST = 's1';
const OTHER = 's2';

/**
 * One device empties a parent step by step while another edits the subtask that
 * is deleted last. On the editing device that delete wins a conflict and the
 * earlier step has none, but both write the parent, so their order counts.
 */
describe('subtasks removed one by one beside an edit of the last one (#12666)', () => {
  let harness: SyncFuzzHarness;
  let remover: FuzzDevice;
  let editor: FuzzDevice;

  const act = (intent: Intent): Promise<unknown> => executeIntent(harness, intent);
  const taskOf = async (id: string): Promise<Task> =>
    viewOf(await harness.state()).tasks.find((t) => t.id === id) as Task;

  /** Like TaskService.remove. */
  const remove = async (id: string): Promise<void> => {
    const task = await taskOf(id);
    const parent = await taskOf(task.parentId as string);
    await harness.dispatch(
      TaskSharedActions.deleteTask({
        task: { ...task, subTasks: [] },
        hadSiblings: parent.subTaskIds.length > 1,
      }),
    );
  };

  const FIRST_STEPS: Record<string, () => Promise<void>> = {
    ['deletes the other one']: () => remove(OTHER),
    ['moves the other one to another task']: () =>
      harness.dispatch(
        moveSubTask({
          taskId: OTHER,
          srcTaskId: PARENT,
          targetTaskId: 't2',
          afterTaskId: null,
        }),
      ),
    ['converts the other one to a main task']: async () =>
      harness.dispatch(
        TaskSharedActions.convertToMainTask({
          task: await taskOf(OTHER),
          isPlanForToday: false,
        }),
      ),
  };

  afterEach(() => SyncFuzzHarness.dispose());

  for (const [name, firstStep] of Object.entries(FIRST_STEPS)) {
    for (const first of ['remover', 'editor'] as const) {
      it(`${name}, then deletes the last one (${first} uploads first)`, async () => {
        harness = await SyncFuzzHarness.create();
        remover = await harness.addDevice('A');
        editor = await harness.addDevice('B');
        await harness.as(remover, async () => {
          for (const step of SETUP_INTENTS) await act(step);
          await act(['addSubTask', LAST, PARENT, null]);
          await act(['addSubTask', OTHER, PARENT, null]);
          await act(['track', LAST, 60_000]);
          await act(['track', OTHER, 30_000]);
        });
        await harness.sync(remover);
        await harness.sync(editor);

        harness.tick();
        await harness.as(editor, () => act(['renameTask', LAST, 'renamed']));
        harness.tick();
        await harness.as(remover, firstStep);
        harness.tick();
        await harness.as(remover, () => remove(LAST));

        const devices = first === 'remover' ? [remover, editor] : [editor, remover];
        for (let round = 0; round < 3; round++) {
          for (const device of devices) await harness.sync(device);
        }
        const timeOn = (device: FuzzDevice): Promise<unknown> =>
          harness.as(device, async () => {
            const { subTaskIds, timeSpent } = await taskOf(PARENT);
            return { subTaskIds, timeSpent };
          });
        // The time of the subtask that was the last one when it was deleted.
        const expected = { subTaskIds: [], timeSpent: 60_000 };
        for (const device of devices) {
          expect(await timeOn(device))
            .withContext(`${device.name} live`)
            .toEqual(expected);
          await harness.restart(device);
          expect(await timeOn(device))
            .withContext(`${device.name} restarted`)
            .toEqual(expected);
        }
        const fresh = await harness.addDevice('N');
        await harness.sync(fresh);
        expect(await timeOn(fresh))
          .withContext('fresh')
          .toEqual(expected);
        expect(harness.events).toEqual([]);
      }, 60_000);
    }
  }
});
