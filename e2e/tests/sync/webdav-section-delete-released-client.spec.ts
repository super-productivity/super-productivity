import { writeFile } from 'node:fs/promises';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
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
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
  type WebDavConfig,
} from '../../utils/sync-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * #11139 on a file-based provider, against an unmodified released (v19.1.0)
 * receiver. A file-based provider never rejects an upload, so a move uploaded
 * with its original clock reaches a device that already applied the delete of
 * one of its sections, and released clients skip such a move as superseded
 * (the moved task would stay behind there). The current mover therefore
 * reissues its pending move at download time with a clock that dominates the
 * delete; the released receiver must apply that reissue and render the same
 * sections as every current device: the task in S2 when S1 was deleted,
 * unsectioned and still present when S2 was deleted, also after a reload.
 *
 * The released bundle exposes no store, so it acts and is read through its
 * real UI (section menu "Delete", rendered Today work view).
 */
interface Client {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

/**
 * Opens the released bundle like setupSyncClient does, but with its service
 * worker blocked (it would prefetch the whole bundle while the app starts), as
 * the SuperSync released suites do. Its first-sync confirmation is accepted.
 */
const openReleased = async (
  browser: Browser,
  url: string,
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    baseURL: url,
    userAgent: 'PLAYWRIGHT WEBDAV-SYNC-CLIENT',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('SUP_ONBOARDING_PRESET_DONE', 'true');
    localStorage.setItem('SUP_ONBOARDING_HINTS_DONE', 'true');
    localStorage.setItem('SUP_IS_SHOW_TOUR', 'true');
    localStorage.setItem('SUP_EXAMPLE_TASKS_CREATED', 'true');
  });
  page.on('dialog', async (dialog) => {
    if (dialog.type() === 'confirm') await dialog.accept();
    else if (dialog.type() !== 'beforeunload') await dialog.dismiss();
  });
  await page.goto('/');
  await waitForAppReady(page);
  return { context, page };
};

/**
 * The current E2E build is a non-production build (it exposes the store), and
 * non-production builds sync into a `DEV` subfolder of the configured path
 * (sync-providers.factory.ts). The released production bundle syncs into the
 * path itself, so it gets that subfolder to share the current devices' data.
 */
const releasedConfig = (config: WebDavConfig): WebDavConfig => ({
  ...config,
  syncFolderPath: `${config.syncFolderPath}/DEV`,
});

type DeletedSection = 'source section S1' | 'destination section S2';
type Deleter = 'released device deletes' | 'current device deletes';

const CASES: { deleted: DeletedSection; deleter: Deleter }[] = [
  { deleted: 'source section S1', deleter: 'released device deletes' },
  { deleted: 'destination section S2', deleter: 'released device deletes' },
  { deleted: 'source section S1', deleter: 'current device deletes' },
  { deleted: 'destination section S2', deleter: 'current device deletes' },
];

