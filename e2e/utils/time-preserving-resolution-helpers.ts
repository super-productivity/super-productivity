import { expect, type Page } from '@playwright/test';
import type { WorkViewPage } from '../pages/work-view.page';
import { waitForAppReady } from './waits';
import {
  deleteTask,
  expectExactTaskTime,
  getTaskTitleFromState,
  recordTaskTimeDelta as recordDelta,
} from './supersync-helpers';

export interface ResolutionClient {
  page: Page;
  workView: WorkViewPage;
  sync: (options?: { allowConcurrentUploadRetry?: boolean }) => Promise<void>;
  close: () => Promise<void>;
}
export type JoinResolutionClient = (name: string) => Promise<ResolutionClient>;
export const blockBackgroundSync = (): void => {
  const flags = globalThis as typeof globalThis & Record<string, boolean>;
  flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
  flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
  flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
};

export const changeTask = async (
  client: Pick<ResolutionClient, 'page'>,
  taskTitle: string,
  changeKind: 'unschedule' | 'plan' | 'schedule' | 'rename' | 'future' | 'notes' | 'done',
): Promise<void> => {
  await client.page.evaluate(
    ({ title, kind }) => {
      type Root = {
        tasks: { entities: Record<string, { id: string; title: string }> };
        appState: { todayStr: string; startOfNextDayDiffMs: number };
      };
      const store = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
              dispatch: (a: unknown) => void;
            };
          };
        }
      ).__e2eTestHelpers.store;
      let root!: Root;
      const sub = store.subscribe((value) => (root = value));
      sub.unsubscribe();
      const task = Object.values(root.tasks.entities).find((t) =>
        t.title.includes(title),
      )!;
      const meta = {
        isPersistent: true,
        entityType: 'TASK',
        entityId: task.id,
        opType: 'UPD',
      };
      if (kind === 'unschedule')
        store.dispatch({ type: '[Task Shared] unscheduleTask', id: task.id, meta });
      // TaskService.setDone
      if (kind === 'done')
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: task.id, changes: { isDone: true } },
          meta,
        });
      if (kind === 'rename')
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: task.id, changes: { title: `${title}-renamed` } },
          meta,
        });
      if (kind === 'future' || kind === 'notes')
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: {
            id: task.id,
            changes:
              kind === 'future'
                ? { dueDay: '2099-01-01', dueWithTime: undefined, remindAt: undefined }
                : { notes: 'Downloaded notes from A' },
          },
          meta,
        });
      if (kind === 'schedule') {
        const dueWithTime = Date.now() + 86400000;
        store.dispatch({
          type: '[Task Shared] scheduleTaskWithTime',
          task,
          dueWithTime,
          remindAt: dueWithTime,
          isMoveToBacklog: false,
          meta,
        });
      }
      if (kind === 'plan')
        store.dispatch({
          type: '[Task Shared] planTasksForToday',
          taskIds: [task.id],
          today: root.appState.todayStr,
          startOfNextDayDiffMs: root.appState.startOfNextDayDiffMs,
          isClearScheduledTime: true,
          meta: { ...meta, entityIds: [task.id], isBulk: true },
        });
    },
    { title: taskTitle, kind: changeKind },
  );
};

export const scheduling = (
  client: Pick<ResolutionClient, 'page'>,
  taskTitle: string,
): Promise<unknown> =>
  client.page.evaluate(
    ({ title }) => {
      type Root = {
        tasks: {
          entities: Record<
            string,
            { title: string; dueDay?: string; dueWithTime?: number; remindAt?: number }
          >;
        };
      };
      const store = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
            };
          };
        }
      ).__e2eTestHelpers.store;
      let root!: Root;
      const sub = store.subscribe((value) => (root = value));
      sub.unsubscribe();
      const task = Object.values(root.tasks.entities).find((t) =>
        t.title.includes(title),
      )!;
      return {
        dueDay: task.dueDay,
        dueWithTime: task.dueWithTime,
        remindAt: task.remindAt,
      };
    },
    { title: taskTitle },
  );

