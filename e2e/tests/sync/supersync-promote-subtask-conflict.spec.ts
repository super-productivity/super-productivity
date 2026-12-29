import { expect, test } from '../../fixtures/supersync.fixture';
import {
  blockBackgroundSync,
  clickTaskMenuItem,
  expectNoRepair,
  openInbox,
  rowOf,
} from '../../utils/nested-subtask-sync';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  recordTaskTimeDelta,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { gotoToday } from '../../utils/recurring-task-helpers';
import { scheduleToday } from '../../utils/schedule-task-helper';
import { waitForAppReady } from '../../utils/waits';

/**
 * One device converts a subtask to a parent task, the other renames it,
 * finishes it or tracks time on it, both before they sync. The payload of
 * `convertToMainTask` holds the whole subtask from before: read as a write of
 * all its fields, one whole task won, and the promotion or the other edit was
 * lost, or stayed on one device only.
 */

const TRACKED = 60000;
const EDITS = ['done', 'time', 'title'] as const;
type Edit = (typeof EDITS)[number];

interface FamilyView {
  title: string;
  isPromoted: boolean;
  isDone: boolean;
  isPlanned: boolean;
  timeSpent: number;
  parentTimeSpent: number;
  parentHoldsIt: boolean;
  isListedInProject: boolean;
}

/** The subtask of each case and what its former parent and project hold. */
const readFamilies = (client: SimulatedE2EClient): Promise<Record<string, FamilyView>> =>
  client.page.evaluate((edits) => {
    type Task = {
      id: string;
      title: string;
      parentId?: string | null;
      isDone: boolean;
      dueDay?: string | null;
      timeSpent: number;
      subTaskIds: string[];
    };
    type State = {
      tasks: { entities: Record<string, Task> };
      projects: { entities: Record<string, { taskIds: string[] }> };
    };
    type Store = {
      subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
    };
    const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
      .__e2eTestHelpers;
    const views: Record<string, FamilyView> = {};
    store
      .subscribe((state) => {
        const tasks = Object.values(state.tasks.entities);
        for (const edit of edits) {
          const sub = tasks.find((task) => task.title.includes(`${edit}Sub-`));
          const parent = tasks.find((task) => task.title.includes(`${edit}Root-`));
          if (!sub || !parent) continue;
          views[edit] = {
            title: sub.title,
            isPromoted: !sub.parentId,
            isDone: sub.isDone,
            isPlanned: !!sub.dueDay,
            timeSpent: sub.timeSpent,
            parentTimeSpent: parent.timeSpent,
            parentHoldsIt: parent.subTaskIds.includes(sub.id),
            isListedInProject: state.projects.entities['INBOX_PROJECT'].taskIds.includes(
              sub.id,
            ),
          };
        }
      })
      .unsubscribe();
    return views;
  }, EDITS);

