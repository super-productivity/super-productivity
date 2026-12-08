import { writeFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  dispatch,
  editListed,
  fullStateOps,
  type ListName,
  openNotes,
  pending,
  reorder,
  rows,
  seeds,
  snapshot,
  type Snapshot,
  withoutModified,
} from '../../utils/reorder-crossing';
import { waitForAppReady } from '../../utils/waits';

/**
 * #11661: two devices change the same note. B locks it and syncs; C edits its
 * content, syncs, wins the conflict (its edit is later) and uploads a
 * whole-note resolution row (`[NOTE] LWW Update`). B then reorders the notes
 * before its next sync. B's pending note order lists the note, so the row
 * crossed it, and sync stopped on every attempt
 * (SYNC_MULTI_ENTITY_UNSUPPORTED side=local actionType=[Note] Update Note
 * Order) until someone picked a whole dataset.
 *
 * Every action is real UI; only the baseline notes are seeded through the
 * store. The strict sync helper fails on the whole-dataset dialog and on any
 * error. Expected: the note change and B's order both survive on every device,
 * nothing stays pending, no full-state repair is needed, also after a restart
 * and on a fresh device.
 *
 * - `reorderer syncs last` (the report): C's row is on the server before B
 *   downloads it beside its pending order.
 * - `reorderer syncs first`: B uploads its order before C resolves; C's row
 *   then reaches B with nothing pending.
 *
 * `B edits` adds a pending content edit of the same note on B beside its
 * order, so C's row conflicts with it and the order stays out of that
 * conflict (#10420): `older` (C's row wins, the order is reissued after it)
 * and `newer` (B wins, the row is rejected and the order moves past it).
 */

/** Strict: a real successful download, then no dialog/error and nothing pending. */
const syncOutcome = async (client: SimulatedE2EClient): Promise<string> => {
  const downloaded = client.page.waitForResponse(
    (r) => r.url().includes('/api/sync/ops') && r.request().method() === 'GET',
  );
  await client.sync.clickSyncBtn();
  expect((await downloaded).ok()).toBe(true);
  let outcome = 'pending';
  await expect
    .poll(
      async () => {
        outcome = (await client.sync.conflictDialog.isVisible())
          ? 'conflict-dialog'
          : (await client.sync.hasSyncError())
            ? 'error'
            : !(await client.sync.syncSpinner.isVisible()) &&
                (await client.sync.syncConfirmedIcon.isVisible())
              ? 'in-sync'
              : 'pending';
        return outcome;
      },
      { timeout: 30000 },
    )
    .not.toBe('pending');
  return outcome;
};

interface Harness {
  clients: SimulatedE2EClient[];
  logs: string[];
}

const stopsOf = (harness: Harness): string[] =>
  harness.logs.filter((l) => l.includes('SYNC_MULTI_ENTITY_UNSUPPORTED'));

const syncStrict = async (
  client: SimulatedE2EClient,
  harness: Harness,
): Promise<void> => {
  const outcome = await syncOutcome(client);
  expect(
    outcome,
    `must sync without the safety stop: ${JSON.stringify(stopsOf(harness))}`,
  ).toBe('in-sync');
};

const shot = async (
  client: SimulatedE2EClient,
  list: ListName,
  ids: string[],
): Promise<Snapshot> => withoutModified(await snapshot(client.page, list, ids));

/** Locks a note (disables markdown parsing) through its real menu. */
const lockNote = async (page: Page, list: ListName, id: string): Promise<void> => {
  await openNotes(page, list);
  const note = page.locator(`#n-${id}`);
  await note.hover();
  await note.locator('button:has(mat-icon:has-text("more_vert"))').click();
  await page
    .locator('.mat-mdc-menu-content button:has(mat-icon:has-text("lock_open"))')
    .click();
  await expect(page.locator('.mat-mdc-menu-content')).toBeHidden();
};

type Direction = 'reorderer syncs last' | 'reorderer syncs first';
type BEdits = 'no' | 'older' | 'newer';

const cases: { list: ListName; direction: Direction; bEdits: BEdits }[] = [
  { list: 'project notes', direction: 'reorderer syncs last', bEdits: 'no' },
  { list: 'project notes', direction: 'reorderer syncs first', bEdits: 'no' },
  // Every Today and tag order writes note.todayOrder.
  { list: 'Today notes', direction: 'reorderer syncs last', bEdits: 'no' },
  { list: 'project notes', direction: 'reorderer syncs last', bEdits: 'older' },
  { list: 'project notes', direction: 'reorderer syncs last', bEdits: 'newer' },
];

