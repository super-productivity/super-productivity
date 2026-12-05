import {
  addSection,
  addTaskToSection,
} from '../../../../features/section/store/section.actions';
import { SECTION_FEATURE_NAME } from '../../../../features/section/store/section.reducer';
import { SectionState } from '../../../../features/section/section.model';
import {
  getRepeatableSubTaskId,
  getRepeatableTaskId,
} from '../../../../features/task-repeat-cfg/get-repeatable-task-id.util';
import {
  addTaskRepeatCfgToTask,
  updateTaskRepeatCfg,
} from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { DEFAULT_TASK_REPEAT_CFG } from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { addSubTask } from '../../../../features/tasks/store/task.actions';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const CFG_ID = 'cfg1';
const PAST_DAY = '2020-01-01';
const TASK_ID = getRepeatableTaskId(CFG_ID, PAST_DAY);
const SUB_TASK_ID = getRepeatableSubTaskId(TASK_ID, 0);
const INBOX = 'INBOX_PROJECT';
const SECTION_ID = 'sec1';

/** Both devices put the copy in the section of the previous copy (#10812). */
const addCopyToSection = (): ReturnType<typeof addTaskToSection> =>
  addTaskToSection({
    sectionId: SECTION_ID,
    taskId: TASK_ID,
    afterTaskId: null,
    sourceSectionId: null,
  });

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
  await harness.as(desktop, async () => {
    await harness.dispatch(addSeries);
    await harness.dispatch(
      addSection({
        section: {
          id: SECTION_ID,
          contextId: INBOX,
          contextType: WorkContextType.PROJECT,
          title: 'Routine',
          taskIds: [],
        },
      }),
    );
  });
  await harness.sync(desktop);
  await harness.sync(phone);
  return { harness, desktop, phone };
};

/**
 * The ops TaskRepeatCfgService makes for that copy, whether the series creates
 * it or a #12243 Done adds it: the task, its section, its reminder and its
 * subtask. Each device stamps the subtask's `created` itself. The series also
 * moves its creation cursor and, on the copy's own day, keeps it in Today.
 */
const createCopyAsSeries = (
  harness: SyncFuzzHarness,
  device: FuzzDevice,
  isSeriesOnItsDay: boolean,
): Promise<void> =>
  harness.as(device, async () => {
    const add = addCopy();
    await harness.dispatch(add);
    await harness.dispatch(addCopyToSection());
    if (isSeriesOnItsDay) {
      await harness.dispatch(
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: CFG_ID,
            changes: {
              lastTaskCreation: add.task.created,
              lastTaskCreationDay: PAST_DAY,
            },
          },
        }),
      );
    }
    const dueWithTime = new Date(2020, 0, 1, 9).getTime();
    await harness.dispatch(
      TaskSharedActions.scheduleTaskWithTime({
        task: add.task,
        dueWithTime,
        remindAt: dueWithTime,
        isMoveToBacklog: false,
        isSkipAutoRemoveFromToday: isSeriesOnItsDay,
      }),
    );
    await harness.dispatch(
      addSubTask({
        task: {
          ...DEFAULT_TASK,
          id: SUB_TASK_ID,
          title: 'Step',
          parentId: TASK_ID,
          projectId: INBOX,
          created: Date.now(),
        } as Task,
        parentId: TASK_ID,
      }),
    );
  });

/** ReminderModule: addCopyOfPastOccurrence, then TaskService.setDone. */
const addAndCompleteCopy = async (
  harness: SyncFuzzHarness,
  phone: FuzzDevice,
): Promise<void> => {
  await createCopyAsSeries(harness, phone, false);
  await harness.as(phone, () =>
    harness.dispatch(
      TaskSharedActions.updateTask({ task: { id: TASK_ID, changes: { isDone: true } } }),
    ),
  );
};

const syncRounds = async (
  harness: SyncFuzzHarness,
  devices: FuzzDevice[],
): Promise<void> => {
  for (let round = 0; round < 3; round++) {
    harness.tick();
    for (const device of devices) await harness.sync(device);
  }
};

interface Copies {
  done: boolean[];
  inSection: number;
  subTasks: number;
}

/**
 * `isDone` of each copy of PAST_DAY, how often the section lists it, and its
 * subtask count, on desktop, phone and a fresh install.
 */
const copiesEverywhere = async (
  harness: SyncFuzzHarness,
  desktop: FuzzDevice,
  phone: FuzzDevice,
): Promise<Record<string, Copies>> => {
  const reinstalled = await harness.addDevice('N');
  await harness.sync(reinstalled);
  const copiesOn = (device: FuzzDevice): Promise<Copies> =>
    harness.as(device, async () => {
      const state = await harness.state();
      const sections = state[SECTION_FEATURE_NAME] as SectionState;
      return {
        done: viewOf(state)
          .tasks.filter((t) => t.id === TASK_ID)
          .map((t) => t.isDone),
        inSection: (sections.entities[SECTION_ID]?.taskIds ?? []).filter(
          (id) => id === TASK_ID,
        ).length,
        subTasks: viewOf(state).tasks.filter((t) => t.id === SUB_TASK_ID).length,
      };
    });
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
const ONE_DONE_COPY: Copies = { done: [true], inSection: 1, subTasks: 1 };

describe('#12243 a done copy and an open copy of the same repeat day', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const provider of ['SuperSync', 'Dropbox'] as const) {
    for (const order of ['open copy first', 'done copy first'] as const) {
      it(`converge on one done copy (${provider}, ${order})`, async () => {
        const { harness, desktop, phone } = await createSyncedPair(provider);
        // The series creates the copy before the Done on its own day, or
        // after it on a later day. A device still on that day after the Done
        // (another time zone) sends a different Today flag in its schedule op;
        // that conflict keeps its open copy and loses the Done (accepted, #12243).
        const addOpen = (): Promise<void> =>
          createCopyAsSeries(harness, desktop, order === 'open copy first');
        const addDone = (): Promise<void> => addAndCompleteCopy(harness, phone);
        const [first, second] =
          order === 'open copy first' ? [addOpen, addDone] : [addDone, addOpen];
        await first();
        harness.tick();
        await second();

        await syncRounds(harness, [phone, desktop]);

        expect(harness.events).toEqual([]);
        expect(await copiesEverywhere(harness, desktop, phone)).toEqual({
          desktop: ONE_DONE_COPY,
          phone: ONE_DONE_COPY,
          reinstalled: ONE_DONE_COPY,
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
        desktop: ONE_DONE_COPY,
        phone: ONE_DONE_COPY,
        reinstalled: ONE_DONE_COPY,
      });
    });
  }
});
