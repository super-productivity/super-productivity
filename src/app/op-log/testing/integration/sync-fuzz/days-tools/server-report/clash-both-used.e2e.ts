/* eslint-disable no-console */
import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { openRecurDialog, saveRecurDialog } from '../../utils/recurring-task-helpers';
import { openTaskDetailPanel } from '../../utils/schedule-task-helper';

// A check for real-clashes.md, not a test of the suite. Copy it to e2e/tests/sync/ as a .spec.ts.
// Two running apps have made the same day's copy of a repeating task without knowing of each
// other. The person tracks time on A's or finishes it, then writes a note on B's, and both sync.
// The changes go through the same actions as the app's own, because it's the sync that matters.

const DAY = '2030-06-16';
interface Copy {
  id: string;
  dueDay?: string;
  isDone: boolean;
  timeSpent: number;
  notes?: string;
}
const withStore = (page: Page, act: Record<string, unknown>[]): Promise<Copy> =>
  page.evaluate(
    ({ actions, day }) => {
      type Root = { tasks: { entities: Record<string, Copy | undefined> } };
      const { store } = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              dispatch: (a: unknown) => void;
              subscribe: (n: (s: Root) => void) => { unsubscribe: () => void };
            };
          };
        }
      ).__e2eTestHelpers;
      const copy = (): Copy => {
        let root: Root | undefined;
        store.subscribe((s) => (root = s)).unsubscribe();
        const t = Object.values(root!.tasks.entities).find((x) =>
          x!.id.endsWith(`_${day}`),
        )!;
        return {
          id: t.id,
          dueDay: t.dueDay,
          isDone: t.isDone,
          timeSpent: t.timeSpent,
          notes: t.notes,
        };
      };
      const { id } = copy();
      let root: Root | undefined;
      store.subscribe((s) => (root = s)).unsubscribe();
      for (const a of actions)
        store.dispatch(
          JSON.parse(
            JSON.stringify(a)
              .replaceAll('"$TASK"', JSON.stringify(root!.tasks.entities[id]))
              .replaceAll('$ID', id),
          ),
        );
      return copy();
    },
    { actions: act, day: DAY },
  );
const meta = { isPersistent: true, entityType: 'TASK', entityId: '$ID', opType: 'UPD' };
const update = (changes: Record<string, unknown>): Record<string, unknown> => ({
  type: '[Task Shared] updateTask',
  task: { id: '$ID', changes },
  meta,
});
const FIRST: Record<string, Record<string, unknown>[]> = {
  finishes: [update({ isDone: true, doneOn: 1907827200000 })],
  tracks: [
    {
      type: '[TimeTracking] Add time spent',
      task: '$TASK',
      date: DAY,
      duration: 600000,
      isFromTrackingReminder: false,
    },
    {
      type: '[TimeTracking] Sync time spent',
      taskId: '$ID',
      date: DAY,
      duration: 600000,
      meta,
    },
  ],
};

test.describe('@supersync the same copy used on two devices', () => {
  test.describe.configure({ mode: 'parallel' });
  for (const first of Object.keys(FIRST))
    test(`A ${first}, B writes a note`, async ({ browser, baseURL, testRunId }) => {
      const clients: SimulatedE2EClient[] = [];
      try {
        const config = getSuperSyncConfig(await createTestUser(testRunId));
        for (const name of ['A', 'B']) {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          await client.page.clock.setSystemTime(new Date('2030-06-15T15:00:00'));
          await client.page.reload();
          await client.workView.waitForTaskList();
          await client.sync.setupSuperSync(config);
          if (name === 'A') {
            await client.workView.addTask(`Mail-${testRunId}`);
            const row = client.page.locator(`task:has-text("Mail-${testRunId}")`).first();
            await openTaskDetailPanel(client.page, row);
            await openRecurDialog(client.page);
            await saveRecurDialog(client.page);
            await client.page.keyboard.press('Escape');
          }
          await client.sync.syncAndWait();
        }
        // Automatic sync stays off, as set by the page objects: neither knows of the other's copy.
        const [a, b] = clients;
        const goTo = async (page: Page, time: string): Promise<void> => {
          await page.clock.setSystemTime(new Date(`${DAY}T${time}:00`));
          await page.evaluate(() => window.dispatchEvent(new Event('focus')));
          await page.waitForTimeout(8000);
        };
        await goTo(a.page, '08:00');
        const before = await withStore(a.page, FIRST[first]);
        expect(before.isDone || before.timeSpent === 600000).toBe(true);
        await goTo(b.page, '09:00');
        await withStore(b.page, [update({ notes: 'written on B' })]);
        for (const c of [a, b, a, b]) await c.sync.syncAndWait();
        const [onA, onB] = await Promise.all([a, b].map((c) => withStore(c.page, [])));
        console.log(
          `RESULT A ${first}, B writes a note\n  A before: ${JSON.stringify(before)}\n  on A: ${JSON.stringify(onA)}\n  on B: ${JSON.stringify(onB)}`,
        );
        expect(onA).toEqual(onB);
      } finally {
        for (const c of clients) await closeClient(c);
      }
    });
});