test.describe('@supersync a promoted subtask crossing an edit on another device', () => {
  for (const promoterSyncsFirst of [true, false]) {
    for (const isPromotedLast of [true, false]) {
      test(`keeps both, promoted ${isPromotedLast ? 'last' : 'first'} on the device that syncs ${promoterSyncsFirst ? 'first' : 'last'}`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(240000);
        const clients: SimulatedE2EClient[] = [];
        const subOf = (edit: Edit): string => `${edit}Sub-${testRunId}`;
        const renamed = `new-titleSub-${testRunId}`;
        try {
          const config = getSuperSyncConfig(await createTestUser(testRunId));
          const join = async (name: string): Promise<SimulatedE2EClient> => {
            const client = await createSimulatedClient(
              browser,
              baseURL!,
              name,
              testRunId,
            );
            clients.push(client);
            await client.sync.setupSuperSync(config);
            await client.sync.syncAndWait();
            return client;
          };
          const promoter = await join('A');
          await openInbox(promoter);
          for (const edit of EDITS) {
            const root = `${edit}Root-${testRunId}`;
            await promoter.workView.addTask(root);
            await promoter.workView.addSubTask(rowOf(promoter, root), subOf(edit));
          }
          await promoter.sync.syncAndWait();
          const editor = await join('B');
          for (const client of [promoter, editor]) {
            await blockBackgroundSync(client);
            await openInbox(client);
          }

          const promote = async (): Promise<void> => {
            for (const edit of EDITS) {
              await clickTaskMenuItem(promoter, subOf(edit), 'Convert to parent task');
              await expect
                .poll(async () => (await readFamilies(promoter))[edit].isPromoted)
                .toBe(true);
            }
          };
          const change = async (): Promise<void> => {
            await rowOf(editor, subOf('done')).locator('done-toggle').first().click();
            await recordTaskTimeDelta(editor, subOf('time'), '2026-07-13', TRACKED);
            await rowOf(editor, subOf('title')).locator('task-title').first().click();
            const input = editor.page.locator('task-title textarea').first();
            await input.fill(renamed);
            await input.press('Enter');
            await expect
              .poll(async () => {
                const { done, time, title } = await readFamilies(editor);
                return [done.isDone, time.timeSpent, title.title];
              })
              .toEqual([true, TRACKED, renamed]);
          };
          for (const step of isPromotedLast ? [change, promote] : [promote, change]) {
            await step();
          }

          const both: FamilyView = {
            title: '',
            isPromoted: true,
            isDone: false,
            isPlanned: false,
            timeSpent: 0,
            parentTimeSpent: 0,
            parentHoldsIt: false,
            isListedInProject: true,
          };
          const expected: Record<Edit, FamilyView> = {
            done: { ...both, title: subOf('done'), isDone: true },
            // tracking an unplanned task also plans it for today
            time: { ...both, title: subOf('time'), timeSpent: TRACKED, isPlanned: true },
            title: { ...both, title: renamed },
          };

          const [first, second] = promoterSyncsFirst
            ? [promoter, editor]
            : [editor, promoter];
          for (const client of [first, second, first, second, first]) {
            await client.sync.syncAndWait();
          }
          const fresh = await join('C');
          const expectBothKept = async (
            devices: Record<string, SimulatedE2EClient>,
          ): Promise<void> => {
            for (const [device, client] of Object.entries(devices)) {
              await expect
                .poll(() => readFamilies(client), `device ${device}`)
                .toEqual(expected);
            }
          };
          await expectBothKept({ promoter, editor, fresh });

          // a restart replays each device's own log
          for (const client of [promoter, editor]) {
            await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
            await waitForAppReady(client.page);
          }
          await expectBothKept({ promoter, editor });
          for (const client of clients) {
            await expectNoRepair(client);
          }
        } finally {
          for (const client of clients) {
            await closeClient(client);
          }
        }
      });
    }
  }
});

/** Today, and not due before the test ends. */
const APPOINTMENT = '23:59';
const REMINDERS = ['Never', 'when it starts'] as const;

interface AppointmentView {
  isPromoted: boolean;
  isScheduled: boolean;
  hasReminder: boolean;
  parentHoldsIt: boolean;
}

const readAppointments = (
  { page }: SimulatedE2EClient,
  titles: string[],
): Promise<(AppointmentView | undefined)[]> =>
  page.evaluate((subTitles) => {
    type Task = {
      id: string;
      title: string;
      parentId?: string | null;
      dueWithTime?: number | null;
      remindAt?: number | null;
      subTaskIds: string[];
    };
    type State = { tasks: { entities: Record<string, Task> } };
    type Store = {
      subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
    };
    const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
      .__e2eTestHelpers;
    let views: (AppointmentView | undefined)[] = [];
    store
      .subscribe((state) => {
        const tasks = Object.values(state.tasks.entities);
        views = subTitles.map((title) => {
          const sub = tasks.find((task) => task.title === title);
          return (
            sub && {
              isPromoted: !sub.parentId,
              isScheduled: !!sub.dueWithTime,
              hasReminder: !!sub.remindAt,
              parentHoldsIt: tasks.some((task) => task.subTaskIds.includes(sub.id)),
            }
          );
        });
      })
      .unsubscribe();
    return views;
  }, titles);

/**
 * The other device plans the subtask for a time. Promoted from a project, the
 * two edits write different fields. Promoted from the Today list, the subtask
 * is also planned for today, so both write `dueDay`: that loses an edit when the
 * promoting device syncs first. Those cases are expected to fail.
 */
