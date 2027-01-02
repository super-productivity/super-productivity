import { type Dialog, type Locator, type Page } from '@playwright/test';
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
 * A full SuperSync account stays blocked: the server's cleanup may only delete
 * history before the newest restore point, and routine sync never creates one.
 * On the hosted server (2026-11) every account at the limit was in that state.
 *
 * The storage-full notice must offer the way out, and that way must work
 * against the real quota gate: its "Free up space" action (a Force Overwrite)
 * replaces the stored history with one snapshot, which the server measures
 * against an empty account.
 *
 * Run: npm run quiet -- e2e:supersync:file e2e/tests/sync/supersync-storage-quota-recovery.spec.ts --retries=0
 */

interface ServerStatus {
  latestSeq: number;
  storageUsedBytes: number;
}

const getServerStatus = async (accessToken: string): Promise<ServerStatus> => {
  const response = await fetch(`${SUPERSYNC_BASE_URL}/api/sync/status`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`Failed to get sync status: ${response.status}`);
  }
  const body = (await response.json()) as Partial<ServerStatus>;
  if (typeof body.latestSeq !== 'number' || typeof body.storageUsedBytes !== 'number') {
    throw new Error(`Unexpected sync status response: ${JSON.stringify(body)}`);
  }
  return { latestSeq: body.latestSeq, storageUsedBytes: body.storageUsedBytes };
};

/**
 * Clicks a Force Overwrite control, confirms the native prompt and waits until
 * the server has stored the replacement.
 *
 * @returns the texts of the confirmed prompts
 */
const forceOverwriteWith = async (
  client: SimulatedE2EClient,
  accessToken: string,
  control: Locator,
): Promise<string[]> => {
  const { latestSeq: seqBefore } = await getServerStatus(accessToken);
  const confirmTexts: string[] = [];
  const acceptConfirm = async (dialog: Dialog): Promise<void> => {
    if (dialog.type() === 'confirm') {
      confirmTexts.push(dialog.message());
      await dialog.accept().catch(() => undefined);
    }
  };
  client.page.on('dialog', acceptConfirm);
  try {
    await control.click();
    await expect
      .poll(async () => (await getServerStatus(accessToken)).latestSeq, {
        timeout: 60000,
      })
      .toBeGreaterThan(seqBefore);
  } finally {
    client.page.off('dialog', acceptConfirm);
  }
  return confirmTexts;
};

/** Sync settings → Advanced → "Force Overwrite". */
const forceOverwriteFromSettings = async (
  client: SimulatedE2EClient,
  accessToken: string,
): Promise<void> => {
  await client.sync.syncBtn.click({ button: 'right', noWaitAfter: true });
  await client.sync.providerSelect.waitFor({ state: 'visible', timeout: 10000 });

  const forceOverwriteButton = client.page.getByRole('button', {
    name: 'Force Overwrite',
    exact: true,
  });
  if (!(await forceOverwriteButton.isVisible().catch(() => false))) {
    await client.page
      .locator('.collapsible-header')
      .filter({ hasText: 'Advanced' })
      .click();
  }
  await expect(forceOverwriteButton).toBeVisible();
  await forceOverwriteWith(client, accessToken, forceOverwriteButton);
  await client.page.keyboard.press('Escape');
};

/**
 * Uploads (on the next sync) a task referencing a tag that does not exist. A
 * client that receives it repairs its state and uploads that as a REPAIR
 * snapshot, which, unlike Free up space, is stored on top of the history.
 */
const addGhostTagReference = async (page: Page, title: string): Promise<void> => {
  const taskId = await page
    .locator('task', { hasText: title })
    .first()
    .getAttribute('data-task-id');
  expect(taskId).toBeTruthy();
  // The dangling tag reference is the corruption under test; the validator
  // reports it through devError().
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
      task: { id, changes: { tagIds: ['ghost-tag-quota'] } },
      isIgnoreShortSyntax: true,
      meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
    });
    return helpers.flushPendingWrites();
  }, taskId!);
};

