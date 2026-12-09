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
  addSection,
  deleteSection,
  deleteSectionInUi,
  dispatch,
  dragTaskToSectionInUi,
  getTaskId,
  moveTask,
  readRenderedSections,
  readSections,
  readTaskTitles,
  type RenderedSections,
} from '../../utils/section-sync';
import { fullStateOps, pending, rows } from '../../utils/reorder-crossing';
import { serveReleasedClientAssets } from '../../utils/released-client-assets';
import { waitForAppReady } from '../../utils/waits';

/**
 * #11139 against an unmodified released (v19.1.0) receiver. The current device
 * moves a task S1 → S2 while another device deletes S1 or S2, and the released
 * device applies that delete before the move reaches it. The mover reissues its
 * pending move at download time with a clock that dominates the delete: a
 * placement into S2 when the source is gone, the original move when the
 * destination is gone. A released receiver skips a move concurrent with the
 * delete of one of its sections as superseded, so it must receive the reissue
 * and apply it: the task ends in S2 (source deleted) or unsectioned and still
 * present (destination deleted) on every device, also after a reload.
 *
 * The released bundle exposes no store, so it acts and is read through its
 * real UI: its section delete is the section menu's "Delete", and its state is
 * the rendered Today work view. The strict sync helper fails on the
 * whole-dataset dialog and on any sync error.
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

const setBlockFlags = (): void => {
  const flags = globalThis as typeof globalThis & Record<string, boolean>;
  flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
  flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
  flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
};

type DeletedSection = 'source section S1' | 'destination section S2';
type Deleter = 'released device deletes' | 'current device deletes';

const CASES: { deleted: DeletedSection; deleter: Deleter }[] = [
  { deleted: 'source section S1', deleter: 'released device deletes' },
  { deleted: 'destination section S2', deleter: 'released device deletes' },
  { deleted: 'source section S1', deleter: 'current device deletes' },
  { deleted: 'destination section S2', deleter: 'current device deletes' },
];

test.describe('@supersync released receiver of a cross-section move crossing a section delete (#11139)', () => {
  test.describe.configure({ mode: 'serial' });
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    // A free port: other released suites may serve their bundle concurrently.
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  for (const { deleted, deleter } of CASES) {
    test(`move S1 → S2 vs delete of the ${deleted}, ${deleter}, released applies the delete first`, async ({
      browser,
      baseURL,
      testRunId,
    }, testInfo) => {
      test.setTimeout(300000);
      const isSourceDelete = deleted === 'source section S1';
      const s1 = `s1-${testRunId}`;
      const s2 = `s2-${testRunId}`;
      const title = (name: string): string => `A-${testRunId}-${name}`;
      const names = ['Mover', 'Stay', 'Other', 'Loose'];
      const sortedTitles = names.map(title).sort();
      const readRendered = (page: Page): Promise<RenderedSections> =>
        readRenderedSections(page, sortedTitles);
      const clients: SimulatedE2EClient[] = [];
      const logs: string[] = [];
      const evidence: Record<string, unknown> = { deleted, deleter };
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const join = async (
        name: string,
        url: string,
        released = false,
      ): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(
          browser,
          url,
          name,
          testRunId,
          released ? { serviceWorkers: 'block' } : {},
        );
        clients.push(client);
        client.page.on('console', (m) => logs.push(`${name}: ${m.text()}`));
        await client.workView.waitForTaskList();
        await client.sync.setupSuperSync(config);
        await client.page.addInitScript(setBlockFlags);
        await client.page.evaluate(setBlockFlags);
        return client;
      };
      const sync = async (client: SimulatedE2EClient): Promise<void> => {
        const outcome = await syncOutcome(client);
        const stops = logs.filter((l) => l.includes('SYNC_MULTI_ENTITY_UNSUPPORTED'));
        expect(outcome, `must sync without a stop: ${JSON.stringify(stops)}`).toBe(
          'in-sync',
        );
      };
      const sectionOps = async (client: SimulatedE2EClient): Promise<unknown[]> =>
        (await rows(client.page))
          .filter((r) => r.op.e === 'SECTION')
          .map((r) => ({
            a: r.op.a,
            o: r.op.o,
            d: r.op.d,
            ds: r.op.ds,
            p: r.op.p,
            v: r.op.v,
            source: r.source,
            synced: !!r.syncedAt,
            rejected: !!r.rejectedAt,
          }));

      try {
        // Baseline: S1 = [Mover, Stay], S2 = [Other], "Loose" unsectioned.
        const mover = await join('A', baseURL!);
        const id: Record<string, string> = {};
        for (const name of names) {
          await mover.workView.addTask(name);
          id[name] = await getTaskId(mover.page, title(name));
        }
        await dispatch(mover.page, addSection(s1, 'One'));
        await dispatch(mover.page, addSection(s2, 'Two'));
        await dispatch(mover.page, moveTask(id.Mover, s1, null, null));
        await dispatch(mover.page, moveTask(id.Stay, s1, null, id.Mover));
        await dispatch(mover.page, moveTask(id.Other, s2, null, null));
        await sync(mover);

        const released = await join('Released', assets.url, true);
        const versions: (string | null)[] = [];
        released.page.on('request', (request) => {
          if (request.method() === 'GET' && request.url().includes('/api/sync/ops?'))
            versions.push(new URL(request.url()).searchParams.get('appVersion'));
        });
        await sync(released);
        const currentDeleter =
          deleter === 'current device deletes' ? await join('B', baseURL!) : null;
        if (currentDeleter) await sync(currentDeleter);

        const seeded: RenderedSections = {
          sections: {
            One: [title('Mover'), title('Stay')],
            Two: [title('Other')],
          },
          unsectioned: [title('Loose')],
        };
        expect(await readRendered(mover.page)).toEqual(seeded);
        expect(await readRendered(released.page)).toEqual(seeded);
        const fullStateBefore = new Set(
          (await Promise.all(clients.map(async (c) => fullStateOps(await rows(c.page)))))
            .flat()
            .sort(),
        );

        // The current device drags "Mover" from S1 to the top of S2 and holds it.
        await dispatch(mover.page, moveTask(id.Mover, s2, s1, null));
        expect(pending(await rows(mover.page))).toHaveLength(1);

        // Concurrently, S1 or S2 is deleted and the released device applies the
        // delete before the move reaches it.
        if (currentDeleter) {
          await dispatch(currentDeleter.page, deleteSection(isSourceDelete ? s1 : s2));
          await sync(currentDeleter);
          await sync(released);
        } else {
          await deleteSectionInUi(released.page, isSourceDelete ? 'One' : 'Two');
          expect(
            pending(await rows(released.page)).map((r) => [r.op.e, r.op.o, r.op.d]),
          ).toContainEqual(['SECTION', 'DEL', isSourceDelete ? s1 : s2]);
          await sync(released);
        }
        // Released holds the delete and not yet the move.
        const releasedAfterDelete: RenderedSections = isSourceDelete
          ? {
              sections: { Two: [title('Other')] },
              unsectioned: [title('Mover'), title('Stay'), title('Loose')],
            }
          : {
              sections: { One: [title('Mover'), title('Stay')] },
              unsectioned: [title('Other'), title('Loose')],
            };
        const afterDelete = await readRendered(released.page);
        expect(afterDelete.sections).toEqual(releasedAfterDelete.sections);
        expect([...afterDelete.unsectioned].sort()).toEqual(
          [...releasedAfterDelete.unsectioned].sort(),
        );

        // The mover downloads the delete, reissues its move and uploads it.
        await sync(mover);
        expect(pending(await rows(mover.page))).toEqual([]);
        await sync(released);
        if (currentDeleter) await sync(currentDeleter);
        await sync(mover);
        await sync(released);
        evidence.moverSectionOps = await sectionOps(mover);
        evidence.releasedSectionOps = await sectionOps(released);

        // The deleted section stays deleted; "Mover" is in S2 if S2 survived,
        // otherwise unsectioned like the deleted section's other tasks.
        const expectedStore = isSourceDelete
          ? {
              [s1]: null,
              [s2]: {
                title: 'Two',
                isExpanded: true,
                tasks: [title('Mover'), title('Other')],
              },
            }
          : {
              [s1]: { title: 'One', isExpanded: true, tasks: [title('Stay')] },
              [s2]: null,
            };
        const expectedSections: Record<string, string[]> = isSourceDelete
          ? { Two: [title('Mover'), title('Other')] }
          : { One: [title('Stay')] };
        const currentClients = clients.filter((c) => c !== released);
        for (const client of currentClients) {
          expect(await readSections(client.page, [s1, s2])).toEqual(expectedStore);
          expect(await readTaskTitles(client.page)).toEqual(sortedTitles);
        }
        const rendered = await readRendered(mover.page);
        expect(rendered.sections).toEqual(expectedSections);
        expect(
          [...rendered.unsectioned, ...Object.values(rendered.sections).flat()].sort(),
        ).toEqual(sortedTitles);
        evidence.rendered = rendered;
        evidence.releasedRendered = await readRendered(released.page);
        // Every device renders the same sections and unsectioned order,
        // including the released one: no task stays behind or is lost there.
        expect(evidence.releasedRendered).toEqual(rendered);
        for (const client of currentClients) {
          expect(await readRendered(client.page)).toEqual(rendered);
        }

        for (const client of clients) {
          const entries = await rows(client.page);
          expect(pending(entries)).toEqual([]);
          expect(fullStateOps(entries).every((op) => fullStateBefore.has(op))).toBe(true);
        }

        // Persisted, not only in memory, and a further sync changes nothing.
        for (const client of clients) {
          await client.page.reload();
          await waitForAppReady(client.page, { ensureRoute: false });
          expect(await readRendered(client.page)).toEqual(rendered);
          await sync(client);
          expect(await readRendered(client.page)).toEqual(rendered);
        }
        for (const client of currentClients) {
          expect(await readSections(client.page, [s1, s2])).toEqual(expectedStore);
        }

        // A fresh current device replays the server history to the same state.
        const fresh = await join('Fresh', baseURL!);
        await sync(fresh);
        expect(await readSections(fresh.page, [s1, s2])).toEqual(expectedStore);
        expect(await readRendered(fresh.page)).toEqual(rendered);
        expect(versions).toContain('19.1.0');
      } finally {
        evidence.stops = logs.filter((l) => l.includes('SYNC_MULTI_ENTITY_UNSUPPORTED'));
        evidence.skips = logs.filter((l) => l.includes('Skipping CONCURRENT remote op'));
        await writeFile(
          testInfo.outputPath('evidence.json'),
          JSON.stringify(evidence, null, 2),
        );
        for (const client of clients) await closeClient(client);
      }
    });
  }
});

/**
 * #11139 with the released (v19.1.0) device as the mover: it drags "Mover"
 * from S1 to S2 in its real UI and holds the move while the current device
 * deletes S1 or S2.
 *
 * - `released mover syncs first`: the current deleter receives the released
 *   original move beside its pending delete, applies both (the move's reducer
 *   skips a missing section), and the delete wins on both devices: "Mover" ends
 *   in S2 (where the released drag dropped it) when S1 was deleted, unsectioned
 *   and still present when S2 was deleted, also after a reload and on a fresh
 *   device.
 * - `deleter syncs first`: v19.1.0 has the multi-entity safety stop, so the
 *   released device stops on the delete beside its pending move
 *   (SYNC_MULTI_ENTITY_UNSUPPORTED, the known gap in
 *   section-conflict-replay.md): it keeps the move pending and applies nothing,
 *   and the current deleter keeps every task. Its move never uploads, so it
 *   cannot reach the deleter with a clock concurrent to the delete (SuperSync
 *   would reject that upload anyway).
 */