test.describe('@supersync a promoted subtask crossing an appointment on another device', () => {
  for (const list of ['project', 'Today'] as const) {
    for (const promoterSyncsFirst of [true, false]) {
      for (const isPromotedLast of [true, false]) {
        test(`keeps both, promoted ${isPromotedLast ? 'last' : 'first'} in the ${list} list on the device that syncs ${promoterSyncsFirst ? 'first' : 'last'}`, async ({
          browser,
          baseURL,
          testRunId,
        }) => {
          test.setTimeout(240000);
          const clients: SimulatedE2EClient[] = [];
          const subs = REMINDERS.map((_, i) => `plan${i}Sub-${testRunId}`);
          try {
            const config = getSuperSyncConfig(await createTestUser(testRunId));
            const join = async (name: string): Promise<SimulatedE2EClient> => {
              const client = await createSimulatedClient(
                browser,
                baseURL!,
                name,
                testRunId,
              );
              clients.push(client);
              await client.sync.setupSuperSync(config);
              await client.sync.syncAndWait();
              return client;
            };
            const openList = (client: SimulatedE2EClient): Promise<void> =>
              list === 'Today' ? gotoToday(client.page) : openInbox(client);
            const promoter = await join('A');
            await openList(promoter);
            for (const [i, sub] of subs.entries()) {
              const root = `plan${i}Root-${testRunId}`;
              await promoter.workView.addTask(root);
              await promoter.workView.addSubTask(rowOf(promoter, root), sub);
            }
            await promoter.sync.syncAndWait();
            const scheduler = await join('B');
            for (const client of [promoter, scheduler]) {
              await blockBackgroundSync(client);
            }
            await openList(promoter);
            await openInbox(scheduler);

            const promote = async (): Promise<void> => {
              for (const sub of subs) {
                await clickTaskMenuItem(promoter, sub, 'Convert to parent task');
              }
              await expect
                .poll(async () =>
                  (await readAppointments(promoter, subs)).map((v) => v?.isPromoted),
                )
                .toEqual([true, true]);
            };
            const schedule = async (): Promise<void> => {
              for (const [i, sub] of subs.entries()) {
                const row = rowOf(scheduler, sub);
                // while the list changes, the row is briefly there twice
                await expect(row).toHaveCount(1);
                await scheduleToday(scheduler.page, row, APPOINTMENT, REMINDERS[i]);
              }
              await expect
                .poll(async () =>
                  (await readAppointments(scheduler, subs)).map((v) => [
                    v?.isScheduled,
                    v?.hasReminder,
                  ]),
                )
                .toEqual([
                  [true, false],
                  [true, true],
                ]);
            };
            for (const step of isPromotedLast
              ? [schedule, promote]
              : [promote, schedule]) {
              await step();
            }

            const [first, second] = promoterSyncsFirst
              ? [promoter, scheduler]
              : [scheduler, promoter];
            for (const client of [first, second, first, second, first]) {
              await client.sync.syncAndWait();
            }
            const fresh = await join('C');
            if (list === 'Today' && promoterSyncsFirst) {
              // Known loss: the older edit is gone. A newer promotion leaves the
              // appointment on the device that made it. Drop this block once fixed.
              for (const client of clients) {
                const isScheduled = !isPromotedLast || client === scheduler;
                const lossOf = (reminder: boolean): Partial<AppointmentView> => ({
                  isPromoted: isPromotedLast,
                  isScheduled,
                  hasReminder: isScheduled && reminder,
                });
                await expect
                  .poll(() => readAppointments(client, subs))
                  .toMatchObject([lossOf(false), lossOf(true)]);
              }
              // Set only here, so a failing step above still fails the run.
              test.fail(true, 'one of the two edits is lost');
            }
            const both = { isPromoted: true, isScheduled: true, parentHoldsIt: false };
            const expectBothKept = async (
              devices: Record<string, SimulatedE2EClient>,
            ): Promise<void> => {
              for (const [device, client] of Object.entries(devices)) {
                await expect
                  .poll(() => readAppointments(client, subs), `device ${device}`)
                  .toEqual([
                    { ...both, hasReminder: false },
                    { ...both, hasReminder: true },
                  ]);
              }
            };
            await expectBothKept({ promoter, scheduler, fresh });

            // a restart replays each device's own log
            for (const client of [promoter, scheduler]) {
              await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
              await waitForAppReady(client.page);
            }
            await expectBothKept({ promoter, scheduler });
            for (const client of clients) {
              await expectNoRepair(client);
            }
          } finally {
            for (const client of clients) {
              await closeClient(client);
            }
          }
        });
      }
    }
  }
});