test.describe('@supersync Storage quota recovery', () => {
  test('Free up space from the storage-full notice frees the account', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await clientA.sync.setupSuperSync(syncConfig);

      // Baseline: the account holds exactly one snapshot of this device.
      const shortName = `Keep-${testRunId}`;
      await clientA.workView.addTask(shortName);
      await waitForTask(clientA.page, shortName);
      await clientA.sync.syncAndWait();
      await forceOverwriteFromSettings(clientA, user.token);
      await clientA.sync.syncAndWait();
      const snapshotOnlyBytes = (await getServerStatus(user.token)).storageUsedBytes;

      // History that outgrows the live data, as in a long-lived account: the
      // renames stay on the server, the task ends with its short title again.
      let currentName = shortName;
      for (let i = 0; i < 20; i++) {
        const longName = `Hist-${i}-${testRunId}-${'x'.repeat(600)}`;
        await renameTask(clientA, currentName, longName);
        currentName = longName;
      }
      await renameTask(clientA, currentName, shortName);
      await clientA.sync.syncAndWait();

      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await clientB.sync.setupSuperSync(syncConfig);
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, shortName);

      // Fill the account. The limit sits halfway between one snapshot and what
      // is stored now: the account stays over it even if the server's recount
      // on rejection differs from its running total, and the replacement
      // snapshot (one task larger) still fits.
      const full = await getServerStatus(user.token);
      expect(full.storageUsedBytes).toBeGreaterThan(snapshotOnlyBytes + 8192);
      const quotaBytes = Math.floor((snapshotOnlyBytes + full.storageUsedBytes) / 2);
      await setTestUserStorageQuota(user.userId, quotaBytes);

      // The real quota gate rejects the next upload.
      const blockedName = `Blocked-${testRunId}`;
      await clientA.workView.addTask(blockedName);
      await waitForTask(clientA.page, blockedName);
      // Immediate uploads are off in E2E, so sync by hand. The helper rejects
      // because this sync ends in the error state; the notice is the check.
      await clientA.sync.triggerSync().catch(() => undefined);
      const storageFullNotice = clientA.page.locator('snack-custom', {
        hasText: 'Sync storage is full',
      });
      await expect(storageFullNotice).toBeVisible({ timeout: 30000 });
      // Rejected, not stored.
      expect((await getServerStatus(user.token)).latestSeq).toBe(full.latestSeq);

      // The way out the notice offers.
      const confirmTexts = await forceOverwriteWith(
        clientA,
        user.token,
        storageFullNotice.getByRole('button', { name: 'Free up space' }),
      );
      // The confirmation written for a full account, not the generic warning.
      expect(confirmTexts).toEqual([expect.stringContaining('Free up sync storage?')]);
      await clientA.sync.syncAndWait();
      expect((await getServerStatus(user.token)).storageUsedBytes).toBeLessThanOrEqual(
        quotaBytes,
      );
      await expect(clientA.sync.syncErrorIcon).not.toBeVisible();

      // Nothing was lost, and ordinary uploads are accepted again.
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, blockedName);
      await waitForTask(clientB.page, shortName);

      const afterName = `After-${testRunId}`;
      await clientA.workView.addTask(afterName);
      await waitForTask(clientA.page, afterName);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, afterName);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });

  // Reported 2026-12-18 on v20.3.2: a device repaired its state while the
  // account was full. The server refused the REPAIR, the sync still ended
  // "in sync", and Free up space failed because the stuck REPAIR was sent
  // ahead of the replacement and refused again.
  test('Free up space works while a REPAIR is stuck on the full account', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await clientA.sync.setupSuperSync(syncConfig);

      // Baseline: the account holds exactly one snapshot of this device.
      const shortName = `Keep-${testRunId}`;
      await clientA.workView.addTask(shortName);
      await waitForTask(clientA.page, shortName);
      await clientA.sync.syncAndWait();
      await forceOverwriteFromSettings(clientA, user.token);
      await clientA.sync.syncAndWait();
      const snapshotOnlyBytes = (await getServerStatus(user.token)).storageUsedBytes;

      // History that outgrows the live data.
      let currentName = shortName;
      for (let i = 0; i < 20; i++) {
        const longName = `Hist-${i}-${testRunId}-${'x'.repeat(600)}`;
        await renameTask(clientA, currentName, longName);
        currentName = longName;
      }
      await renameTask(clientA, currentName, shortName);
      await clientA.sync.syncAndWait();

      // B uploads the op that makes A repair its state on its next sync.
      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await clientB.sync.setupSuperSync(syncConfig);
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, shortName);
      await addGhostTagReference(clientB.page, shortName);
      await clientB.sync.syncAndWait();

      // Fill the account: over the limit now, while one snapshot still fits.
      const full = await getServerStatus(user.token);
      expect(full.storageUsedBytes).toBeGreaterThan(snapshotOnlyBytes + 8192);
      const quotaBytes = Math.floor((snapshotOnlyBytes + full.storageUsedBytes) / 2);
      await setTestUserStorageQuota(user.userId, quotaBytes);

      // A repairs what it downloads; the real quota gate refuses the REPAIR.
      await clientA.sync.triggerSync().catch(() => undefined);
      const storageFullNotice = clientA.page.locator('snack-custom', {
        hasText: 'Sync storage is full',
      });
      await expect(storageFullNotice).toBeVisible({ timeout: 30000 });
      expect((await getServerStatus(user.token)).latestSeq).toBe(full.latestSeq);
      // Nothing from this device reaches the server, so it is not in sync.
      await expect(clientA.sync.syncErrorIcon).toBeVisible({ timeout: 30000 });

      // The replacement goes through although the REPAIR queued before it
      // still does not fit.
      await forceOverwriteWith(
        clientA,
        user.token,
        storageFullNotice.getByRole('button', { name: 'Free up space' }),
      );
      await clientA.sync.syncAndWait();
      expect((await getServerStatus(user.token)).storageUsedBytes).toBeLessThanOrEqual(
        quotaBytes,
      );
      await expect(clientA.sync.syncErrorIcon).not.toBeVisible();

      // Ordinary uploads are accepted again and reach the other device.
      const afterName = `After-${testRunId}`;
      await clientA.workView.addTask(afterName);
      await waitForTask(clientA.page, afterName);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, afterName);
      await waitForTask(clientB.page, shortName);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});
