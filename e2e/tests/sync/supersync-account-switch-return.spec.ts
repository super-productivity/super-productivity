import type { Browser } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
  type SuperSyncConfig,
  SUPERSYNC_BASE_URL,
} from '../../utils/supersync-helpers';
import { getStoreTaskTitles } from '../../utils/audit-winners-helpers';
import { waitForAppReady } from '../../utils/waits';
import { ImportPage } from '../../pages/import.page';

/**
 * SuperSync account X → account Y → account X (#12709)
 *
 * Both accounts use the same provider, but an op still has one "synced" mark for
 * all targets. What a device did on Y is never sent when it returns to X, so it
 * must ask which side to keep, as it does after another provider (#12690).
 *
 * Run: npm run quiet -- e2e:supersync:file e2e/tests/sync/supersync-account-switch-return.spec.ts --retries=0
 */

const sortedTitles = (client: SimulatedE2EClient): Promise<string[]> =>
  getStoreTaskTitles(client.page);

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
  if (!response.ok) throw new Error(`replace-token failed: ${response.status}`);
  return ((await response.json()) as { token: string }).token;
};

interface Scenario {
  a: SimulatedE2EClient;
  b: SimulatedE2EClient;
  titlesOfA: string[];
  titlesOfB: string[];
}

interface ScenarioOptions {
  /** Whether another device already filled Y before B signs in to it. */
  isYPopulated?: boolean;
  /** Whether B returns to X with a newly issued token. */
  isNewToken?: boolean;
  /** Whether B, not A, filled X first and so wrote its initial import. */
  isXFilledByB?: boolean;
  /** Whether B imports a backup on Y and leaves before it is synced there. */
  hasUnsyncedImport?: boolean;
}

