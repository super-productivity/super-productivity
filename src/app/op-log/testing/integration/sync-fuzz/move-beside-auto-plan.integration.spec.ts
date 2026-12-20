import { DEFAULT_TAG } from '../../../../features/tag/tag.const';
import { addTag } from '../../../../features/tag/store/tag.actions';
import { addSubTask } from '../../../../features/tasks/store/task.actions';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import {
  syncTimeSpent,
  TimeTrackingActions,
} from '../../../../features/time-tracking/store/time-tracking.actions';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import {
  executeIntent,
  fuzzDay,
  FuzzStep,
  Intent,
  SETUP_INTENTS,
  viewOf,
} from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';
import { runFuzz } from './sync-fuzz-runner';

const TASK_ID = 't3';
const SUB_TASK_ID = 's1';
const TARGET_ID = 'PX';

interface Order {
  isMoveNewer: boolean;
  moverSyncsFirst: boolean;
  providerId?: SyncProviderId.Dropbox;
  /** The other device's upload lands between a device's download and upload. */
  isUploadRace?: boolean;
  /** The moved task has a subtask, and the timer runs on this one of the two. */
  trackedOfTwo?: 'parent' | 'subTask';
  /** The tracking device moved the task too, before the mover did. */
  trackerAlsoMoves?: boolean;
}

/**
 * One device moves a task to another project while another starts the timer on
 * it. The task is not planned for today, so the timer also plans it
 * (`planTasksForToday`). The plan could not be read beside a move, so the
 * conflict fell back to whole-entity LWW: a newer move left the due day on the
 * tracking device only, and a newer plan undid the move on every device.
 */