test.describe('@webdav released receiver of a cross-section move crossing a section delete (#11139)', () => {
  test.describe.configure({ mode: 'serial' });
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  for (const { deleted, deleter } of CASES) {
    test(`move S1 → S2 vs delete of the ${deleted}, ${deleter}, released applies the delete first`, async ({
      browser,
      baseURL,
      request,
      webdavServerUp,
    }, testInfo) => {
      void webdavServerUp;
      test.setTimeout(300000);
      const isSourceDelete = deleted === 'source section S1';
      const contexts: BrowserContext[] = [];
      const folder = generateSyncFolderName('e2e-section-delete-released');
      await createSyncFolder(request, folder);
      const config: WebDavConfig = {
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${folder}`,
      };
      const join = async (url: string): Promise<Client> => {
        const { context, page } =
          url === assets.url
            ? await openReleased(browser, url)
            : await setupSyncClient(browser, url);
        contexts.push(context);
        const client = { page, sync: new SyncPage(page), work: new WorkViewPage(page) };
        await client.work.waitForTaskList();
        await client.sync.setupWebdavSync(
          url === assets.url ? releasedConfig(config) : config,
        );
        expect(await waitForSyncComplete(page, client.sync)).toBe('success');
        // From here on every sync is an explicit click, also after a reload.
        const block = (): void => {
          (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC = true;
        };
        await page.addInitScript(block);
        await page.evaluate(block);
        return client;
      };
      const sync = async (client: Client): Promise<void> => {
        await client.sync.triggerSync();
        expect(await waitForSyncComplete(client.page, client.sync)).toBe('success');
      };

      try {
        const suffix = testInfo.testId;
        const s1 = `s1-${suffix}`;
        const s2 = `s2-${suffix}`;
        const title = (name: string): string => `${name}-${suffix}`;
        const names = ['Mover', 'Stay', 'Other', 'Loose'];
        const sortedTitles = names.map(title).sort();
        const readRendered = (page: Page): Promise<RenderedSections> =>
          readRenderedSections(page, sortedTitles);

        // Baseline: S1 = [Mover, Stay], S2 = [Other], "Loose" unsectioned.
        const mover = await join(baseURL!);
        const id: Record<string, string> = {};
        for (const name of names) {
          await mover.work.addTask(title(name));
          id[name] = await getTaskId(mover.page, title(name));
        }
        await dispatch(mover.page, addSection(s1, 'One'));
        await dispatch(mover.page, addSection(s2, 'Two'));
        await dispatch(mover.page, moveTask(id.Mover, s1, null, null));
        await dispatch(mover.page, moveTask(id.Stay, s1, null, id.Mover));
        await dispatch(mover.page, moveTask(id.Other, s2, null, null));
        await sync(mover);
        const released = await join(assets.url);
        // The production bundle exposes no store: this is the released build.
        expect(
          await released.page.evaluate(
            () => '__e2eTestHelpers' in (window as unknown as Record<string, unknown>),
          ),
        ).toBe(false);
        const currentDeleter =
          deleter === 'current device deletes' ? await join(baseURL!) : null;
        const all = [mover, released, ...(currentDeleter ? [currentDeleter] : [])];
        const current = all.filter((c) => c !== released);

        const seeded: RenderedSections = {
          sections: { One: [title('Mover'), title('Stay')], Two: [title('Other')] },
          unsectioned: [title('Loose')],
        };
        for (const client of all) expect(await readRendered(client.page)).toEqual(seeded);
        const fullStateBefore = new Set(
          (
            await Promise.all(all.map(async (c) => fullStateOps(await rows(c.page))))
          ).flat(),
        );

        // The current device drags "Mover" from S1 to the top of S2 and holds it.
        await dispatch(mover.page, moveTask(id.Mover, s2, s1, null));
        // 'S5' is the compact code of '[Section] Add Task to Section'.
        await expect
          .poll(async () =>
            pending(await rows(mover.page)).filter((r) => r.op.a === 'S5'),
          )
          .toHaveLength(1);
        const localMove = pending(await rows(mover.page)).find(
          (r) => r.op.a === 'S5',
        )!.op;

        // Concurrently, S1 or S2 is deleted and the released device applies the
        // delete before the move reaches it.
        if (currentDeleter) {
          await dispatch(currentDeleter.page, deleteSection(isSourceDelete ? s1 : s2));
          await sync(currentDeleter);
          await sync(released);
        } else {
          await deleteSectionInUi(released.page, isSourceDelete ? 'One' : 'Two');
          await sync(released);
        }
        const afterDelete = await readRendered(released.page);
        expect(afterDelete.sections).toEqual(
          isSourceDelete
            ? { Two: [title('Other')] }
            : { One: [title('Mover'), title('Stay')] },
        );

        // The mover downloads the delete and reissues its move: the stale
        // original never uploads. Soft: without the reissue the test goes on to
        // show what the released receiver does with the original.
        await sync(mover);
        expect
          .soft(
            (await rows(mover.page)).find((r) => r.op.id === localMove.id)?.rejectedAt,
          )
          .toBeDefined();
        await sync(released);
        if (currentDeleter) await sync(currentDeleter);
        await sync(mover);
        await sync(released);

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
        for (const client of current) {
          expect(await readSections(client.page, [s1, s2])).toEqual(expectedStore);
          expect(await readTaskTitles(client.page)).toEqual(sortedTitles);
        }
        const rendered = await readRendered(mover.page);
        expect(rendered.sections).toEqual(
          isSourceDelete
            ? { Two: [title('Mover'), title('Other')] }
            : { One: [title('Stay')] },
        );
        expect(
          [...rendered.unsectioned, ...Object.values(rendered.sections).flat()].sort(),
        ).toEqual(sortedTitles);
        // Every device renders the same, the released one included.
        for (const client of all)
          expect(await readRendered(client.page)).toEqual(rendered);
        for (const client of all) {
          const entries = await rows(client.page);
          expect(pending(entries)).toEqual([]);
          expect(fullStateOps(entries).every((op) => fullStateBefore.has(op))).toBe(true);
        }

        // Persisted, not only in memory, and a further sync changes nothing.
        for (const client of all) {
          await client.page.reload();
          await waitForAppReady(client.page, { ensureRoute: false });
          expect(await readRendered(client.page)).toEqual(rendered);
          await sync(client);
          expect(await readRendered(client.page)).toEqual(rendered);
        }

        // A fresh current device replays the remote history to the same state.
        const fresh = await join(baseURL!);
        expect(await readSections(fresh.page, [s1, s2])).toEqual(expectedStore);
        expect(await readRendered(fresh.page)).toEqual(rendered);
      } finally {
        await closeContextsSafely(...contexts);
      }
    });
  }
});

/**
 * #11139 with the released (v19.1.0) device as the mover on a file-based
 * provider: it drags "Mover" from S1 to S2 in its real UI and holds the move
 * while the current device deletes S1 or S2.
 *
 * - `released mover syncs first`: the current deleter receives the released
 *   original move beside its pending delete and applies both; the delete wins
 *   on both devices: "Mover" ends in S2 (where the released drag dropped it)
 *   when S1 was deleted, unsectioned and still present when S2 was deleted,
 *   also after a reload and on a fresh device.
 * - `deleter syncs first`: v19.1.0 has the multi-entity safety stop, so the
 *   released device stops on the delete beside its pending move (the known gap
 *   in section-conflict-replay.md): it keeps the move pending and applies
 *   nothing, and the current deleter keeps every task. Its move never uploads,
 *   so it never reaches the deleter with a clock concurrent to the delete.
 */
test.describe('@webdav released mover of a cross-section move crossing a section delete (#11139)', () => {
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
      request,
      webdavServerUp,
    }, testInfo) => {
      void webdavServerUp;
      test.setTimeout(300000);
      const isSourceDelete = deleted === 'source section S1';
      const contexts: BrowserContext[] = [];
      const clients: { name: string; client: Client }[] = [];
      const outcomes: string[] = [];
      const logs: string[] = [];
      const evidence: Record<string, unknown> = { deleted, order, outcomes };
      const folder = generateSyncFolderName('e2e-section-released-mover');
      await createSyncFolder(request, folder);
      const config: WebDavConfig = {
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${folder}`,
      };
      const join = async (name: string, url: string): Promise<Client> => {
        const { context, page } =
          url === assets.url
            ? await openReleased(browser, url)
            : await setupSyncClient(browser, url);
        contexts.push(context);
        const client = { page, sync: new SyncPage(page), work: new WorkViewPage(page) };
        clients.push({ name, client });
        page.on('console', (m) => logs.push(`${name}: ${m.text()}`));
        await client.work.waitForTaskList();
        await client.sync.setupWebdavSync(
          url === assets.url ? releasedConfig(config) : config,
        );
        expect(await waitForSyncComplete(page, client.sync)).toBe('success');
        const block = (): void => {
          (window as unknown as Record<string, unknown>).__SP_E2E_BLOCK_AUTO_SYNC = true;
        };
        await page.addInitScript(block);
        await page.evaluate(block);
        return client;
      };
      const sync = async (name: string, client: Client): Promise<void> => {
        await client.sync.triggerSync();
        const outcome = await waitForSyncComplete(client.page, client.sync);
        outcomes.push(`${name}: ${outcome}`);
        expect(outcome, `${name} sync outcome`).toBe('success');
      };
      const suffix = testInfo.testId;
      const title = (name: string): string => `${name}-${suffix}`;
      const names = ['Mover', 'Stay', 'Other', 'Loose'];
      const sortedTitles = names.map(title).sort();
      const readRendered = (page: Page): Promise<RenderedSections> =>
        readRenderedSections(page, sortedTitles);

      try {
        const s1 = `s1-${suffix}`;
        const s2 = `s2-${suffix}`;
        // Baseline: S1 = [Mover, Stay], S2 = [Other], "Loose" unsectioned.
        const deleter = await join('Current', baseURL!);
        const id: Record<string, string> = {};
        for (const name of names) {
          await deleter.work.addTask(title(name));
          id[name] = await getTaskId(deleter.page, title(name));
        }
        await dispatch(deleter.page, addSection(s1, 'One'));
        await dispatch(deleter.page, addSection(s2, 'Two'));
        await dispatch(deleter.page, moveTask(id.Mover, s1, null, null));
        await dispatch(deleter.page, moveTask(id.Stay, s1, null, id.Mover));
        await dispatch(deleter.page, moveTask(id.Other, s2, null, null));
        await sync('Current', deleter);
        const released = await join('Released', assets.url);
        expect(
          await released.page.evaluate(
            () => '__e2eTestHelpers' in (window as unknown as Record<string, unknown>),
          ),
        ).toBe(false);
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
          await released.sync.triggerSync();
          const stopped = await waitForSyncComplete(released.page, released.sync).then(
            (outcome) => `outcome ${outcome}`,
            (e: Error) => e.message,
          );
          outcomes.push(`Released: ${stopped}`);
          // v19.1.0 stops on the crossing: error status, then on a manual sync
          // its whole-dataset dialog (sync-wrapper.service.ts _handleDataConflict).
          expect(stopped).toMatch(
            /sync error icon is visible|whole-dataset conflict dialog/,
          );
          expect(logs.join('\n')).toContain(
            'SYNC_MULTI_ENTITY_UNSUPPORTED side=local actionType=[Section] Add Task to Section',
          );
          // It keeps its move pending and applies nothing of the download.
          evidence.releasedAfterStop = await readRendered(released.page);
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

        // A fresh current device replays the remote history to the same state.
        const fresh = await join('Fresh', baseURL!);
        expect(await readSections(fresh.page, [s1, s2])).toEqual(expectedStore);
        expect(await readRendered(fresh.page)).toEqual(rendered);
      } finally {
        const finalStates: Record<string, unknown> = {};
        for (const { name, client } of clients) {
          finalStates[name] = {
            rendered: await readRendered(client.page).catch((e: Error) => e.message),
            sectionOps: await rows(client.page)
              .then((entries) =>
                entries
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
                  })),
              )
              .catch((e: Error) => e.message),
          };
        }
        evidence.finalStates = finalStates;
        evidence.stops = logs.filter((l) => l.includes('SYNC_MULTI_ENTITY_UNSUPPORTED'));
        evidence.skips = logs.filter((l) => l.includes('Skipping CONCURRENT remote op'));
        await writeFile(
          testInfo.outputPath('evidence.json'),
          JSON.stringify(evidence, null, 2),
        );
        await closeContextsSafely(...contexts);
      }
    });
  }
});