const doneAndDay = (
  client: ResolutionClient,
  taskTitle: string,
): Promise<{ isDone: boolean; dueDay: string | null }> =>
  client.page.evaluate(
    ({ title }) => {
      type Root = {
        tasks: {
          entities: Record<string, { title: string; isDone: boolean; dueDay?: string }>;
        };
      };
      const store = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
            };
          };
        }
      ).__e2eTestHelpers.store;
      let root!: Root;
      const sub = store.subscribe((value) => (root = value));
      sub.unsubscribe();
      const task = Object.values(root.tasks.entities).find((t) =>
        t.title.includes(title),
      )!;
      // A replayed clear may arrive as null instead of a missing key.
      return { isDone: task.isDone, dueDay: task.dueDay ?? null };
    },
    { title: taskTitle },
  );

/** The task holds both the 'rename' and the 'notes' change of `changeTask`. */
const expectRenameAndNotes = async (
  client: ResolutionClient,
  taskTitle: string,
): Promise<void> => {
  const task = await client.page.evaluate((name) => {
    type Task = { title: string; notes?: string };
    let state!: { tasks: { entities: Record<string, Task> } };
    const store = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (fn: (s: typeof state) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers.store;
    store.subscribe((value) => (state = value)).unsubscribe();
    return Object.values(state.tasks.entities).find((value) =>
      value.title.includes(name),
    );
  }, taskTitle);
  expect(task).toMatchObject({
    title: `${taskTitle}-renamed`,
    notes: 'Downloaded notes from A',
  });
};

const recordTaskTimeDelta = async (
  client: ResolutionClient,
  name: string,
  duration: number,
): Promise<void> => {
  const date = await client.page.evaluate(() => {
    let state!: { appState: { todayStr: string } };
    const store = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (fn: (s: typeof state) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers.store;
    store.subscribe((value) => (state = value)).unsubscribe();
    return state.appState.todayStr;
  });
  await recordDelta(client, name, date, duration);
};

/** Use the normal conversion action so time ticks exercise parent aggregation. */
const makeTrackerSubtask = async (
  client: ResolutionClient,
  title: string,
): Promise<void> => {
  await client.workView.addTask('TrackerParent');
  await changeTask(client, 'TrackerParent', 'unschedule');
  await client.page.evaluate((childTitle) => {
    type Task = { id: string; title: string };
    let state!: { tasks: { entities: Record<string, Task> } };
    const store = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (fn: (s: typeof state) => void) => { unsubscribe: () => void };
            dispatch: (action: unknown) => void;
          };
        };
      }
    ).__e2eTestHelpers.store;
    store.subscribe((value) => (state = value)).unsubscribe();
    const tasks = Object.values(state.tasks.entities);
    const child = tasks.find((task) => task.title.includes(childTitle))!;
    const parent = tasks.find((task) => task.title.includes('TrackerParent'))!;
    store.dispatch({
      type: '[Task Shared] convertToSubTask',
      taskId: child.id,
      targetParentId: parent.id,
      afterTaskId: null,
      meta: { isPersistent: true, entityType: 'TASK', entityId: child.id, opType: 'UPD' },
    });
  }, title);
};

