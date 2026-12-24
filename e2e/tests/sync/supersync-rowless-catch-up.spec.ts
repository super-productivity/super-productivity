import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  deleteTestUser,
  expectExactTaskTime,
  getSuperSyncConfig,
  isFullStateOpType,
  type SimulatedE2EClient,
  waitForTask,
} from '../../utils/supersync-helpers';
import {
  createAccountWithImport,
  encryptPerSession,
  getCursor,
  getLatestSeq,
  getServerHistory,
  mergeClock,
  readSeedSource,
  seedTail,
} from '../../utils/supersync-history-seed';
import { readStoredOps } from '../../utils/time-delta-retry-helpers';

// A device catching up on 5000+ changes (ROWLESS_CATCH_UP_MIN_OPS) replays them
// without per-op rows and saves one state cache that lists their ids. The
// download cursor is saved only after that, so a crash in between re-downloads
// the whole batch on the next start; it must not be applied twice.
const TAIL_OPS = 5_000;
// Each session's salt costs the joiner one key derivation; two keep it quick.
const SEED_SESSIONS = 2;

// What a crash between the state cache save and the cursor save leaves behind:
// the cursor from before the catch-up, 0 on a new device.
const rewindCursorToStart = (page: Page): Promise<void> =>
  page.evaluate(() => {
    // Stored under the account and the token; the higher one wins.
    const keys = Object.keys(localStorage).filter((candidate) =>
      candidate.startsWith('super_sync_last_server_seq_'),
    );
    if (!keys.length) throw new Error('No SuperSync cursor to rewind');
    keys.forEach((key) => localStorage.setItem(key, '0'));
  });

test.describe('@supersync @encryption rowless catch-up', () => {
  test('a new device catches up on a long history and survives a re-download after restart', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(10 * 60 * 1000);
    let seeder: SimulatedE2EClient | null = null;
    let fresh: SimulatedE2EClient | null = null;
    let userId: number | undefined;

    try {
      const user = await createTestUser(testRunId);
      userId = user.userId;
      const password = `rowless-${testRunId}`;
      const syncConfig = { ...getSuperSyncConfig(user), password };
      const taskName = `Rowless-${testRunId}`;

      seeder = await createSimulatedClient(browser, baseURL!, 'seeder', testRunId);
      const [tracked] = await createAccountWithImport(seeder, syncConfig, [taskName]);
      expect(tracked).toBeGreaterThan(0);
      await closeClient(seeder);
      seeder = null;
      const { history, templates } = await readSeedSource(user.token);
      const cycles = Math.ceil(TAIL_OPS / templates.length);
      await seedTail(user.token, {
        clientIds: [`rowless_seed_a_${testRunId}`, `rowless_seed_b_${testRunId}`],
        templates,
        sessionPayloads: await encryptPerSession(templates, password, SEED_SESSIONS),
        baseClock: mergeClock(history),
        total: cycles * templates.length,
      });
      const latestSeq = await getLatestSeq(user.token);
      // Each whole template cycle carries the task's tracked delta once more.
      const expectedTime = tracked * (cycles + 1);

      fresh = await createSimulatedClient(browser, baseURL!, 'fresh', testRunId);
      const freshPage = fresh.page;
      const catchUpDialog = freshPage.locator('dialog-sync-catch-up');
      const isDialogShown = catchUpDialog
        .waitFor({ state: 'visible', timeout: 180000 })
        .then(
          () => true,
          () => false,
        );
      await fresh.sync.setupSuperSync({ ...syncConfig, waitForInitialSync: false });
      await expect
        .poll(() => getCursor(freshPage), { timeout: 180000, intervals: [1000] })
        .toBeGreaterThanOrEqual(latestSeq);
      expect(await isDialogShown).toBe(true);
      await expect(catchUpDialog).toBeHidden();
      await waitForTask(freshPage, taskName);
      await expectExactTaskTime(fresh, taskName, expectedTime);
      // The fast path ran: only the full-state op got a row.
      expect((await readStoredOps(fresh)).length).toBeLessThan(TAIL_OPS / 10);

      await rewindCursorToStart(freshPage);
      await freshPage.reload();
      await waitForTask(freshPage, taskName);
      await expectExactTaskTime(fresh, taskName, expectedTime);
      await fresh.sync.syncAndWait({ timeout: 120000 });
      expect(await getCursor(freshPage)).toBeGreaterThanOrEqual(latestSeq);
      await expectExactTaskTime(fresh, taskName, expectedTime);

      // Still an ordinary synced device: a new change uploads as a normal op,
      // not as a full-state op replacing everyone's data.
      await fresh.workView.addTask(`${taskName}-after`);
      await fresh.sync.syncAndWait();
      const uploaded = await getServerHistory(user.token, latestSeq);
      expect(uploaded.ops.length).toBeGreaterThan(0);
      expect(uploaded.ops.some(({ op }) => isFullStateOpType(op.opType))).toBe(false);
    } finally {
      if (seeder) await closeClient(seeder);
      if (fresh) await closeClient(fresh);
      if (userId !== undefined) await deleteTestUser(userId);
    }
  });
});
