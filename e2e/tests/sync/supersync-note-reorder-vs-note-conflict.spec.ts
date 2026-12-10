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
  renderedOrder,
  reorder,
  rows,
  seeds,
  snapshot,
  type Snapshot,
  withoutModified,
} from '../../utils/reorder-crossing';
import { waitForAppReady } from '../../utils/waits';
import { serveReleasedClientAssets } from '../../utils/released-client-assets';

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

/**
 * #11661 with an unmodified released (v19.1.0) device on the other side. B
 * (current) locks the note and syncs; the other device edits the note's content,
 * wins the conflict and uploads the whole-note row; B reorders before its next
 * sync, so the row crosses its pending order and B reissues the order from the
 * post-apply lists. The released device must consume that reissue:
 * - `released resolves`: the released device is the editor; it uploads the
 *   row itself and then receives B's reissued order;
 * - `released receives`: a current device uploads the row; the released device
 *   only receives the row and the reissued order.
 * Every device must end with B's order and the editor's content, also after a
 * reload of the released device.
 */
test.describe('@supersync released device beside a note order reissued over a note row (#11661)', () => {
  test.describe.configure({ mode: 'serial' });
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    // A free port: other released suites may serve their bundle concurrently.
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  for (const releasedResolves of [true, false]) {
    test(`project notes / reorderer syncs last / released ${releasedResolves ? 'resolves' : 'receives'}`, async ({
      browser,
      baseURL,
      testRunId,
    }, testInfo) => {
      test.setTimeout(300000);
      const list: ListName = 'project notes';
      const harness: Harness = { clients: [], logs: [] };
      const evidence: Record<string, unknown> = { releasedResolves };
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const join = async (
        name: string,
        released = false,
      ): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(
          browser,
          released ? assets.url : baseURL!,
          name,
          testRunId,
          released ? { serviceWorkers: 'block' } : {},
        );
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
        const listed = (all: string[]): string[] => all.filter((id) => ids.includes(id));
        const target = ids[0];
        const b = await join('B');
        await dispatch(b.page, seeds(list, ids));
        await sync(b);
        const released = await join('Released', true);
        const versions: (string | null)[] = [];
        released.page.on('request', (request) => {
          if (request.method() === 'GET' && request.url().includes('/api/sync/ops?'))
            versions.push(new URL(request.url()).searchParams.get('appVersion'));
        });
        await sync(released);
        const editor = releasedResolves ? released : await join('C');
        if (editor !== released) await sync(editor);
        await sync(b);
        const before = await shot(b, list, ids);
        expect(listed(await renderedOrder(released.page, list))).toEqual(before.order);
        const fullStateBefore = new Set(
          (
            await Promise.all(
              harness.clients.map(async (c) => fullStateOps(await rows(c.page))),
            )
          ).flat(),
        );

        // 1. B locks the note and syncs.
        await lockNote(b.page, list, target);
        await sync(b);
        // 2. The editor edits the same note's content, resolves and uploads its row.
        const valueC = `Edited on ${releasedResolves ? 'released' : 'C'} ${testRunId}`;
        await editListed(editor.page, list, target, valueC);
        await sync(editor);
        expect(
          (await rows(editor.page)).some(
            (r) =>
              r.source === 'local' &&
              !!r.syncedAt &&
              r.op.a === '[NOTE] LWW Update' &&
              r.op.d === target,
          ),
        ).toBe(true);
        // 3. B reorders the notes before syncing.
        await reorder(b.page, list, 0);
        const reordered = (await shot(b, list, ids)).order;
        expect(reordered).not.toEqual(before.order);
        expect(pending(await rows(b.page)).length).toBe(1);
        evidence.reordered = reordered;

        // 4. B syncs (the row crosses its order), then everyone.
        await sync(b);
        for (const client of [editor, released, b, editor, released]) await sync(client);

        const final = await shot(b, list, ids);
        evidence.final = final;
        expect(final.order).toEqual(reordered);
        expect(final.entities[target]?.content).toBe(valueC);
        if (editor !== released) expect(await shot(editor, list, ids)).toEqual(final);
        // The released device received B's reissued order and renders it,
        // with the editor's content, also after a reload.
        const receivedOrders = (await rows(released.page))
          .filter((r) => r.source === 'remote' && r.op.e === 'NOTE' && r.op.o === 'MOV')
          .map((r) => r.op.p);
        evidence.releasedReceivedOrders = receivedOrders;
        expect(receivedOrders.length).toBeGreaterThan(0);
        for (const reload of [false, true]) {
          if (reload) {
            await released.page.reload();
            await waitForAppReady(released.page, { ensureRoute: false });
            await sync(released);
          }
          expect(listed(await renderedOrder(released.page, list))).toEqual(final.order);
          await expect(released.page.locator(`#n-${target}`)).toContainText(valueC);
        }
        expect(versions).toContain('19.1.0');
        for (const client of harness.clients) {
          const entries = await rows(client.page);
          expect(pending(entries)).toEqual([]);
          expect(fullStateOps(entries).every((id) => fullStateBefore.has(id))).toBe(true);
        }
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