/** Reuse the saved tracker trace, pinning B's first sync before C records time. */
export const runThreeTrackerScenario = async (
  join: JoinResolutionClient,
  title: string,
  firstSync: 'A' | 'B' | 'simultaneous',
  isChild = false,
): Promise<void> => {
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B', 'C']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(title);
        await changeTask(client, title, 'unschedule');
        if (isChild) await makeTrackerSubtask(client, title);
      }
      await client.sync();
      expect(await scheduling(client, title)).toEqual({
        dueDay: undefined,
        dueWithTime: undefined,
        remindAt: undefined,
      });
    }
    const [a, b, c] = clients;
    for (const [client, time] of [
      [a, 3000],
      [b, 1000],
    ] as const) {
      await changeTask(client, title, 'plan');
      await recordTaskTimeDelta(client, title, time);
      await expectExactTaskTime(client, title, time);
    }
    // Original acceptance order: A3000, B1000, B sync, C5000, C sync.
    if (firstSync === 'B') await b.sync();
    else if (firstSync === 'A') await a.sync();
    await changeTask(c, title, 'plan');
    await recordTaskTimeDelta(c, title, 5000);
    await expectExactTaskTime(c, title, 5000);
    if (firstSync !== 'simultaneous') await c.sync();
    if (firstSync === 'simultaneous') {
      await Promise.all(
        clients.map((client) => client.sync({ allowConcurrentUploadRetry: true })),
      );
    }
    const order = [a, b, c];
    for (const client of [...order, ...order, ...order]) await client.sync();
    for (const client of clients) {
      await expectExactTaskTime(client, title, 9000);
      if (isChild) await expectExactTaskTime(client, 'TrackerParent', 9000);
      await client.page.reload();
      await waitForAppReady(client.page);
      await client.sync();
      await expectExactTaskTime(client, title, 9000);
      if (isChild) await expectExactTaskTime(client, 'TrackerParent', 9000);
    }
    const fresh = await join('D');
    clients.push(fresh);
    await fresh.sync();
    await expectExactTaskTime(fresh, title, 9000);
    if (isChild) await expectExactTaskTime(fresh, 'TrackerParent', 9000);
  } finally {
    for (const client of clients) await client.close();
  }
};

export const runReminderClearScenario = async (
  join: JoinResolutionClient,
  title: string,
  firstSync: 'A' | 'B',
): Promise<void> => {
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B', 'C']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(title);
        await changeTask(client, title, 'schedule');
        expect(await scheduling(client, title)).toMatchObject({
          dueWithTime: expect.any(Number),
          remindAt: expect.any(Number),
        });
      }
      await client.sync();
      await client.page.evaluate(blockBackgroundSync);
      await client.page.addInitScript(blockBackgroundSync);
    }
    const [a, b, c] = clients;
    const winner = firstSync === 'A' ? a : b;
    const loser = firstSync === 'A' ? b : a;
    await changeTask(loser, title, 'rename');
    await loser.sync();
    await changeTask(winner, title, 'plan');
    await recordTaskTimeDelta(winner, title, 3000);
    const expectedScheduling = await scheduling(winner, title);
    expect(expectedScheduling).toMatchObject({
      dueDay: expect.any(String),
      dueWithTime: undefined,
      remindAt: undefined,
    });
    const syncOrder = firstSync === 'A' ? [a, b, c] : [b, c, a];
    for (const client of [...syncOrder, ...syncOrder]) await client.sync();
    for (const client of clients) {
      await expectExactTaskTime(client, title, 3000);
      expect(await scheduling(client, title)).toEqual(expectedScheduling);
      await client.page.reload();
      await waitForAppReady(client.page);
      await expectExactTaskTime(client, title, 3000);
      expect(await scheduling(client, title)).toEqual(expectedScheduling);
    }
    const fresh = await join('D');
    clients.push(fresh);
    await fresh.sync();
    await expectExactTaskTime(fresh, title, 3000);
    expect(await scheduling(fresh, title)).toEqual(expectedScheduling);
  } finally {
    for (const client of clients) await client.close();
  }
};

