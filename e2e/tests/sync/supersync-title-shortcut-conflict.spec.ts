import { expect, test } from '../../fixtures/supersync.fixture';
import {
  blockBackgroundSync,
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
import { waitForAppReady } from '../../utils/waits';

/**
 * One device types a shortcut into the title of an existing task (`@tomorrow`,
 * `#tag`, `2h`), the other finishes the same task, tracks time on it, edits its
 * notes or gives it a time, both before they sync. Typing it emits
 * `applyShortSyntax`, whose payload holds the whole pre-edit task: read as
 * opaque, one whole task won, and the done state or the tracked time was lost,
 * or stayed on one device only.
 */

const TRACKED = 60000;
const DAY = '@tomorrow';
const TAG = '#urgent';
const EST = '2h';
const OTHERS = ['done', 'time'] as const;
interface Case {
  text: string;
  other: (typeof OTHERS)[number] | 'notes' | 'dueTime' | 'reminder';
  name: string;
}
const CASES: Case[] = Object.entries({ day: DAY, tag: TAG, est: EST }).flatMap(
  ([shortcut, text]) => OTHERS.map((other) => ({ text, other, name: shortcut + other })),
);
// Starts with a time and a reminder; the typed day takes both away.
const REMINDER_CASE: Case = { text: DAY, other: 'notes', name: 'reminder' };
// Starts the same; a typed time that has already passed sets no new reminder.
// Day and month are the same, so their order does not matter.
const PASSED_YEAR = new Date().getFullYear() - 1;
const PASSED_TIME = new Date(PASSED_YEAR, 0, 1, 10).getTime();
const PASSED_CASE: Case = {
  text: `@1.1.${PASSED_YEAR} 10:00`,
  other: 'notes',
  name: 'passed',
};
// Starts the same; "@none" takes the time away and plans no other day.
const NONE = '@none';
const NONE_CASE: Case = { text: NONE, other: 'notes', name: 'none' };
const REMINDER_CASES = [REMINDER_CASE, PASSED_CASE, NONE_CASE];
// Both devices schedule it: the later one wins, the typed estimate stays.
const RESCHEDULE_CASE: Case = {
  text: `${EST} ${DAY}`,
  other: 'dueTime',
  name: 'reschedule',
};
// Has a day; the other device gives it a time with a reminder. "@none" typed later
// takes away both, though its device never saw the reminder.
const NONE_REMINDER_CASE: Case = { text: NONE, other: 'reminder', name: 'unplan' };
CASES.push(...REMINDER_CASES, RESCHEDULE_CASE, NONE_REMINDER_CASE);
const NOTES = 'Edited on the other device';
const DUE_TIME = new Date(2099, 2, 9, 11).getTime();
const REMIND_AT = DUE_TIME - 600000;

interface TaskView {
  title: string;
  isDone: boolean;
  timeSpent: number;
  timeEstimate: number;
  dueDay?: string;
  dueWithTime?: number;
  remindAt?: number;
  notes?: string;
  tags: string[];
}

const typeIntoTitle = async (
  client: SimulatedE2EClient,
  title: string,
  text: string,
): Promise<void> => {
  await rowOf(client, title).locator('task-title').first().click();
  const input = client.page.locator('task-title textarea').first();
  await input.fill(`${title} ${text}`);
  await input.press('Enter');
  await expect(rowOf(client, title)).toHaveCount(1);
};

/** Changes the task of one case, as a plugin does with `updateTask`. */
const updateTask = (
  client: SimulatedE2EClient,
  name: string,
  changes: { notes: string } | { dueWithTime: number; dueDay: null },
): Promise<void> =>
  client.page.evaluate(
    ({ caseName, taskChanges }) => {
      type State = { tasks: { entities: Record<string, { id: string; title: string }> } };
      type Store = {
        subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
        dispatch: (action: unknown) => void;
      };
      const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
        .__e2eTestHelpers;
      let state!: State;
      store.subscribe((s) => (state = s)).unsubscribe();
      const { id } = Object.values(state.tasks.entities).find((t) =>
        t.title.includes(`${caseName}-`),
      )!;
      store.dispatch({
        type: '[Task Shared] updateTask',
        task: { id, changes: taskChanges },
        meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
      });
    },
    { caseName: name, taskChanges: changes },
  );

/** Schedules the task of one case with a reminder, as the schedule dialog does. */
const scheduleWithReminder = (client: SimulatedE2EClient, name: string): Promise<void> =>
  client.page.evaluate(
    ({ caseName, dueWithTime, remindAt }) => {
      type State = { tasks: { entities: Record<string, { id: string; title: string }> } };
      type Store = {
        subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
        dispatch: (action: unknown) => void;
      };
      const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
        .__e2eTestHelpers;
      let state!: State;
      store.subscribe((s) => (state = s)).unsubscribe();
      const task = Object.values(state.tasks.entities).find((t) =>
        t.title.includes(`${caseName}-`),
      )!;
      store.dispatch({
        type: '[Task Shared] scheduleTaskWithTime',
        task,
        dueWithTime,
        remindAt,
        isMoveToBacklog: false,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: task.id,
          opType: 'UPD',
        },
      });
    },
    { caseName: name, dueWithTime: DUE_TIME, remindAt: REMIND_AT },
  );