test.describe('@supersync note reorder vs a note conflict (#11661)', () => {
  for (const { list, direction, bEdits } of cases) {
    test(`${list} / ${direction}${bEdits === 'no' ? '' : ` / B edits ${bEdits}`}`, async ({
      browser,
      baseURL,
      testRunId,
    }, testInfo) => {
      test.setTimeout(300000);
      const harness: Harness = { clients: [], logs: [] };
      const evidence: Record<string, unknown> = { list, direction, bEdits };
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const join = async (name: string): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
        harness.clients.push(client);
        client.page.on('console', (m) => harness.logs.push(`${name}: ${m.text()}`));
        await client.sync.setupSuperSync(config);
        await client.page.addInitScript(() => {
          const flags = window as unknown as Record<string, unknown>;
          flags.__SP_E2E_BLOCK_AUTO_SYNC = true;
          flags.__SP_E2E_BLOCK_IMMEDIATE_UPLOAD = true;
          flags.__SP_E2E_BLOCK_WS_DOWNLOAD = true;
        });
        return client;
      };
      const sync = (client: SimulatedE2EClient): Promise<void> =>
        syncStrict(client, harness);
      try {
        const ids = ['first', 'second', 'third', 'fourth'].map(
          (id) => `${id}-${testRunId}`,
        );
        const target = ids[0];
        const b = await join('B');
        await dispatch(b.page, seeds(list, ids));
        await sync(b);
        const c = await join('C');
        await sync(c);
        await sync(b);
        const before = await shot(b, list, ids);
        expect(await shot(c, list, ids)).toEqual(before);
        const fullStateBefore = new Set([
          ...fullStateOps(await rows(b.page)),
          ...fullStateOps(await rows(c.page)),
        ]);
        await b.workView.addTask(`B witness ${testRunId}`);
        await c.workView.addTask(`C witness ${testRunId}`);

        // 1. B locks the note and syncs.
        await lockNote(b.page, list, target);
        expect((await shot(b, list, ids)).entities[target]?.isLock).toBe(true);
        await sync(b);
        const valueB = `Edited on B ${testRunId}`;
        if (bEdits === 'older') {
          await reorder(b.page, list, 0);
          await editListed(b.page, list, target, valueB);
        }
        // 2. C edits the same note's content before syncing.
        const valueC = `Edited on C ${testRunId}`;
        await editListed(c.page, list, target, valueC);
        if (direction === 'reorderer syncs last') {
          // C resolves and uploads its whole-note row before B reorders.
          await sync(c);
          expect(
            (await rows(c.page)).some(
              (r) =>
                r.source === 'local' &&
                !!r.syncedAt &&
                r.op.a === '[NOTE] LWW Update' &&
                r.op.d === target,
            ),
          ).toBe(true);
        }
        // 3. B reorders the notes before syncing.
        if (bEdits !== 'older') await reorder(b.page, list, 0);
        if (bEdits === 'newer') await editListed(b.page, list, target, valueB);
        const reordered = (await shot(b, list, ids)).order;
        expect(reordered).not.toEqual(before.order);
        evidence.reordered = reordered;
        expect(pending(await rows(b.page)).length).toBe(bEdits === 'no' ? 1 : 2);

        // 4. B syncs.
        await sync(b);
        await sync(c);
        await sync(b);
        await sync(c);

        const final = await shot(b, list, ids);
        evidence.final = final;
        expect(await shot(c, list, ids)).toEqual(final);
        expect(final.order).toEqual(reordered);
        // The later content edit wins the note conflict.
        expect(final.entities[target]?.content).toBe(
          bEdits === 'newer' ? valueB : valueC,
        );
        expect(final.tasks).toEqual(
          expect.arrayContaining([
            expect.stringContaining(`B witness ${testRunId}`),
            expect.stringContaining(`C witness ${testRunId}`),
          ]),
        );
        for (const client of [b, c]) {
          const entries = await rows(client.page);
          expect(pending(entries)).toEqual([]);
          expect(fullStateOps(entries).every((id) => fullStateBefore.has(id))).toBe(true);
          await client.page.reload();
          await waitForAppReady(client.page, { ensureRoute: false });
          expect(await shot(client, list, ids)).toEqual(final);
          await sync(client);
          expect(await shot(client, list, ids)).toEqual(final);
        }
        const fresh = await join('Fresh');
        await sync(fresh);
        expect(await shot(fresh, list, ids)).toEqual(final);
      } finally {
        evidence.stops = stopsOf(harness);
        await writeFile(
          testInfo.outputPath('evidence.json'),
          JSON.stringify(evidence, null, 2),
        );
        for (const client of harness.clients) await closeClient(client);
      }
    });
  }
});