export const runIncomingNotesScenario = async (
  join: JoinResolutionClient,
  title: string,
): Promise<void> => {
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(title);
        await changeTask(client, title, 'future');
      }
      await client.sync();
    }
    const [a, b] = clients;
    await changeTask(a, title, 'plan');
    const plannedScheduling = await scheduling(a, title);
    // A no-op plan would let the survival check below pass vacuously.
    expect(plannedScheduling).not.toMatchObject({ dueDay: '2099-01-01' });
    await changeTask(a, title, 'notes');
    // A dated task short-circuits the default auto-plan effect on B.
    await recordTaskTimeDelta(b, title, 3000);
    await changeTask(b, title, 'rename');
    await a.sync();
    await b.sync();
    for (const client of [a, b, a, b]) await client.sync();
    const assertContent = async (client: ResolutionClient): Promise<void> => {
      await expectRenameAndNotes(client, title);
      // A's plan for today survives too: A's plan and notes and B's rename and
      // time delta write disjoint fields, so the two sides commute
      // (docs/sync-and-op-log/lww-field-level-resolution.md, Decision 6, #12050).
      expect(await scheduling(client, title)).toEqual(plannedScheduling);
      await expectExactTaskTime(client, title, 3000);
    };
    for (const client of clients) {
      await assertContent(client);
      await client.page.reload();
      await waitForAppReady(client.page);
      await assertContent(client);
    }
    const fresh = await join('C');
    clients.push(fresh);
    await fresh.sync();
    await assertContent(fresh);
  } finally {
    for (const client of clients) await client.close();
  }
};

/**
 * #12281: A marks an unscheduled task done while B starts its timer, whose
 * effect adds the task to Today beside the tracked time. Whole-entity LWW used
 * to drop one side (an older done reopened the task, a newer done lost the
 * day); the done, B's day and B's time must all reach every device.
 */
export const runDoneVsTrackedPlanScenario = async (
  join: JoinResolutionClient,
  title: string,
  isDoneNewer: boolean,
): Promise<void> => {
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(title);
        await changeTask(client, title, 'unschedule');
      }
      await client.sync();
    }
    const [a, b] = clients;
    expect(await doneAndDay(b, title)).toEqual({ isDone: false, dueDay: null });
    const markDone = (): Promise<void> => changeTask(a, title, 'done');
    const track = async (): Promise<void> => {
      await recordTaskTimeDelta(b, title, 3000);
      // The add to Today is an effect of the local time add; wait for it so
      // B's pending ops hold both the delta and the plan.
      await expect
        .poll(async () => (await doneAndDay(b, title)).dueDay, { timeout: 10000 })
        .not.toBeNull();
    };
    // 50 ms apart so the two sides carry distinct LWW timestamps.
    if (isDoneNewer) {
      await track();
      await b.page.waitForTimeout(50);
      await markDone();
    } else {
      await markDone();
      await a.page.waitForTimeout(50);
      await track();
    }
    // Each side holds only its own edit, so the merge below is not vacuous.
    expect(await doneAndDay(a, title)).toEqual({ isDone: true, dueDay: null });
    const { dueDay } = await doneAndDay(b, title);
    expect(dueDay).toEqual(expect.any(String));
    // A uploads first, so the server rejects B's tracked plan and B rebases
    // it: the path #12281 fixed (B-first already converged before it).
    for (const client of [a, b, a, b]) await client.sync();
    const assertMerged = async (client: ResolutionClient): Promise<void> => {
      await expectExactTaskTime(client, title, 3000);
      expect(await doneAndDay(client, title)).toEqual({ isDone: true, dueDay });
    };
    for (const client of clients) {
      await assertMerged(client);
      await client.page.reload();
      await waitForAppReady(client.page);
      await assertMerged(client);
      // A resync after restart must not reopen the task or drop the day.
      await client.sync();
      await assertMerged(client);
    }
    const fresh = await join('C');
    clients.push(fresh);
    await fresh.sync();
    await assertMerged(fresh);
  } finally {
    for (const client of clients) await client.close();
  }
};

/**
 * A completes a task that has a reminder, or schedules it anew, while B tracks
 * it. Completing also dismisses the reminder; the log does not say which fields
 * that changes, and scheduling carries the whole old task. So the whole task of
 * one device replaced that of the other: B's time was lost, or A's edit undone.
 *
 * With `isWorkContinued` B syncs and tracks on, and A tracks and completes the
 * task after its edit. The server then refuses only that edit, which cannot be
 * sent again as it is.
 */
