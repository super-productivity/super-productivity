import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import {
  addTaskAttachment,
  deleteTaskAttachment,
  updateTaskAttachment,
} from '../../../../features/tasks/task-attachment/task-attachment.actions';
import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { ActionType } from '../../../core/action-types.enum';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import {
  isTimelessPlanOp,
  TIMELESS_OPAQUE_TASK_ACTIONS,
} from '../../../sync/conflict-disjoint-merge.util';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, fuzzDay, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const APPOINTMENT = new Date(2099, 2, 7, 15).getTime();
const DEADLINE = new Date(2099, 2, 9, 15).getTime();
const LINK = { id: 'link', type: 'LINK' as const, title: 'Old', path: 'https://a.test' };

/** One task is edited before the other device tracks it, one after. */
const EDITED_FIRST = 't1';
const TRACKED_FIRST = 't2';
const TASK_IDS = [EDITED_FIRST, TRACKED_FIRST];

interface Case {
  /** What the task has before the devices part. */
  before?: (task: Task) => Action[];
  edit: (task: Task) => Action;
}

const addDetails = (task: Task): Action[] => [
  TaskSharedActions.scheduleTaskWithTime({
    task,
    dueWithTime: APPOINTMENT,
    remindAt: APPOINTMENT,
    isMoveToBacklog: false,
  }),
  TaskSharedActions.setDeadline({
    taskId: task.id,
    deadlineWithTime: DEADLINE,
    deadlineRemindAt: DEADLINE,
  }),
  addTaskAttachment({ taskId: task.id, taskAttachment: LINK }),
];

/** A deadline today plans an overdue task for today, tracking it does not. */
const makeOverdue = (id: string): Action =>
  TaskSharedActions.updateTask({ task: { id, changes: { dueDay: '2020-01-01' } } });

const CASES: Record<string, Case> = {
  [ActionType.TASK_SHARED_PLAN_FOR_TODAY]: {
    edit: ({ id }) =>
      TaskSharedActions.planTasksForToday({
        taskIds: [id],
        today: fuzzDay(),
        startOfNextDayDiffMs: 0,
        isClearScheduledTime: true,
      }),
  },
  [ActionType.TASK_SHARED_PLAN_DEADLINE_FOR_TODAY]: {
    before: ({ id }) => [
      makeOverdue(id),
      TaskSharedActions.setDeadline({ taskId: id, deadlineDay: fuzzDay() }),
    ],
    edit: ({ id }) =>
      TaskSharedActions.planDeadlineTasksForToday({
        taskIds: [id],
        today: fuzzDay(),
        startOfNextDayDiffMs: 0,
      }),
  },
  [ActionType.TASK_SHARED_SCHEDULE_WITH_TIME]: {
    before: () => [],
    edit: (task) =>
      TaskSharedActions.scheduleTaskWithTime({
        task,
        dueWithTime: APPOINTMENT,
        remindAt: APPOINTMENT,
        isMoveToBacklog: false,
      }),
  },
  [ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME]: {
    edit: (task) =>
      TaskSharedActions.reScheduleTaskWithTime({
        task,
        dueWithTime: DEADLINE,
        isMoveToBacklog: false,
      }),
  },
  [ActionType.TASK_SHARED_UNSCHEDULE]: {
    edit: ({ id }) => TaskSharedActions.unscheduleTask({ id, today: fuzzDay() }),
  },
  [ActionType.TASK_SHARED_DISMISS_REMINDER]: {
    edit: ({ id }) => TaskSharedActions.dismissReminderOnly({ id }),
  },
  [ActionType.TASK_SHARED_SET_DEADLINE]: {
    // Also plans the task, as the dialog does for a deadline today.
    before: ({ id }) => [makeOverdue(id)],
    edit: ({ id }) =>
      TaskSharedActions.setDeadline({
        taskId: id,
        deadlineDay: fuzzDay(),
        autoPlanToday: fuzzDay(),
        autoPlanStartOfNextDayDiffMs: 0,
      }),
  },
  [ActionType.TASK_SHARED_REMOVE_DEADLINE]: {
    edit: ({ id }) => TaskSharedActions.removeDeadline({ taskId: id }),
  },
  [ActionType.TASK_SHARED_CLEAR_DEADLINE_REMINDER]: {
    edit: ({ id }) => TaskSharedActions.clearDeadlineReminder({ taskId: id }),
  },
  [ActionType.ATTACHMENT_ADD]: {
    edit: ({ id }) =>
      addTaskAttachment({ taskId: id, taskAttachment: { ...LINK, id: 'second' } }),
  },
  [ActionType.ATTACHMENT_UPDATE]: {
    edit: ({ id }) =>
      updateTaskAttachment({
        taskId: id,
        taskAttachment: { id: LINK.id, changes: { title: 'New' } },
      }),
  },
  [ActionType.ATTACHMENT_DELETE]: {
    edit: ({ id }) => deleteTaskAttachment({ taskId: id, id: LINK.id }),
  },
};