describe('a project move beside time tracked on an unplanned task', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const expectNothingLost = async (order: Order): Promise<void> => {
    const { isMoveNewer, moverSyncsFirst, providerId } = order;
    const trackedId = order.trackedOfTwo === 'subTask' ? SUB_TASK_ID : TASK_ID;
    // Any options object selects the file transport, so SuperSync passes none.
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const tracker = await harness.addDevice('C');
    const mover = await harness.addDevice('B');
    const run = (device: FuzzDevice, intent: Intent): Promise<unknown> => {
      harness.tick();
      return harness.as(device, () => executeIntent(harness, intent));
    };

    for (const intent of SETUP_INTENTS) await run(tracker, intent);
    await run(tracker, ['addProject', TARGET_ID]);
    await run(tracker, ['addProject', 'p1']);
    if (order.trackedOfTwo) {
      harness.tick();
      const task = {
        ...DEFAULT_TASK,
        id: SUB_TASK_ID,
        title: 'sub task',
        created: 1,
        projectId: 'INBOX_PROJECT',
      };
      await harness.as(tracker, () =>
        harness.dispatch(addSubTask({ task, parentId: TASK_ID })),
      );
    }
    await harness.sync(tracker);
    await harness.sync(mover);

    if (!isMoveNewer) await run(mover, ['moveTask', TASK_ID, TARGET_ID]);
    if (order.trackerAlsoMoves) {
      expect(await run(tracker, ['moveTask', TASK_ID, 'p1'])).toBeTruthy();
    }
    await run(tracker, ['track', trackedId, 2000]);
    if (isMoveNewer) await run(mover, ['moveTask', TASK_ID, TARGET_ID]);

    const devices = moverSyncsFirst ? [mover, tracker] : [tracker, mover];
    if (order.isUploadRace) {
      const { client } = devices[1];
      const download = client.downloadOps.bind(client);
      client.downloadOps = async (sinceSeq) => {
        client.downloadOps = download;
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
      const { tasks, listedIn } = await harness.as(device, async () => {
        const state = await harness.state();
        const projects = (
          state['projects'] as {
            entities: Record<string, { id: string; taskIds: string[] }>;
          }
        ).entities;
        return {
          tasks: viewOf(state).tasks,
          listedIn: Object.values(projects)
            .filter((project) => project.taskIds.includes(TASK_ID))
            .map((project) => project.id),
        };
      });
      expect(tasks.find(({ id }) => id === trackedId))
        .withContext(device.name)
        .toEqual(
          jasmine.objectContaining({
            projectId: TARGET_ID,
            dueDay: fuzzDay(),
            timeSpent: 2000,
            timeSpentOnDay: { [fuzzDay()]: 2000 },
          }),
        );
      expect(
        tasks
          .filter(({ id }) => id === TASK_ID || id === SUB_TASK_ID)
          .map(({ projectId }) => projectId),
      )
        .withContext(device.name)
        .toEqual(order.trackedOfTwo ? [TARGET_ID, TARGET_ID] : [TARGET_ID]);
      expect(listedIn).withContext(device.name).toEqual([TARGET_ID]);
    }
    expect(harness.events).toEqual([]);
  };

  for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
    for (const isMoveNewer of [true, false]) {
      for (const moverSyncsFirst of [true, false]) {
        const order = `move ${isMoveNewer ? 'newer' : 'older'}, mover syncs ${moverSyncsFirst ? 'first' : 'last'}`;
        it(`reaches every device (${providerId ?? 'SuperSync'}, ${order})`, () =>
          expectNothingLost({ isMoveNewer, moverSyncsFirst, providerId }));
        if (!providerId) {
          it(`reaches every device when the first upload lands during the sync of the other device (${order})`, () =>
            expectNothingLost({ isMoveNewer, moverSyncsFirst, isUploadRace: true }));
          for (const trackedOfTwo of ['parent', 'subTask'] as const) {
            it(`reaches every device with a subtask, ${trackedOfTwo} tracked (${order})`, () =>
              expectNothingLost({ isMoveNewer, moverSyncsFirst, trackedOfTwo }));
          }
        }
      }
    }
  }

  for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
    for (const moverSyncsFirst of [true, false]) {
      it(`keeps the newer of two moves and the plan (${providerId ?? 'SuperSync'}, its mover syncs ${moverSyncsFirst ? 'first' : 'last'})`, () =>
        expectNothingLost({
          isMoveNewer: true,
          moverSyncsFirst,
          providerId,
          trackerAlsoMoves: true,
        }));
    }
  }

  /** The run ends with a full sync and checks every device and a fresh one. */
  const expectNoFailures = async (steps: FuzzStep[]): Promise<void> => {
    const { failures } = await runFuzz({ steps });
    expect(failures.filter(({ orderOnly }) => !orderOnly)).toEqual([]);
  };

  // B's move cannot be re-sent as it is, so a server rejection would replace the
  // whole task on every device, with B's tracked time only.
  it('keeps the time of both devices when one of them also moves the task', () =>
    expectNoFailures([
      { d: 'A', a: ['renameTask', TASK_ID, 'renamed'], s: 1 },
      { d: 'B', a: ['moveTask', TASK_ID, 'p1'] },
      { d: 'A', a: ['track', TASK_ID, 2000] },
      { d: 'B', a: ['track', TASK_ID, 1000], s: 1 },
    ]));

  // With the auto-plan off, the mover tracks time without planning the task.
  it('keeps the time of a third device when the mover tracks without a plan', async () => {
    const harness = await SyncFuzzHarness.create();
    const tracker = await harness.addDevice('A');
    const mover = await harness.addDevice('B');
    const planner = await harness.addDevice('C');
    const run = (device: FuzzDevice, fn: () => Promise<unknown>): Promise<unknown> => {
      harness.tick();
      return harness.as(device, fn);
    };
    const track = (device: FuzzDevice, duration: number): Promise<unknown> =>
      run(device, async () => {
        const { entities } = (await harness.state())['tasks'] as {
          entities: Record<string, Task>;
        };
        const date = fuzzDay();
        await harness.dispatch(
          TimeTrackingActions.addTimeSpent({
            task: entities[TASK_ID],
            date,
            duration,
            isFromTrackingReminder: false,
          }),
        );
        await harness.dispatch(syncTimeSpent({ taskId: TASK_ID, date, duration }));
      });

    for (const intent of [...SETUP_INTENTS, ['addProject', TARGET_ID] as Intent]) {
      await run(tracker, () => executeIntent(harness, intent));
    }
    for (const device of [tracker, mover, planner]) await harness.sync(device);

    await run(mover, () => executeIntent(harness, ['moveTask', TASK_ID, TARGET_ID]));
    await track(tracker, 4000);
    await track(mover, 1000);
    await run(planner, () =>
      harness.dispatch(
        TaskSharedActions.planTasksForToday({
          taskIds: [TASK_ID],
          today: fuzzDay(),
          startOfNextDayDiffMs: 0,
        }),
      ),
    );
    for (let round = 0; round < 4; round++) {
      harness.tick();
      for (const device of [planner, mover, tracker]) await harness.sync(device);
    }

    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);
    for (const device of [tracker, mover, planner, fresh]) {
      const { tasks } = await harness.as(device, async () =>
        viewOf(await harness.state()),
      );
      expect(tasks.find(({ id }) => id === TASK_ID))
        .withContext(device.name)
        .toEqual(
          jasmine.objectContaining({
            projectId: TARGET_ID,
            dueDay: fuzzDay(),
            timeSpent: 5000,
            timeSpentOnDay: { [fuzzDay()]: 5000 },
          }),
        );
    }
  });

  /** Runs the steps and checks t3 on every device and a fresh one once all have synced. */
  const expectTaskAfter = async (
    steps: { d: string; a?: Intent; tags?: string[]; s?: 1 }[],
    expected: Partial<Task>,
    providerId?: SyncProviderId.Dropbox,
  ): Promise<void> => {
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const devices: Record<string, FuzzDevice> = {};
    for (const name of ['A', 'B', 'C']) devices[name] = await harness.addDevice(name);
    const run = (name: string, fn: () => Promise<unknown>): Promise<unknown> => {
      harness.tick();
      return harness.as(devices[name], fn);
    };
    const syncAll = async (): Promise<void> => {
      for (const device of Object.values(devices)) {
        harness.tick();
        await harness.sync(device);
      }
    };
    const tag = { ...DEFAULT_TAG, id: 'tag-1', title: 'tag-1' };

    for (const intent of [...SETUP_INTENTS, ['addProject', TARGET_ID] as Intent]) {
      await run('A', () => executeIntent(harness, intent));
    }
    await run('A', () => harness.dispatch(addTag({ tag })));
    await syncAll();
    for (const { d, a, tags, s } of steps) {
      if (a) {
        expect(await run(d, () => executeIntent(harness, a))).toBeTruthy();
      }
      if (tags) {
        const task = { id: TASK_ID, changes: { tagIds: tags } };
        await run(d, () => harness.dispatch(TaskSharedActions.updateTask({ task })));
      }
      harness.tick();
      if (s) await harness.sync(devices[d]);
    }
    for (let round = 0; round < 4; round++) await syncAll();
    devices['N'] = await harness.addDevice('N');
    await harness.sync(devices['N']);

    for (const device of Object.values(devices)) {
      const { tasks } = await harness.as(device, async () =>
        viewOf(await harness.state()),
      );
      expect(tasks.find(({ id }) => id === TASK_ID))
        .withContext(device.name)
        .toEqual(jasmine.objectContaining(expected));
    }
    expect(harness.events).toEqual([]);
  };

  // The tag edit cannot be re-sent on its own after a server rejection either.
  for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
    for (const isMoveNewer of [true, false]) {
      it(`keeps the time of both devices when the tracker also edits the tags (${providerId ?? 'SuperSync'}, move ${isMoveNewer ? 'newer' : 'older'})`, () => {
        const move = { d: 'B', a: ['moveTask', TASK_ID, TARGET_ID] as Intent };
        const track = { d: 'A', a: ['track', TASK_ID, 2000] as Intent, tags: ['tag-1'] };
        return expectTaskAfter(
          [
            ...(isMoveNewer ? [track, move] : [move, track]),
            { d: 'B', s: 1 },
            { d: 'B', a: ['track', TASK_ID, 4000] },
            { d: 'A', s: 1 },
          ],
          { projectId: TARGET_ID, dueDay: fuzzDay(), timeSpent: 6000 },
          providerId,
        );
      });
    }
  }

  // Accepted loss: B's newer plan beats A's move, as before. Letting the move
  // apply instead lost 4 s of tracked time.
  it('keeps the time of both devices when the moved task was tracked on both', () =>
    expectTaskAfter(
      [
        { d: 'A', a: ['track', TASK_ID, 2000] },
        { d: 'A', a: ['moveTask', TASK_ID, TARGET_ID], s: 1 },
        { d: 'B', a: ['track', TASK_ID, 4000], s: 1 },
        { d: 'A', a: ['track', TASK_ID, 16000], s: 1 },
      ],
      { projectId: 'INBOX_PROJECT', dueDay: fuzzDay(), timeSpent: 22000 },
    ));

  it('keeps the newer of two moves that a third device plans beside', () =>
    expectTaskAfter(
      [
        { d: 'A', a: ['moveTask', TASK_ID, TARGET_ID], s: 1 },
        { d: 'B', a: ['moveTask', TASK_ID, TARGET_ID] },
        { d: 'B', a: ['moveTask', TASK_ID, 'INBOX_PROJECT'] },
        { d: 'B', a: ['track', TASK_ID, 1000], s: 1 },
        { d: 'C', a: ['track', TASK_ID, 2000], s: 1 },
      ],
      { projectId: 'INBOX_PROJECT', dueDay: fuzzDay(), timeSpent: 3000 },
    ));

  // A's re-sent snapshot is built before C's move of the same download applies.
  it('keeps the move on every device when the third device re-sends the task', () =>
    expectNoFailures([
      { d: 'C', a: ['moveTask', TASK_ID, 'p2'], s: 1 },
      { d: 'B', a: ['track', TASK_ID, 2000] },
      { d: 'B', a: ['moveTask', TASK_ID, 'p2'], s: 1 },
      { d: 'A', a: ['track', TASK_ID, 5000] },
    ]));
});