test.describe('@supersync released mover of a cross-section move crossing a section delete (#11139)', () => {
  test.describe.configure({ mode: 'serial' });
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  const deletedSections: DeletedSection[] = [
    'source section S1',
    'destination section S2',
  ];
  const orders = ['released mover syncs first', 'deleter syncs first'] as const;
  for (const [deleted, order] of deletedSections.flatMap((d) =>
    orders.map((o) => [d, o] as const),
  )) {
    test(`released moves S1 → S2 vs current delete of the ${deleted}, ${order}`, async ({
      browser,
      baseURL,
      testRunId,
    }, testInfo) => {
      test.setTimeout(300000);
      const isSourceDelete = deleted === 'source section S1';
      const s1 = `s1-${testRunId}`;
      const s2 = `s2-${testRunId}`;
      // Tasks are added on the current device, whose client name prefixes them.
      const title = (name: string): string => `Current-${testRunId}-${name}`;
      const names = ['Mover', 'Stay', 'Other', 'Loose'];
      const sortedTitles = names.map(title).sort();
      const readRendered = (page: Page): Promise<RenderedSections> =>
        readRenderedSections(page, sortedTitles);
      const clients: { name: string; client: SimulatedE2EClient }[] = [];
      const logs: string[] = [];
      const outcomes: string[] = [];
      const evidence: Record<string, unknown> = { deleted, order, outcomes };
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const join = async (
        name: string,
        url: string,
        released = false,
      ): Promise<SimulatedE2EClient> => {
        const client = await createSimulatedClient(
          browser,
          url,
          name,
          testRunId,
          released ? { serviceWorkers: 'block' } : {},
        );
        clients.push({ name, client });
        client.page.on('console', (m) => logs.push(`${name}: ${m.text()}`));
        await client.workView.waitForTaskList();
        await client.sync.setupSuperSync(config);
        await client.page.addInitScript(setBlockFlags);
        await client.page.evaluate(setBlockFlags);
        return client;
      };
      const stops = (): string[] =>
        logs.filter((l) => l.includes('SYNC_MULTI_ENTITY_UNSUPPORTED'));
      const sync = async (name: string, client: SimulatedE2EClient): Promise<void> => {
        const outcome = await syncOutcome(client);
        outcomes.push(`${name}: ${outcome}`);
        expect(
          outcome,
          `${name} must sync without a stop: ${JSON.stringify(stops())}`,
        ).toBe('in-sync');
      };
      const sectionOps = async (client: SimulatedE2EClient): Promise<unknown[]> =>
        (await rows(client.page))
          .filter((r) => r.op.e === 'SECTION')
          .map((r) => ({
            a: r.op.a,
            o: r.op.o,
            d: r.op.d,
            ds: r.op.ds,
            p: r.op.p,
            v: r.op.v,
            source: r.source,
            synced: !!r.syncedAt,
            rejected: !!r.rejectedAt,
          }));

      try {
        // Baseline: S1 = [Mover, Stay], S2 = [Other], "Loose" unsectioned.
        const deleter = await join('Current', baseURL!);
        const id: Record<string, string> = {};
        for (const name of names) {
          await deleter.workView.addTask(name);
          id[name] = await getTaskId(deleter.page, title(name));
        }
        await dispatch(deleter.page, addSection(s1, 'One'));
        await dispatch(deleter.page, addSection(s2, 'Two'));
        await dispatch(deleter.page, moveTask(id.Mover, s1, null, null));
        await dispatch(deleter.page, moveTask(id.Stay, s1, null, id.Mover));
        await dispatch(deleter.page, moveTask(id.Other, s2, null, null));
        await sync('Current', deleter);
        const released = await join('Released', assets.url, true);
        const versions: (string | null)[] = [];
        released.page.on('request', (request) => {
          if (request.method() === 'GET' && request.url().includes('/api/sync/ops?'))
            versions.push(new URL(request.url()).searchParams.get('appVersion'));
        });
        await sync('Released', released);
        const seeded: RenderedSections = {
          sections: { One: [title('Mover'), title('Stay')], Two: [title('Other')] },
          unsectioned: [title('Loose')],
        };
        expect(await readRendered(deleter.page)).toEqual(seeded);
        expect(await readRendered(released.page)).toEqual(seeded);
        const fullStateBefore = new Set(
          (
            await Promise.all(
              clients.map(async ({ client }) => fullStateOps(await rows(client.page))),
            )
          ).flat(),
        );

        // The released device drags "Mover" from S1 into S2 and holds the move.
        await dragTaskToSectionInUi(released.page, title('Mover'), 'Two');
        const dragged = await readRendered(released.page);
        evidence.releasedAfterDrag = dragged;
        expect(dragged.sections.One).toEqual([title('Stay')]);
        const droppedOrder = dragged.sections.Two;
        expect([...droppedOrder].sort()).toEqual([title('Mover'), title('Other')].sort());
        const releasedPending = pending(await rows(released.page)).filter(
          (r) => r.op.e === 'SECTION',
        );
        evidence.releasedPendingMove = releasedPending.map((r) => r.op);
        expect(releasedPending).toHaveLength(1);
        expect([...(releasedPending[0].op.ds ?? [])].sort()).toEqual([s1, s2].sort());

        // The current device deletes S1 or S2.
        await dispatch(deleter.page, deleteSection(isSourceDelete ? s1 : s2));
        if (order === 'deleter syncs first') {
          await sync('Current', deleter);
          // The released mover downloads the delete beside its pending move.
          const outcome = await syncOutcome(released);
          outcomes.push(`Released: ${outcome}`);
          evidence.releasedAfterStop = await readRendered(released.page);
          // v19.1.0 stops on the crossing. A manual sync offers its
          // whole-dataset dialog for it (sync-wrapper.service.ts
          // _handleDataConflict); the error status is set just before.
          expect(['error', 'conflict-dialog']).toContain(outcome);
          expect(stops().join('\n')).toContain(
            'SYNC_MULTI_ENTITY_UNSUPPORTED side=local actionType=[Section] Add Task to Section',
          );
          // It keeps its move pending and applies nothing of the download.
          expect(evidence.releasedAfterStop).toEqual(dragged);
          const stillPending = pending(await rows(released.page)).filter(
            (r) => r.op.e === 'SECTION',
          );
          expect(stillPending.map((r) => r.op.id)).toEqual(
            releasedPending.map((r) => r.op.id),
          );
          // The current deleter loses nothing: the section stays deleted and
          // every task is there.
          await sync('Current', deleter);
          expect(await readSections(deleter.page, [s1, s2])).toEqual(
            isSourceDelete
              ? {
                  [s1]: null,
                  [s2]: { title: 'Two', isExpanded: true, tasks: [title('Other')] },
                }
              : {
                  [s1]: {
                    title: 'One',
                    isExpanded: true,
                    tasks: [title('Mover'), title('Stay')],
                  },
                  [s2]: null,
                },
          );
          expect(await readTaskTitles(deleter.page)).toEqual(sortedTitles);
          expect(pending(await rows(deleter.page))).toEqual([]);
          expect(versions).toContain('19.1.0');
          return;
        }
        // The released mover uploads its original move first; the current
        // deleter receives it beside its pending delete.
        await sync('Released', released);
        await sync('Current', deleter);
        await sync('Released', released);
        await sync('Current', deleter);
        await sync('Released', released);

        const expectedStore = isSourceDelete
          ? {
              [s1]: null,
              [s2]: { title: 'Two', isExpanded: true, tasks: droppedOrder },
            }
          : {
              [s1]: { title: 'One', isExpanded: true, tasks: [title('Stay')] },
              [s2]: null,
            };
        const rendered = await readRendered(deleter.page);
        evidence.rendered = rendered;
        evidence.releasedRendered = await readRendered(released.page);
        expect(await readSections(deleter.page, [s1, s2])).toEqual(expectedStore);
        expect(await readTaskTitles(deleter.page)).toEqual(sortedTitles);
        expect(rendered.sections).toEqual(
          isSourceDelete ? { Two: droppedOrder } : { One: [title('Stay')] },
        );
        expect(
          [...rendered.unsectioned, ...Object.values(rendered.sections).flat()].sort(),
        ).toEqual(sortedTitles);
        // The released device renders the same: no task stays behind or is lost.
        expect(evidence.releasedRendered).toEqual(rendered);
        for (const { client } of clients) {
          const entries = await rows(client.page);
          expect(pending(entries)).toEqual([]);
          expect(fullStateOps(entries).every((op) => fullStateBefore.has(op))).toBe(true);
        }

        // Persisted, not only in memory, and a further sync changes nothing.
        for (const { name, client } of clients) {
          await client.page.reload();
          await waitForAppReady(client.page, { ensureRoute: false });
          expect(await readRendered(client.page)).toEqual(rendered);
          await sync(name, client);
          expect(await readRendered(client.page)).toEqual(rendered);
        }
        expect(await readSections(deleter.page, [s1, s2])).toEqual(expectedStore);

        // A fresh current device replays the server history to the same state.
        const fresh = await join('Fresh', baseURL!);
        await sync('Fresh', fresh);
        expect(await readSections(fresh.page, [s1, s2])).toEqual(expectedStore);
        expect(await readRendered(fresh.page)).toEqual(rendered);
        expect(versions).toContain('19.1.0');
      } finally {
        evidence.stops = stops();
        evidence.skips = logs.filter((l) => l.includes('Skipping CONCURRENT remote op'));
        const finalStates: Record<string, unknown> = {};
        for (const { name, client } of clients) {
          finalStates[name] = {
            rendered: await readRendered(client.page).catch((e: Error) => e.message),
            sectionOps: await sectionOps(client).catch((e: Error) => e.message),
          };
        }
        evidence.finalStates = finalStates;
        await writeFile(
          testInfo.outputPath('evidence.json'),
          JSON.stringify(evidence, null, 2),
        );
        for (const { client } of clients) await closeClient(client);
      }
    });
  }
});