export const runAppointmentVsTrackingScenario = async (
  join: JoinResolutionClient,
  title: string,
  edit: 'done' | 'schedule',
  isEditNewer: boolean,
  firstSync: 'A' | 'B',
  isWorkContinued = false,
): Promise<void> => {
  const isDone = edit === 'done' || isWorkContinued;
  const totalTime = isWorkContinued ? 6000 : 3000;
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(title);
        await changeTask(client, title, 'schedule');
      }
      await client.sync();
    }
    const [a, b] = clients;
    const scheduled = await scheduling(b, title);
    expect(scheduled).toMatchObject({ remindAt: expect.any(Number) });
    const change = async (): Promise<void> => {
      await changeTask(a, title, edit);
      if (isWorkContinued) {
        await recordTaskTimeDelta(a, title, 1000);
        await changeTask(a, title, 'done');
      }
      // The reminder is dismissed by an effect of the done.
      await expect
        .poll(
          async () => ((await scheduling(a, title)) as { remindAt?: number }).remindAt,
        )
        .toEqual(isDone ? undefined : expect.any(Number));
      expect(await scheduling(a, title)).not.toEqual(scheduled);
    };
    const track = async (): Promise<void> => {
      await recordTaskTimeDelta(b, title, 3000);
      if (isWorkContinued) {
        await b.sync();
        await recordTaskTimeDelta(b, title, 2000);
      }
    };
    const [first, second] = isEditNewer ? [track, change] : [change, track];
    await first();
    // 50 ms apart so the two sides carry distinct LWW timestamps.
    await a.page.waitForTimeout(50);
    await second();
    // Each side holds only its own edit, so the merge below is not vacuous.
    await expectExactTaskTime(a, title, isWorkContinued ? 1000 : 0);
    expect((await doneAndDay(b, title)).isDone).toBe(false);
    expect(await scheduling(b, title)).toEqual(scheduled);
    const edited = await scheduling(a, title);
    // After a done the appointment stays for reference, without its reminder.
    if (edit === 'done') {
      expect(edited).toEqual({ ...(scheduled as object), remindAt: undefined });
    }

    const order = firstSync === 'A' ? [a, b] : [b, a];
    for (const client of [...order, ...order, ...order]) await client.sync();
    const assertMerged = async (client: ResolutionClient): Promise<void> => {
      await expectExactTaskTime(client, title, totalTime);
      expect((await doneAndDay(client, title)).isDone).toBe(isDone);
      expect(await scheduling(client, title)).toEqual(edited);
    };
    for (const client of clients) {
      await assertMerged(client);
      await client.page.reload();
      await waitForAppReady(client.page);
      await assertMerged(client);
    }
    const fresh = await join('C');
    clients.push(fresh);
    await fresh.sync();
    await assertMerged(fresh);
  } finally {
    for (const client of clients) await client.close();
  }
};

/**
 * B completes a task that A tracks and C takes off its day. A device resolves
 * two of the edits and sends the whole task for them, which then meets the
 * third.
 */
export const runDoneVsUnscheduleVsTrackingScenario = async (
  join: JoinResolutionClient,
  title: string,
  firstSync: 'B' | 'C',
): Promise<void> => {
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B', 'C']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(title);
        await changeTask(client, title, 'plan');
      }
      await client.sync();
      expect(await doneAndDay(client, title)).toEqual({
        isDone: false,
        dueDay: expect.any(String),
      });
    }
    const [a, b, c] = clients;
    // 50 ms apart so the three edits carry distinct LWW timestamps.
    await changeTask(b, title, 'done');
    await b.page.waitForTimeout(50);
    await changeTask(c, title, 'unschedule');
    await c.page.waitForTimeout(50);
    await recordTaskTimeDelta(a, title, 3000);
    // When B syncs first, C has to send the whole task for its edit. A's is newer
    // and also sent whole, so the day C cleared comes back, on every device.
    const { dueDay } = await doneAndDay(firstSync === 'B' ? a : c, title);

    const order = firstSync === 'B' ? [b, c, a] : [c, b, a];
    for (const client of [...order, ...order, ...order]) await client.sync();
    const assertMerged = async (client: ResolutionClient): Promise<void> => {
      await expectExactTaskTime(client, title, 3000);
      expect(await doneAndDay(client, title)).toEqual({ isDone: true, dueDay });
    };
    for (const client of clients) {
      await assertMerged(client);
      await client.page.reload();
      await waitForAppReady(client.page);
      await assertMerged(client);
    }
    const fresh = await join('D');
    clients.push(fresh);
    await fresh.sync();
    await assertMerged(fresh);
  } finally {
    for (const client of clients) await client.close();
  }
};

