import { test, expect } from '../../fixtures/supersync.fixture';
import type { Page } from '@playwright/test';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  renameTask,
  type SimulatedE2EClient,
  SUPERSYNC_BASE_URL,
} from '../../utils/supersync-helpers';
import { translationText } from '../../utils/i18n-strings';
import { getStoreTaskTitles } from '../../utils/audit-winners-helpers';
import { pruneSyncedOpsLikeCompaction } from '../../utils/compaction-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * #12689: a device that gets a new access token for the SAME account must
 * continue at its old download position.
 *
 * The position used to be stored under a hash of server URL and token, so a new
 * token started again at seq 0. The server then sent the account's old
 * SYNC_IMPORT but left out the device's own ops (`excludeClient`). Once
 * compaction had pruned that import locally, it was applied a second time and
 * the device lost its own, already uploaded work, or had to choose between its
 * unsynced changes and the account's.
 *
 * The devices start with the position stored the way released versions store it,
 * so the tests also cover the update from such a version.
 *
 * Run: npm run quiet -- e2e:supersync:file e2e/tests/sync/supersync-new-token-same-account.spec.ts --retries=0
 */
const SEQ_KEY_PREFIX = 'super_sync_last_server_seq_';

/**
 * Signs every other device out through the dialogs, which revokes all tokens,
 * and returns the new token this device received.
 */
const signOutOtherDevices = async (client: SimulatedE2EClient): Promise<string> => {
  const settings = await client.sync.openSuperSyncSettings();
  const showDevicesBtn = settings.locator('button', {
    hasText: translationText('F.SYNC.BTN_SHOW_DEVICES'),
  });
  if (!(await showDevicesBtn.isVisible())) {
    await settings.locator('.collapsible-header:has-text("Advanced")').last().click();
  }
  await showDevicesBtn.click();
  const devices = client.page.locator('dialog-sync-devices');
  await devices.locator('button.sign-out-btn').click();
  await client.page
    .locator('dialog-confirm button')
    .filter({ hasText: /sign out/i })
    .click();
  await expect(devices).toBeHidden();
  // The settings close themselves, because they still hold the revoked token.
  await expect(settings).toBeHidden();

  // The dialog reads the stored token, as a user who copies it would.
  const reopened = await client.sync.openSuperSyncSettings();
  await expect(client.sync.accessTokenInput).not.toHaveValue('');
  const token = await client.sync.accessTokenInput.inputValue();
  await reopened
    .locator('.wrap-buttons button', { hasText: translationText('G.CANCEL') })
    .click();
  await expect(reopened).toBeHidden();
  return token;
};

/** Collects the positions a client downloads from. */
const recordDownloadPositions = (page: Page): number[] => {
  const positions: number[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/sync/ops') {
      positions.push(Number(url.searchParams.get('sinceSeq')));
    }
  });
  return positions;
};

/** A fresh token for the account, as a new sign-in issues one. */
const fetchNewToken = async (token: string): Promise<string> => {
  const response = await fetch(`${SUPERSYNC_BASE_URL}/api/replace-token`, {
    method: 'POST',
    headers: new Headers([
      ['Authorization', `Bearer ${token}`],
      ['Content-Type', 'application/json'],
    ]),
    body: '{}',
  });
  if (!response.ok) {
    throw new Error(`replace-token failed: ${response.status} ${await response.text()}`);
  }
  return ((await response.json()) as { token: string }).token;
};

/** Leaves the position only under the key that released versions (<= v20.4) use. */
const storePositionLikeReleasedVersion = (page: Page, token: string): Promise<number> =>
  page.evaluate(
    ({ prefix, identifier }) => {
      const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
      if (!keys.length) {
        throw new Error('No stored position');
      }
      const seq = localStorage.getItem(keys[0]) as string;
      const hash = identifier
        .split('')
        .reduce((acc, char) => ((acc << 5) - acc + char.charCodeAt(0)) | 0, 0)
        .toString(16);
      keys.forEach((key) => localStorage.removeItem(key));
      localStorage.setItem(`${prefix}${hash}`, seq);
      return Number(seq);
    },
    { prefix: SEQ_KEY_PREFIX, identifier: `${SUPERSYNC_BASE_URL}|${token}` },
  );

const reloadClient = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.reload();
  await waitForAppReady(client.page);
  await client.sync.syncAndWait();
};

/** Pastes a new token into the sync settings and saves, which starts a sync. */
const enterNewToken = async (
  client: SimulatedE2EClient,
  token: string,
): Promise<void> => {
  await client.sync.clickSyncBtn({ button: 'right', noWaitAfter: true });
  const dialog = client.page.locator('dialog-sync-cfg');
  await expect(dialog).toBeVisible();
  const input = client.sync.accessTokenInput;
  if (!(await input.isVisible())) {
    await dialog.locator('.collapsible-header:has-text("Advanced")').click();
  }
  await input.fill(token);
  await client.sync.saveBtn.click();
  await expect(dialog).toBeHidden();
};

/** Titles without the `<client>-<testRunId>-` prefix that addTask() may add. */
const sortedTitles = async (
  client: SimulatedE2EClient,
  testRunId: string,
): Promise<string[]> =>
  (await getStoreTaskTitles(client.page))
    .map((title) => title.replace(new RegExp(`^[ABC]-${testRunId}-`), ''))
    .sort();

