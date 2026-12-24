import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const PARENT = 't3';
const LAST = 's1';
const MIDDLE = 's2';
const FIRST = 's3';

/**
 * One device deletes all subtasks of a parent while another edits two of them.
 * Both deletes win a conflict and are sent again. The parent keeps the time of
 * the subtask deleted last, so they must go in the order of the deletes, not in
 * the order of the other device's edits.
 */
describe('subtasks deleted in a row beside edits of two of them (#12668)', () => {
  let harness: SyncFuzzHarness;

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

  afterEach(() => SyncFuzzHarness.dispose());

  for (const edited of [
    [LAST, MIDDLE],
    [MIDDLE, LAST],
  ]) {
    for (const first of ['remover', 'editor'] as const) {
      it(`keeps the last one's time (edits ${edited.join(', ')}; ${first} uploads first)`, async () => {
        harness = await SyncFuzzHarness.create();
        const remover = await harness.addDevice('A');
        const editor = await harness.addDevice('B');
        await harness.as(remover, async () => {
          for (const step of SETUP_INTENTS) await act(step);
          for (const id of [LAST, MIDDLE, FIRST]) {
            await act(['addSubTask', id, PARENT, null]);
          }
          await act(['track', LAST, 60_000]);
          await act(['track', MIDDLE, 30_000]);
          await act(['track', FIRST, 7_000]);
        });
        await harness.sync(remover);
        await harness.sync(editor);

        for (const id of edited) {
          harness.tick();
          await harness.as(editor, () => act(['renameTask', id, `renamed ${id}`]));
        }
        for (const id of [FIRST, MIDDLE, LAST]) {
          harness.tick();
          await harness.as(remover, () => remove(id));
        }

        const devices = first === 'remover' ? [remover, editor] : [editor, remover];
        for (let round = 0; round < 3; round++) {
          for (const device of devices) await harness.sync(device);
        }
        const timeOn = (device: FuzzDevice): Promise<unknown> =>
          harness.as(device, async () => {
            const { subTaskIds, timeSpent } = await taskOf(PARENT);
            return { subTaskIds, timeSpent };
          });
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