/** The tasks of all cases by case name; the page object prefixes the stored titles. */
const readTasks = (client: SimulatedE2EClient): Promise<Record<string, TaskView>> =>
  client.page.evaluate(
    (names) => {
      type Task = Omit<TaskView, 'tags'> & { id: string; tagIds: string[] };
      type Tag = { id: string; title: string };
      type State = {
        tasks: { entities: Record<string, Task> };
        tag: { entities: Record<string, Tag> };
      };
      type Store = {
        subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
      };
      const { store } = (window as unknown as { __e2eTestHelpers: { store: Store } })
        .__e2eTestHelpers;
      const views: Record<string, TaskView> = {};
      store
        .subscribe((state) => {
          const tags = Object.values(state.tag.entities).filter((t) => t.id !== 'TODAY');
          for (const task of Object.values(state.tasks.entities)) {
            const name = names.find((n) => task.title.includes(`${n}-`));
            if (!name) continue;
            views[name] = {
              title: task.title,
              isDone: task.isDone,
              timeSpent: task.timeSpent,
              timeEstimate: task.timeEstimate,
              dueDay: task.dueDay ?? undefined,
              dueWithTime: task.dueWithTime ?? undefined,
              remindAt: task.remindAt ?? undefined,
              notes: task.notes || undefined,
              tags: tags.filter((t) => task.tagIds.includes(t.id)).map((t) => t.title),
            };
          }
        })
        .unsubscribe();
      return views;
    },
    CASES.map(({ name }) => name),
  );

test.describe('@supersync a title shortcut crossing an edit on another device', () => {
  for (const typerSyncsFirst of [true, false]) {
    for (const isTypedLast of [true, false]) {
      test(`keeps both, typed ${isTypedLast ? 'last' : 'first'} on the device that syncs ${typerSyncsFirst ? 'first' : 'last'}`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        test.setTimeout(240000);
        const clients: SimulatedE2EClient[] = [];
        const titleOf = (name: string): string => `${name}-${testRunId}`;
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
          const typer = await join('A');
          for (const testCase of CASES) {
            const { name } = testCase;
            await (REMINDER_CASES.includes(testCase)
              ? typer.workView.addTask(`${titleOf(name)} @tomorrow 10:00`, false, null)
              : typer.workView.addTask(titleOf(name)));
          }
          // creates the tag, so that typing it later only assigns it
          await typer.workView.addTask(`${titleOf('seed')} #urgent`);
          await typer.page.locator('mat-dialog-container button').last().click();
          await expect(typer.page.locator('mat-dialog-container')).toHaveCount(0);
          await typer.page.keyboard.press('Escape');
          await expect(typer.page.locator('.backdrop')).toHaveCount(0);
          await typer.sync.syncAndWait();
          const editor = await join('B');
          const start = await readTasks(editor);
          for (const { name } of REMINDER_CASES) {
            expect(start[name].remindAt).toBeDefined();
          }
          for (const client of [typer, editor]) {
            await blockBackgroundSync(client);
            await openInbox(client);
          }

          const type = async (): Promise<void> => {
            for (const { text, name } of CASES) {
              await typeIntoTitle(typer, titleOf(name), text);
            }
          };
          const edit = async (): Promise<void> => {
            for (const { other, name } of CASES) {
              if (other === 'done') {
                await rowOf(editor, titleOf(name)).locator('done-toggle').first().click();
                await expect
                  .poll(async () => (await readTasks(editor))[name].isDone)
                  .toBe(true);
              } else if (other === 'notes') {
                await updateTask(editor, name, { notes: NOTES });
              } else if (other === 'reminder') {
                await scheduleWithReminder(editor, name);
              } else if (other === 'dueTime') {
                await updateTask(editor, name, { dueWithTime: DUE_TIME, dueDay: null });
              } else {
                await recordTaskTimeDelta(editor, titleOf(name), '2026-07-13', TRACKED);
              }
            }
          };
          for (const step of isTypedLast ? [edit, type] : [type, edit]) {
            await step();
          }
          const typed = await readTasks(typer);

          const expected: Record<string, TaskView> = {};
          for (const { text, other, name } of CASES) {
            const { dueDay } = typed[name];
            const isTimeLast =
              (other === 'dueTime' || other === 'reminder') && !isTypedLast;
            const typedTime = name === PASSED_CASE.name ? PASSED_TIME : undefined;
            expected[name] = {
              title: titleOf(name),
              isDone: other === 'done',
              timeSpent: other === 'time' ? TRACKED : 0,
              timeEstimate: text.includes(EST) ? 2 * 60 * 60 * 1000 : 0,
              dueDay: isTimeLast ? undefined : dueDay,
              dueWithTime: isTimeLast ? DUE_TIME : typedTime,
              remindAt: isTimeLast && other === 'reminder' ? REMIND_AT : undefined,
              notes: other === 'notes' ? NOTES : undefined,
              tags: text.includes(TAG) ? ['urgent'] : [],
            };
            if (text === NONE) {
              expect(start[name].dueWithTime ?? start[name].dueDay).toBeDefined();
              expect(dueDay).toBeUndefined();
            } else {
              expect(dueDay === start[name].dueDay).toBe(!text.includes(DAY));
            }
          }

          const [first, second] = typerSyncsFirst ? [typer, editor] : [editor, typer];
          for (const client of [first, second, first, second, first]) {
            await client.sync.syncAndWait();
          }
          const fresh = await join('C');
          const expectBothKept = async (
            devices: Record<string, SimulatedE2EClient>,
          ): Promise<void> => {
            for (const [device, client] of Object.entries(devices)) {
              await expect
                .poll(() => readTasks(client), `device ${device}`)
                .toEqual(expected);
            }
          };
          await expectBothKept({ typer, editor, fresh });

          // a restart replays each device's own log
          for (const client of [typer, editor]) {
            await client.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
            await waitForAppReady(client.page);
          }
          await expectBothKept({ typer, editor });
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