test.describe('@supersync Return to a SuperSync account after another (#12709)', () => {
  let clients: SimulatedE2EClient[] = [];

  test.beforeEach(() => test.setTimeout(240000));

  test.afterEach(async () => {
    for (const client of clients) await closeClient(client);
    clients = [];
  });

  const createClient = async (
    browser: Browser,
    appUrl: string,
    name: string,
    testRunId: string,
    config: SuperSyncConfig,
  ): Promise<SimulatedE2EClient> => {
    const client = await createSimulatedClient(browser, appUrl, name, testRunId);
    clients.push(client);
    await client.sync.setupSuperSync(config);
    return client;
  };

  /**
   * A and B share account X. B signs in to Y and works there while A works on
   * in X. Then B restarts and saves the settings for X again.
   */
  const returnToX = async (
    browser: Browser,
    appUrl: string,
    testRunId: string,
    {
      isYPopulated = false,
      isNewToken = false,
      isXFilledByB = false,
      hasUnsyncedImport = false,
    }: ScenarioOptions = {},
  ): Promise<Scenario> => {
    const userX = await createTestUser(`${testRunId}-x`);
    const userY = await createTestUser(`${testRunId}-y`);

    const joinX = (name: string): Promise<SimulatedE2EClient> =>
      createClient(browser, appUrl, name, testRunId, getSuperSyncConfig(userX));
    const first = await joinX(isXFilledByB ? 'B' : 'A');
    await first.workView.addTask(`Shared-${testRunId}`);
    await first.sync.syncAndWait();
    const second = await joinX(isXFilledByB ? 'A' : 'B');
    await waitForTask(second.page, `Shared-${testRunId}`);
    const [a, b] = isXFilledByB ? [second, first] : [first, second];

    if (isYPopulated) {
      const c = await createClient(
        browser,
        appUrl,
        'C',
        testRunId,
        getSuperSyncConfig(userY),
      );
      await c.workView.addTask(`On-Y-${testRunId}`);
      await c.sync.syncAndWait();
    }

    await b.sync.setupSuperSync(getSuperSyncConfig(userY));
    await b.sync.syncAndWait();
    await b.workView.addTask(`B-On-Y-${testRunId}`);
    await b.sync.syncAndWait();
    if (hasUnsyncedImport) {
      const importPage = new ImportPage(b.page);
      await importPage.navigateToImportPage();
      await importPage.importBackupFile(ImportPage.getFixturePath('test-backup.json'));
    }

    await a.workView.addTask(`A-Meanwhile-${testRunId}`);
    await a.sync.syncAndWait();

    await b.page.reload();
    await waitForAppReady(b.page);

    const titlesOfA = await sortedTitles(a);
    const titlesOfB = await sortedTitles(b);
    expect(titlesOfA).toHaveLength(2);
    expect(titlesOfB).toHaveLength(hasUnsyncedImport ? 3 : 2);
    expect(titlesOfA).not.toEqual(titlesOfB);

    const token = isNewToken ? await fetchNewToken(userX.token) : userX.token;
    // The realtime options leave immediate upload on, as in the real app.
    await b.sync.setupSuperSync({
      ...getSuperSyncConfig({ ...userX, token }),
      enableWebSocket: true,
      waitForInitialSync: false,
    });
    if (isNewToken) {
      // A's token was revoked by the new sign-in.
      await a.sync.setupSuperSync(getSuperSyncConfig({ ...userX, token }));
    }
    return { a, b, titlesOfA, titlesOfB };
  };

  for (const isYPopulated of [false, true]) {
    for (const isNewToken of [false, true]) {
      const variant = `${isYPopulated ? 'populated' : 'empty'} Y, ${isNewToken ? 'new' : 'same'} token`;

      test(`asks, and using the account keeps the devices equal (${variant})`, async ({
        browser,
        baseURL,
        testRunId,
      }) => {
        const { a, b, titlesOfA } = await returnToX(browser, baseURL!, testRunId, {
          isYPopulated,
          isNewToken,
        });

        await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
        await b.sync.resolveConflictDialog('remote');
        // Fails if the question comes back after it was answered.
        await b.sync.syncAndWait();
        await a.sync.syncAndWait();

        expect(await sortedTitles(b)).toEqual(titlesOfA);
        expect(await sortedTitles(a)).toEqual(titlesOfA);
      });
    }
  }

  test("asks, and keeping the device's data reaches the other device", async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const { a, b, titlesOfB } = await returnToX(browser, baseURL!, testRunId, {
      isXFilledByB: true,
    });

    await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
    await b.sync.resolveConflictDialog('local');
    await b.sync.syncAndWait();
    await a.sync.syncAndWait();

    expect(await sortedTitles(b)).toEqual(titlesOfB);
    expect(await sortedTitles(a)).toEqual(titlesOfB);
  });

  test('cancelling changes neither side, and the next sync asks again', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const { a, b, titlesOfA, titlesOfB } = await returnToX(browser, baseURL!, testRunId);

    await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
    await b.sync.conflictDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(b.sync.conflictDialog).toBeHidden();

    // An edit triggers the immediate upload, which must wait for the answer too.
    const taskAfterCancel = `B-After-Cancel-${testRunId}`;
    await b.workView.addTask(taskAfterCancel);
    // Longer than the 2s upload debounce: nothing visible marks a skipped upload.
    await b.page.waitForTimeout(5000);
    await a.sync.syncAndWait();
    expect(await sortedTitles(a)).toEqual(titlesOfA);
    const titlesAfterCancel = await sortedTitles(b);
    expect(titlesAfterCancel.filter((t) => !t.includes(taskAfterCancel))).toEqual(
      titlesOfB,
    );
    expect(titlesAfterCancel).toHaveLength(titlesOfB.length + 1);

    await b.sync.syncBtn.click();
    await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
  });

  test('cancelling after an unsynced backup import changes neither side', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const { a, b, titlesOfA, titlesOfB } = await returnToX(browser, baseURL!, testRunId, {
      hasUnsyncedImport: true,
    });
    const dialog = b.sync.syncImportConflictDialog;
    await expect(dialog).toBeVisible({ timeout: 15000 });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    // A new change on X must not reach B in the background either.
    const taskAfterCancel = `A-After-Cancel-${testRunId}`;
    await a.workView.addTask(taskAfterCancel);
    await a.sync.syncAndWait();
    // A background upload would start about 2 s after the question closes.
    await b.page.waitForTimeout(6000);
    await a.sync.syncAndWait();
    const titlesAfterCancel = await sortedTitles(a);
    expect(titlesAfterCancel.filter((t) => !t.includes(taskAfterCancel))).toEqual(
      titlesOfA,
    );
    expect(titlesAfterCancel).toHaveLength(titlesOfA.length + 1);
    expect(await sortedTitles(b)).toEqual(titlesOfB);

    await b.sync.syncBtn.click();
    await expect(dialog).toBeVisible({ timeout: 15000 });
  });
});