/**
 * #10861: B renames a task, A deletes it, then C edits its notes. The delete
 * beats B's edit but loses to C's, so the task has to come back on every device
 * with both edits, whichever of them uploads first.
 */
export const runDeleteBetweenEditsScenario = async (
  join: JoinResolutionClient,
  title: string,
  firstSync: 'B' | 'C',
): Promise<void> => {
  const clients: ResolutionClient[] = [];
  try {
    for (const name of ['A', 'B', 'C']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') await client.workView.addTask(title);
      await client.sync();
    }
    const [a, b, c] = clients;
    await changeTask(b, title, 'rename');
    await deleteTask(a, title);
    await changeTask(c, title, 'notes');
    const order = firstSync === 'B' ? [b, c, a] : [c, b, a];
    for (const client of [...order, ...order]) await client.sync();
    for (const client of clients) {
      await expectRenameAndNotes(client, title);
      await client.page.reload();
      await waitForAppReady(client.page);
      await expectRenameAndNotes(client, title);
    }
    const fresh = await join('D');
    clients.push(fresh);
    await fresh.sync();
    await expectRenameAndNotes(fresh, title);
  } finally {
    for (const client of clients) await client.close();
  }
};

/**
 * #10861: B renames a task, C edits its notes, then B deletes it. C's edit beats
 * the rename but not the delete, so the task has to stay deleted on every device.
 *
 * SuperSync refuses a copy of the task that doesn't know the delete. With
 * `isBesideTrackedPlan`, C sends a copy of a second task first, which contains
 * time that A tracked after the delete: its clock passes the delete on.
 */
export const runDeleteAfterCrossingEditsScenario = async (
  join: JoinResolutionClient,
  title: string,
  isBesideTrackedPlan = false,
): Promise<void> => {
  const kept = `Kept-${title}`;
  const deleted = `Deleted-${title}`;
  const clients: ResolutionClient[] = [];
  const expectOnlyKept = async (client: ResolutionClient): Promise<void> => {
    await expectExactTaskTime(client, kept, isBesideTrackedPlan ? 1000 : 0);
    expect(await getTaskTitleFromState(client, deleted)).toBeNull();
  };
  try {
    for (const name of ['A', 'B', 'C']) {
      const client = await join(name);
      clients.push(client);
      if (name === 'A') {
        await client.workView.addTask(kept);
        await client.workView.addTask(deleted);
      }
      await client.sync();
    }
    const [a, b, c] = clients;
    // The newest edit wins, and an edit gets its time a moment after its dispatch.
    const edit = async (...args: Parameters<typeof changeTask>): Promise<void> => {
      await changeTask(...args);
      await args[0].page.waitForTimeout(50);
    };
    if (isBesideTrackedPlan) await edit(b, kept, 'schedule');
    await edit(b, deleted, 'rename');
    await edit(c, deleted, 'notes');
    await deleteTask(b, deleted);
    await expect.poll(() => getTaskTitleFromState(b, deleted)).toBeNull();
    if (isBesideTrackedPlan) await edit(c, kept, 'plan');
    // A has the delete already when C answers.
    await b.sync();
    await a.sync();
    if (isBesideTrackedPlan) await recordTaskTimeDelta(a, kept, 1000);
    for (const client of [b, a, c, b, a, c]) await client.sync();
    for (const client of clients) {
      await expectOnlyKept(client);
      await client.page.reload();
      await waitForAppReady(client.page);
      await expectOnlyKept(client);
    }
    const fresh = await join('D');
    clients.push(fresh);
    await fresh.sync();
    await expectOnlyKept(fresh);
  } finally {
    for (const client of clients) await client.close();
  }
};
