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

// A check for real-clashes.md, not a test of the suite. Copy it to e2e/tests/sync/ as a .spec.ts.
// Two running apps cross midnight, and nobody touches them. What does the server get?
// Run it against tools/field-sync/server.sh, see real-clashes.md.

const serverRows = (): string[] =>
  execFileSync(
    'tools/field-sync/server.sh',
    [
      'sql',
      `SELECT right(client_id, 4) || ' ' || action_type || ' ' || coalesce(entity_id, '') || ' ' ||
              (vector_clock ->> client_id) || ' ' || received_at
       FROM operations WHERE user_id = (SELECT max(user_id) FROM operations) ORDER BY server_seq`,
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n');

const copies = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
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
    return Object.values(root!.tasks.entities)
      .filter((t) => t!.id.startsWith('rpt_') && t!.dueDay === '2030-06-16')
      .map((t) => t!.id.slice(-10))
      .sort();
  });

test.describe('@supersync two apps cross midnight', () => {
  for (const lateBy of [0, 1, 6])
    test(`B is ${lateBy} seconds late`, async ({ browser, baseURL, testRunId }) => {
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
          if (name === 'A')
            for (const title of [`Mail-${testRunId}`, `Plants-${testRunId}`]) {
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
        await a.page.waitForTimeout(5000);
        const before = serverRows().length;
        await Promise.all([
          a.page.clock.setSystemTime(new Date('2030-06-15T23:59:55')),
          b.page.clock.setSystemTime(
            new Date(new Date('2030-06-15T23:59:55').getTime() - lateBy * 1000),
          ),
        ]);
        await a.page.waitForTimeout(20_000 + lateBy * 1000);
        const rows = serverRows().slice(before);
        const start = Number(rows[0]?.split(' ').pop());
        console.log(
          `B late by ${lateBy}s\n` +
            rows
              .map((r) => r.replace(/\d+$/, (at) => `+${(Number(at) - start) / 1000}s`))
              .join('\n') +
            `\nA has ${(await copies(a.page)).join(' ')}, B has ${(await copies(b.page)).join(' ')}`,
        );
        expect(await copies(a.page)).toEqual(await copies(b.page));
      } finally {
        for (const c of clients) await closeClient(c);
      }
    });
});
