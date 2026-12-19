import { type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import { allowDevErrorsInCurrentTest } from '../../utils/runtime-errors';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  renameTask,
  setTestUserStorageQuota,
  SUPERSYNC_BASE_URL,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * A full account whose last restore point is a REPAIR stored on top of its
 * history (reported 2026-12-18: one REPAIR, 92k ops, every upload refused).
 * The server's cleanup now drops the history before that restore point, so
 * the next upload is accepted without any user action, and a device that
 * last synced inside the dropped history still gets the full current state.
 *
 * Design: docs/plans/2026-12-18-quota-cleanup-single-restore-point.md
 *
 * Run: npm run quiet -- e2e:supersync:file e2e/tests/sync/supersync-storage-quota-single-restore-point.spec.ts --retries=0
 */

const FULL_STATE_TYPES = ['SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR'];

interface StoredOp {
  opType: string;
  serverSeq: number;
}

const getStorageUsedBytes = async (accessToken: string): Promise<number> => {
  const response = await fetch(`${SUPERSYNC_BASE_URL}/api/sync/status`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`Failed to get sync status: ${response.status}`);
  }
  const body = (await response.json()) as { storageUsedBytes?: unknown };
  if (typeof body.storageUsedBytes !== 'number') {
    throw new Error(`Unexpected sync status response: ${JSON.stringify(body)}`);
  }
  return body.storageUsedBytes;
};

const getStoredOps = async (userId: number): Promise<StoredOp[]> => {
  const response = await fetch(
    `${SUPERSYNC_BASE_URL}/api/test/user/${userId}/ops?limit=1000`,
  );
  if (!response.ok) {
    throw new Error(`Failed to read stored ops: ${response.status}`);
  }
  return ((await response.json()) as { ops: StoredOp[] }).ops;
};

/**
 * Uploads (on the next sync) a task referencing a tag that does not exist. A
 * client that receives it repairs its state and uploads that as a REPAIR
 * snapshot, which is stored on top of the history.
 */
const addGhostTagReference = async (page: Page, title: string): Promise<void> => {
  const taskId = await page
    .locator('task', { hasText: title })
    .first()
    .getAttribute('data-task-id');
  expect(taskId).toBeTruthy();
  // The dangling tag reference is the corruption that triggers the REPAIR;
  // the validator reports it through devError().
  allowDevErrorsInCurrentTest(/tagId from task not existing/);
  await page.evaluate((id) => {
    const helpers = (
      window as unknown as {
        __e2eTestHelpers: {
          store: { dispatch: (action: unknown) => void };
          flushPendingWrites: () => Promise<void>;
        };
      }
    ).__e2eTestHelpers;
    helpers.store.dispatch({
      type: '[Task Shared] updateTask',
      task: { id, changes: { tagIds: ['ghost-tag-single-rp'] } },
      isIgnoreShortSyntax: true,
      meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
    });
    return helpers.flushPendingWrites();
  }, taskId!);
};

test.describe('@supersync Storage quota with one restore point', () => {
  test('a full account frees the history before its only REPAIR', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;
    let clientC: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await clientA.sync.setupSuperSync(syncConfig);
      const shortName = `Keep-${testRunId}`;
      await clientA.workView.addTask(shortName);
      await waitForTask(clientA.page, shortName);
      await clientA.sync.syncAndWait();

      // C syncs now and not again until the end: its cursor ends up inside
      // the history the cleanup drops.
      clientC = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
      await clientC.sync.setupSuperSync(syncConfig);
      await clientC.sync.syncAndWait();
      await waitForTask(clientC.page, shortName);
      const bytesBeforeHistory = await getStorageUsedBytes(user.token);

      // History that outgrows the live data; the task ends with its short title.
      let currentName = shortName;
      for (let i = 0; i < 20; i++) {
        const longName = `Hist-${i}-${testRunId}-${'x'.repeat(600)}`;
        await renameTask(clientA, currentName, longName);
        currentName = longName;
      }
      await renameTask(clientA, currentName, shortName);
      await clientA.sync.syncAndWait();
      const historyBytes = (await getStorageUsedBytes(user.token)) - bytesBeforeHistory;
      expect(historyBytes).toBeGreaterThan(8192);

      // B uploads the op that makes A repair its state on its next sync.
      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await clientB.sync.setupSuperSync(syncConfig);
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, shortName);
      await addGhostTagReference(clientB.page, shortName);
      await clientB.sync.syncAndWait();

      // A repairs what it downloads; the REPAIR is stored on top of the history.
      await clientA.sync.syncAndWait();
      await expect
        .poll(async () => (await getStoredOps(user.userId)).map((op) => op.opType), {
          timeout: 30000,
        })
        .toContain('REPAIR');
      const opsBefore = await getStoredOps(user.userId);
      const restorePoints = opsBefore
        .filter((op) => FULL_STATE_TYPES.includes(op.opType))
        .sort((a, b) => a.serverSeq - b.serverSeq);
      // Enabling encryption uploaded the import. The cleanup removes it first,
      // which leaves the REPAIR as the only restore point, history before it.
      expect(restorePoints.map((op) => op.opType)).toEqual(['SYNC_IMPORT', 'REPAIR']);
      const repairSeq = restorePoints[1].serverSeq;

      // Dropping the import and all else from before the history is not enough;
      // dropping the history too brings the account back under the limit.
      const fullBytes = await getStorageUsedBytes(user.token);
      const quotaBytes = fullBytes - bytesBeforeHistory - Math.floor(historyBytes / 2);
      await setTestUserStorageQuota(user.userId, quotaBytes);

      // The next upload is accepted without any user action.
      const afterName = `After-${testRunId}`;
      await clientA.workView.addTask(afterName);
      await waitForTask(clientA.page, afterName);
      await clientA.sync.syncAndWait();
      await expect(
        clientA.page.locator('snack-custom', { hasText: 'Sync storage is full' }),
      ).not.toBeVisible();
      await expect(clientA.sync.syncErrorIcon).not.toBeVisible();
      expect(await getStorageUsedBytes(user.token)).toBeLessThanOrEqual(quotaBytes);
      const opsAfter = await getStoredOps(user.userId);
      expect(Math.min(...opsAfter.map((op) => op.serverSeq))).toBe(repairSeq);

      // Nothing was lost: the device behind the dropped history gets the
      // current state, and the other device the new task.
      await clientC.sync.syncAndWait();
      await waitForTask(clientC.page, shortName);
      await waitForTask(clientC.page, afterName);
      await expect(clientC.sync.syncErrorIcon).not.toBeVisible();
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, afterName);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
      if (clientC) await closeClient(clientC);
    }
  });
});