/**
 * The log does not say which fields these actions change, so the whole task of
 * one device used to replace that of the other: the tracked time was lost on
 * every device, or the edit was undone. Completing a task with a reminder sends
 * one of them.
 */
describe('time tracked beside an action that writes no time', () => {
  let harness: SyncFuzzHarness;
  afterEach(() => SyncFuzzHarness.dispose());

  const tasksOf = async (device: FuzzDevice): Promise<Task[]> => {
    const { tasks } = viewOf(await harness.as(device, () => harness.state()));
    return TASK_IDS.map((id) => tasks.find((task) => task.id === id) as Task);
  };
  /** All but the time and the automatic `modified`; a cleared field reads as absent. */
  const contentOf = (task: Task): Record<string, unknown> => {
    const entries = Object.entries(JSON.parse(JSON.stringify(task)));
    return Object.fromEntries(
      entries.filter(
        ([key]) => !['timeSpent', 'timeSpentOnDay', 'modified'].includes(key),
      ),
    );
  };
  const dispatchOn = async (device: FuzzDevice, action: Action): Promise<void> => {
    harness.tick();
    await harness.as(device, () => harness.dispatch(action));
  };
  const trackOn = async (device: FuzzDevice, id: string, ms: number): Promise<void> => {
    harness.tick();
    await harness.as(device, () => executeIntent(harness, ['track', id, ms]));
  };

  /** The devices in sync, with both tasks and a second tracked on each. */
  const setUp = async (
    names: string[],
    before: (task: Task) => Action[],
    providerId?: SyncProviderId.Dropbox,
  ): Promise<FuzzDevice[]> => {
    // Any options object selects the file transport, so SuperSync passes none.
    harness = await SyncFuzzHarness.create(providerId && { providerId });
    const devices: FuzzDevice[] = [];
    for (const name of names) devices.push(await harness.addDevice(name));
    const [first] = devices;
    for (const id of TASK_IDS) {
      await harness.as(first, () => executeIntent(harness, ['addTask', id, 'P']));
      await trackOn(first, id, 1000);
    }
    for (const task of await tasksOf(first)) {
      for (const action of before(task)) await dispatchOn(first, action);
    }
    for (const device of devices) await harness.sync(device);
    return devices;
  };

  /** Syncs in this order until settled; all restarted, and a new device. */
  const settle = async (order: FuzzDevice[]): Promise<FuzzDevice[]> => {
    for (let round = 0; round < 3; round++) {
      harness.tick();
      for (const device of order) await harness.sync(device);
    }
    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);
    for (const device of order) await harness.restart(device);
    expect(harness.events).toEqual([]);
    return [...order, fresh];
  };

  const expectTimeOnAll = async (devices: FuzzDevice[], ms = 3000): Promise<void> => {
    for (const device of devices) {
      for (const { timeSpent, timeSpentOnDay } of await tasksOf(device)) {
        expect(timeSpent).withContext(device.name).toBe(ms);
        expect(timeSpentOnDay)
          .withContext(device.name)
          .toEqual({ [fuzzDay()]: ms });
      }
    }
  };

  const expectContentOnAll = async (
    devices: FuzzDevice[],
    tasks: Task[],
  ): Promise<void> => {
    for (const device of devices) {
      expect((await tasksOf(device)).map(contentOf))
        .withContext(device.name)
        .toEqual(tasks.map(contentOf));
    }
  };

  const expectBothKept = async (
    { before = addDetails, edit }: Case,
    isEditSyncedFirst: boolean,
    providerId?: SyncProviderId.Dropbox,
  ): Promise<void> => {
    const [editor, tracker] = await setUp(['A', 'B'], before, providerId);
    const original = await tasksOf(editor);
    await trackOn(tracker, TRACKED_FIRST, 2000);
    for (const task of original) await dispatchOn(editor, edit(task));
    await trackOn(tracker, EDITED_FIRST, 2000);

    const edited = await tasksOf(editor);
    edited.forEach((task, i) => {
      expect(contentOf(task)).not.toEqual(contentOf(original[i]));
      expect(task.timeSpent).toBe(original[i].timeSpent);
      expect(task.timeSpentOnDay).toEqual(original[i].timeSpentOnDay);
    });

    const devices = await settle(
      isEditSyncedFirst ? [editor, tracker] : [tracker, editor],
    );
    await expectTimeOnAll(devices);
    await expectContentOnAll(devices, edited);
  };

  it('covers every admitted action', () => {
    expect(Object.keys(CASES).sort()).toEqual(
      [
        ...TIMELESS_OPAQUE_TASK_ACTIONS,
        // Not opaque: they carry the old task, whose time is not read as a change.
        ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
        ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME,
      ].sort(),
    );
  });

  /**
   * The server rejects the edit, as another device's time arrived first. Sent as
   * the whole task, it would carry that time and replace what the last device
   * tracked. So the edit is sent again as it is.
   */
  for (const [actionType, { before = addDetails, edit }] of Object.entries(CASES)) {
    it(`keeps "${actionType}" and the time of two other devices`, async () => {
      const [a, b, c] = await setUp(['A', 'B', 'C'], before);
      /** What ops of other entity types write as well: all but the own task fields. */
      const sharedState = async (): Promise<string> => {
        const root = await harness.as(a, () => harness.state());
        const tasks = (await tasksOf(a)).map(
          ({ dueDay, dueWithTime, tagIds, projectId, parentId }) => [
            dueDay,
            dueWithTime,
            tagIds,
            projectId,
            parentId,
          ],
        );
        return JSON.stringify({ ...root, tasks });
      };
      const sharedBefore = await sharedState();
      const [first, second] = await tasksOf(a);

      for (const id of TASK_IDS) await trackOn(c, id, 1000);
      await dispatchOn(a, edit(first));
      for (const id of TASK_IDS) await trackOn(b, id, 1000);
      await dispatchOn(a, edit(second));

      const edits = await harness.as(a, () =>
        TestBed.inject(OperationLogStoreService).getUnsynced(),
      );
      expect(edits.map(({ op }) => op.actionType as string)).toEqual([
        actionType,
        actionType,
      ]);
      expect(edits.every(({ op }) => isTimelessPlanOp(op))).toBe(
        (await sharedState()) !== sharedBefore,
      );
      const edited = await tasksOf(a);

      const devices = await settle([b, a, c]);
      await expectTimeOnAll(devices);
      await expectContentOnAll(devices, edited);
    }, 60_000);
  }

  for (const isEditSyncedFirst of [true, false]) {
    const order = `when the ${isEditSyncedFirst ? 'editing' : 'tracking'} device syncs first`;
    for (const [actionType, testCase] of Object.entries(CASES)) {
      it(
        `keeps both for "${actionType}" ${order}`,
        () => expectBothKept(testCase, isEditSyncedFirst),
        60_000,
      );
    }

    it(
      `keeps both on a file provider ${order}`,
      () =>
        expectBothKept(
          CASES[ActionType.TASK_SHARED_DISMISS_REMINDER],
          isEditSyncedFirst,
          SyncProviderId.Dropbox,
        ),
      60_000,
    );
  }

  /**
   * The server refuses only the edit, not what the device did after it. The edit
   * can then not be sent again as it is, so the whole task is sent for it.
   */
  describe('whose device went on working before it synced', () => {
    for (const actionType of [
      ActionType.TASK_SHARED_DISMISS_REMINDER,
      ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME,
    ] as const) {
      for (const isEditNewer of [true, false]) {
        it(`keeps "${actionType}", a done and the time of both, edited ${isEditNewer ? 'last' : 'first'}`, async () => {
          const [a, b] = await setUp(['A', 'B'], addDetails);
          const editTrackAndComplete = async (): Promise<void> => {
            for (const task of await tasksOf(a)) {
              await dispatchOn(a, CASES[actionType].edit(task));
              await trackOn(a, task.id, 1000);
              await dispatchOn(
                a,
                TaskSharedActions.updateTask({
                  task: { id: task.id, changes: { isDone: true } },
                }),
              );
            }
          };
          if (!isEditNewer) await editTrackAndComplete();
          for (const id of TASK_IDS) await trackOn(b, id, 1000);
          await harness.sync(b);
          for (const id of TASK_IDS) await trackOn(b, id, 1000);
          if (isEditNewer) await editTrackAndComplete();
          const edited = await tasksOf(a);

          const devices = await settle([a, b]);
          await expectTimeOnAll(devices, 4000);
          await expectContentOnAll(devices, edited);
        }, 60_000);
      }
    }

    it('keeps the time of two other devices when it planned another task', async () => {
      const [a, b, c] = await setUp(['A', 'B', 'C'], addDetails);
      const [first, second] = await tasksOf(a);
      await trackOn(c, first.id, 1000);
      await dispatchOn(
        a,
        TaskSharedActions.unscheduleTask({ id: first.id, today: fuzzDay() }),
      );
      await dispatchOn(
        a,
        PlannerActions.planTaskForDay({ task: second, day: '2099-04-01' }),
      );
      await trackOn(b, first.id, 1000);
      const edited = await tasksOf(a);

      const devices = await settle([b, a, c]);
      await expectContentOnAll(devices, edited);
      for (const device of devices) {
        const [{ timeSpent }] = await tasksOf(device);
        expect(timeSpent).withContext(device.name).toBe(3000);
      }
    }, 60_000);
  });

  // Starting the timer also plans the task, which loses to the newer deadline. That
  // conflict holds no time, but the time tracked since then meets its winner.
  it('keeps the time beside a deadline that wins over the day the timer planned', async () => {
    const [a, b] = await setUp(['A', 'B'], ({ id }) => [
      TaskSharedActions.unscheduleTask({ id, today: fuzzDay() }),
    ]);
    for (const id of TASK_IDS) await trackOn(b, id, 1000);
    await harness.sync(b);
    for (const id of TASK_IDS) await trackOn(b, id, 1000);
    for (const taskId of TASK_IDS) {
      await dispatchOn(
        a,
        TaskSharedActions.setDeadline({ taskId, deadlineWithTime: DEADLINE }),
      );
    }

    const edited = await tasksOf(a);

    const devices = await settle([a, b]);
    await expectTimeOnAll(devices);
    await expectContentOnAll(devices, edited);
  }, 60_000);

  it('keeps a new appointment beside a time that another device set before', async () => {
    const [a, b] = await setUp(['A', 'B'], addDetails);
    for (const id of TASK_IDS) {
      const changes = { timeSpentOnDay: { [fuzzDay()]: 5000 }, timeSpent: 5000 };
      await dispatchOn(b, TaskSharedActions.updateTask({ task: { id, changes } }));
    }
    for (const task of await tasksOf(a)) {
      await dispatchOn(a, CASES[ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME].edit(task));
    }
    const edited = await tasksOf(a);

    const devices = await settle([b, a]);
    await expectContentOnAll(devices, edited);
  }, 60_000);

  /**
   * A tracks, B completes and C edits. When B syncs first, C sends the whole
   * task for its edit. A's newer task then replaces it, also on A itself, where
   * B's done applies after that. A did not send the done again, so the task was
   * done on A only.
   */
  describe('beside a done of a third device', () => {
    const crossOn = async (isTrackedLast: boolean): Promise<FuzzDevice[]> => {
      const devices = await setUp(['A', 'B', 'C'], addDetails);
      const [a, b, c] = devices;
      const track = async (): Promise<void> => {
        for (const id of TASK_IDS) await trackOn(a, id, 2000);
      };
      if (!isTrackedLast) await track();
      for (const id of TASK_IDS) {
        const task = { id, changes: { isDone: true } };
        await dispatchOn(b, TaskSharedActions.updateTask({ task }));
        await dispatchOn(c, TaskSharedActions.unscheduleTask({ id, today: fuzzDay() }));
      }
      if (isTrackedLast) await track();
      return devices;
    };

    for (const isTrackedLast of [true, false]) {
      it(`keeps all three when the editing device syncs first and the time is ${isTrackedLast ? 'newest' : 'oldest'}`, async () => {
        const [a, b, c] = await crossOn(isTrackedLast);
        const devices = await settle([c, b, a]);
        await expectTimeOnAll(devices);
        for (const device of devices) {
          for (const task of await tasksOf(device)) {
            expect(task.isDone).withContext(device.name).toBeTrue();
            expect(task.dueWithTime ?? null)
              .withContext(device.name)
              .toBeNull();
          }
        }
      }, 60_000);
    }

    // C's edit is lost: its whole task carries time, so A's, which is newer, wins.
    // Were A's time the oldest, that whole task would replace it (known gap).
    it('keeps the done and the time on all when the completing device syncs first', async () => {
      const [a, b, c] = await crossOn(true);
      const devices = await settle([b, c, a]);
      await expectTimeOnAll(devices);
      const onA = (await tasksOf(a)).map(contentOf);
      for (const device of devices) {
        const tasks = await tasksOf(device);
        expect(tasks.every((task) => task.isDone))
          .withContext(device.name)
          .toBeTrue();
        expect(tasks.map(contentOf)).withContext(device.name).toEqual(onA);
      }
    }, 60_000);
  });
});
