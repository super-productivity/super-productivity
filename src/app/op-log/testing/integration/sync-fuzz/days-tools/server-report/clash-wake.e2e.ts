/* eslint-disable no-console */
import { execFileSync } from 'node:child_process';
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
import { waitForMenuSettled } from '../../utils/waits';

// A check for real-clashes.md, not a test of the suite. Copy it to e2e/tests/sync/ as a .spec.ts.
// A device sleeps over the day change without a network. Meanwhile the other one makes the day's copy of a
// repeating task, and the person moves it to tomorrow. Then the first device wakes up, and its network comes
// back a few seconds later. Nobody presses sync. Does it make its own copy first, and is the plan gone?
// Run it against tools/field-sync/server.sh, see real-clashes.md.

const serverRows = (user: number): string[] =>
  execFileSync(
    'tools/field-sync/server.sh',
    [
      'sql',
      `SELECT right(client_id, 4) || ' ' || action_type || ' ' || coalesce(entity_id, '') || ' ' ||
              (vector_clock ->> client_id) || ' ' || received_at
       FROM operations WHERE user_id = ${user} ORDER BY server_seq`,
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');

const DAY = '2030-06-16';
const TOMORROW = '2030-06-17';
const dueOfCopy = (page: Page): Promise<string> =>
  page.evaluate((day) => {
    type Root = {
      tasks: { entities: Record<string, { id: string; dueDay?: string } | undefined> };
    };
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: {
          store: { subscribe: (n: (s: Root) => void) => { unsubscribe: () => void } };
        };
      }
    ).__e2eTestHelpers;
    let root: Root | undefined;
    store.subscribe((s) => (root = s)).unsubscribe();
    const copy = Object.values(root!.tasks.entities).find((t) =>
      t!.id.endsWith(`_${day}`),
    );
    return copy ? `${copy.dueDay}` : 'no copy';
  }, DAY);

/** The clock jumps, as after sleeping, and the window becomes active again. */
const wakeAt = async (page: Page, time: string): Promise<void> => {
  await page.clock.setSystemTime(new Date(`${DAY}T${time}:00`));
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
};

test.describe('@supersync a device wakes up after the day change', () => {
  test.describe.configure({ mode: 'parallel' });
  // `unreachable`: the browser believes that it has a network, but the server doesn't answer yet.
  for (const [kind, seconds] of [
    ['network', 0],
    ['network', 1],
    ['network', 2],
    ['network', 3],
    ['network', 5],
    ['network', 10],
    ['network', 45],
    ['unreachable', 5],
  ] as const)
    test(`${kind} after ${seconds} seconds`, async ({ browser, baseURL, testRunId }) => {
      const clients: SimulatedE2EClient[] = [];
      // Sleeping cuts the live connection to the server. Taking the network away in the browser doesn't.
      let isAsleep = false;
      const cut: (() => void)[] = [];
      try {
        const config = getSuperSyncConfig(await createTestUser(testRunId));
        const title = `Mail-${testRunId}`;
        for (const name of ['A', 'B']) {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          if (name === 'B')
            await client.page.routeWebSocket(/:1901/, (socket) => {
              if (isAsleep) return void socket.close({ code: 3001 });
              const server = socket.connectToServer();
              cut.push(() => {
                void socket.close({ code: 3001 });
                void server.close();
              });
            });
          await client.page.clock.setSystemTime(new Date('2030-06-15T15:00:00'));
          await client.page.reload();
          await client.workView.waitForTaskList();
          await client.sync.setupSuperSync(config);
          if (name === 'A') {
            await client.workView.addTask(title);
            const row = client.page.locator(`task:has-text("${title}")`).first();
            await openTaskDetailPanel(client.page, row);
            await openRecurDialog(client.page);
            await saveRecurDialog(client.page);
            await client.page.keyboard.press('Escape');
          }
          await client.sync.syncAndWait();
        }
        const [a, b] = clients;
        // The page objects switch the app's automatic sync off. This check is about nothing else.
        for (const c of clients)
          await c.page.evaluate(() => {
            const flags = globalThis as unknown as Record<string, unknown>;
            flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = false;
            flags['__SP_E2E_BLOCK_AUTO_SYNC'] = false;
            flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = false;
            flags['isSamePage'] = true;
          });
        await a.page.waitForTimeout(4000);
        // B sleeps: no network, and its clock stays on the evening before.
        isAsleep = true;
        if (kind === 'network') await b.page.context().setOffline(true);
        else
          await b.page.route(/:1901/, (route) =>
            isAsleep ? route.abort() : route.continue(),
          );
        for (const close of cut) close();

        await wakeAt(a.page, '08:00');
        await expect.poll(() => dueOfCopy(a.page), { timeout: 20_000 }).toBe(DAY);
        const id = await a.page.evaluate(
          (day) =>
            [...document.querySelectorAll('task')]
              .map((t) => t.getAttribute('data-task-id') ?? '')
              .find((x) => x.endsWith(`_${day}`)),
          DAY,
        );
        await a.page
          .locator(`task[data-task-id="${id}"]`)
          .first()
          .click({ button: 'right' });
        await waitForMenuSettled(a.page);
        await a.page
          .locator('.mat-mdc-menu-panel')
          .first()
          .getByRole('group', { name: 'Date' })
          .getByRole('button', { name: 'Tomorrow', exact: true })
          .click();
        await expect.poll(() => dueOfCopy(a.page)).toBe(TOMORROW);
        await a.page.waitForTimeout(6000);

        const log: string[] = [];
        const start = Date.now();
        b.page.on('console', (m) => {
          if (
            /addAllDueToday repeat|Downloading ops|immediate sync trigger|Upload complete|LWW resolved TASK|new ops|DAY_CHANGE/.test(
              m.text(),
            )
          )
            log.push(
              `+${((Date.now() - start) / 1000).toFixed(1)}s ${m.text().slice(0, 110)}`,
            );
        });
        const connect = async (): Promise<void> => {
          isAsleep = false;
          await b.page.context().setOffline(false);
        };
        if (!seconds) await connect();
        await wakeAt(b.page, '09:00');
        await b.page.waitForTimeout(seconds * 1000);
        if (seconds) await connect();
        await b.page.waitForTimeout(35_000);
        const [onA, onB] = await Promise.all([a, b].map((c) => dueOfCopy(c.page)));
        const user = Number(
          execFileSync(
            'tools/field-sync/server.sh',
            [
              'sql',
              `SELECT id FROM users WHERE email LIKE '%${testRunId.toLowerCase()}%' ORDER BY id DESC LIMIT 1`,
            ],
            { encoding: 'utf8' },
          ),
        );
        const rows = serverRows(user).filter((r) => r.includes(`_${DAY}`));
        console.log(
          `RESULT ${kind} after ${seconds}s: plan ${onA === TOMORROW && onB === TOMORROW ? 'kept' : 'LOST'}, on A ${onA}, on B ${onB}\n  ` +
            [...log, ...rows].join('\n  '),
        );
        for (const c of clients)
          expect(
            await c.page.evaluate(
              () => (globalThis as unknown as Record<string, unknown>)['isSamePage'],
            ),
          ).toBe(true);
      } finally {
        for (const c of clients) await closeClient(c);
      }
    });
});