test.describe('@supersync New token for the same account (#12689)', () => {
  for (const hasUnsyncedTask of [false, true]) {
    test(`device continues at its position ${hasUnsyncedTask ? 'with' : 'without'} unsynced changes`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(240000);
      const appUrl = baseURL || 'http://localhost:4242';
      let clientA: SimulatedE2EClient | null = null;
      let clientB: SimulatedE2EClient | null = null;

      try {
        const user = await createTestUser(testRunId);
        const config = getSuperSyncConfig(user);
        const taskFromA = `FromA-${testRunId}`;
        const renamedByB = `RenamedByB-${testRunId}`;
        const taskFromB = `FromB-${testRunId}`;
        const unsyncedOnB = `UnsyncedB-${testRunId}`;
        const laterFromA = `LaterFromA-${testRunId}`;

        // 1. A writes the account's full import, B joins and uploads own work.
        clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
        await clientA.sync.setupSuperSync(config);
        await clientA.workView.addTask(taskFromA);
        await clientA.sync.syncAndWait();

        clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId);
        await clientB.sync.setupSuperSync(config);
        await waitForTask(clientB.page, taskFromA);
        await renameTask(clientB, taskFromA, renamedByB);
        await clientB.workView.addTask(taskFromB);
        await clientB.sync.syncAndWait();
        await clientA.sync.syncAndWait();
        await waitForTask(clientA.page, taskFromB);

        // 2. B's log is compacted, as after 7 days. The reloads write the
        //    snapshot before it and drop the in-memory applied ids after it.
        await clientB.page.addInitScript(() => {
          const flags = globalThis as unknown as Record<string, boolean>;
          flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
          flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
        });
        await reloadClient(clientB);
        const pruned = await pruneSyncedOpsLikeCompaction(clientB.page);
        expect(pruned.deletedFullStateOpIds.length).toBeGreaterThan(0);
        const position = await storePositionLikeReleasedVersion(clientB.page, user.token);
        expect(position).toBeGreaterThan(0);
        await reloadClient(clientB);

        // 3. A signs out all other devices and keeps working.
        const downloadsA = recordDownloadPositions(clientA.page);
        const downloadsB = recordDownloadPositions(clientB.page);
        const newToken = await signOutOtherDevices(clientA);
        expect(newToken).not.toBe(user.token);
        await clientA.workView.addTask(laterFromA);
        await clientA.sync.syncAndWait();
        if (hasUnsyncedTask) {
          await clientB.workView.addTask(unsyncedOnB);
        }

        // 4. B gets the new token. Nothing is replaced and nothing is asked.
        //    syncAndWait() would answer the dialog itself, so wait without it.
        await enterNewToken(clientB, newToken);
        await waitForTask(clientB.page, laterFromA);
        await expect(
          clientB.page.locator(
            'dialog-sync-import-conflict, dialog-sync-conflict, sync-first-choice',
          ),
        ).toHaveCount(0);

        // 5. Both devices end with everything.
        await clientB.sync.syncAndWait();
        await clientA.sync.syncAndWait();
        const expected = [
          renamedByB,
          taskFromB,
          laterFromA,
          ...(hasUnsyncedTask ? [unsyncedOnB] : []),
        ].sort();
        expect(await sortedTitles(clientB, testRunId)).toEqual(expected);
        expect(await sortedTitles(clientA, testRunId)).toEqual(expected);
        expect(downloadsA.length).toBeGreaterThan(0);
        expect(Math.min(...downloadsA)).toBeGreaterThan(0);
        expect(downloadsB.length).toBeGreaterThan(0);
        expect(Math.min(...downloadsB)).toBeGreaterThanOrEqual(position);
      } finally {
        if (clientA) await closeClient(clientA);
        if (clientB) await closeClient(clientB);
      }
    });
  }

  // The position is only valid while the device holds that account's data, see
  // also supersync-account-switch-return.spec.ts (#12709).
  test('device asks again after syncing with another account in between', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    const appUrl = baseURL || 'http://localhost:4242';
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;
    let clientC: SimulatedE2EClient | null = null;

    try {
      const userX = await createTestUser(`${testRunId}-x`);
      const userY = await createTestUser(`${testRunId}-y`);
      const taskX = `OnX-${testRunId}`;
      const taskY = `OnY-${testRunId}`;

      // 1. A writes X's full import and C writes Y's. The server leaves out a
      //    device's own import, so B may write neither.
      clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
      await clientA.sync.setupSuperSync(getSuperSyncConfig(userX));
      await clientA.workView.addTask(taskX);
      await clientA.sync.syncAndWait();
      clientC = await createSimulatedClient(browser, appUrl, 'C', testRunId);
      await clientC.sync.setupSuperSync(getSuperSyncConfig(userY));
      await clientC.workView.addTask(taskY);
      await clientC.sync.syncAndWait();

      // 2. B syncs with X, then takes the data that Y already has.
      clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId);
      await clientB.sync.setupSuperSync(getSuperSyncConfig(userX));
      await waitForTask(clientB.page, taskX);
      await clientB.sync.setupSuperSync(getSuperSyncConfig(userY));
      await clientB.sync.syncAndWait();
      expect(await sortedTitles(clientB, testRunId)).toEqual([taskY]);

      // 3. B signs in to X again and is asked, instead of silently keeping Y's
      //    data while signed in to X.
      await enterNewToken(clientB, await fetchNewToken(userX.token));
      await expect(clientB.sync.conflictDialog).toBeVisible();
      await clientB.sync.resolveConflictDialog('remote');
      await clientB.sync.syncAndWait();
      expect(await sortedTitles(clientB, testRunId)).toEqual([taskX]);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
      if (clientC) await closeClient(clientC);
    }
  });
});
