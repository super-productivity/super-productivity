import type { Locator } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  SUPERSYNC_BASE_URL,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

const PASSWORD_DIALOG = 'dialog-enable-encryption';
const FINISHED_DIALOG = 'dialog-sync-finished';
const IMMEDIATE_UPLOAD_DEBOUNCE_MS = 2000;

/** Signs in on the server's page and returns the setup password dialog. */
const signIn = async (
  { page, context, sync }: SimulatedE2EClient,
  token: string,
): Promise<Locator> => {
  await sync.clickSyncBtn({ noWaitAfter: true });
  const dialog = page.locator('dialog-sync-setup');
  await dialog.locator('.e2e-sign-in-change-server').click();
  await dialog.locator('.e2e-sign-in-server').fill(SUPERSYNC_BASE_URL);

  const serverPagePromise = context.waitForEvent('page');
  await dialog.locator('.e2e-sign-in').click();
  const serverPage = await serverPagePromise;
  await serverPage.waitForURL((url) => url.searchParams.has('r'));
  expect(serverPage.url().startsWith(SUPERSYNC_BASE_URL)).toBe(true);
  const matchCode = dialog.locator('.e2e-sign-in-match-code');
  await expect(matchCode).toHaveText(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);

  await serverPage.evaluate((t) => sessionStorage.setItem('loginToken', t), token);
  await serverPage.reload();
  await expect(serverPage.locator('#connect-code')).toHaveText(
    (await matchCode.textContent())!.trim(),
  );
  await serverPage.locator('#connect-approve-btn').click();
  await expect(serverPage.locator('#connect-title')).toHaveText('Device connected');

  // The first device sets the encryption password once the setup sync ends.
  await expect(dialog).toBeHidden({ timeout: 15000 });
  const setupPassword = page.locator(PASSWORD_DIALOG);
  await expect(setupPassword).toBeVisible({ timeout: 20000 });
  return setupPassword;
};

const submitPassword = async (dialog: Locator, password: string): Promise<void> => {
  const submit = dialog.locator('.e2e-setup-encrypt-submit');
  // The dialog's auto-focus can move focus back to the first field mid-fill,
  // appending the confirm value there; re-fill until the passwords match.
  await expect(async () => {
    await dialog.locator('.e2e-setup-encrypt-password').fill(password);
    await dialog.locator('.e2e-setup-encrypt-confirm-password').fill(password);
    await expect(submit).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 10000 });
  await submit.click();
};

/**
 * A new device signs in to SuperSync through the server's login page and the
 * app continues by itself: no token is copied. The page's login is skipped by
 * handing it the account's token the way its magic link does.
 */
test.describe('@supersync SuperSync browser sign-in', () => {
  test('signs in through the browser, then syncs with another device', async ({
    browser,
    baseURL,
    testRunId,
    serverHealthy,
  }) => {
    void serverHealthy;
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const config = getSuperSyncConfig(user);

      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      const { page } = clientA;
      await submitPassword(await signIn(clientA, user.token), config.password!);

      // Then the finish screen confirms sync is on.
      const finished = page.locator(FINISHED_DIALOG);
      await expect(finished).toBeVisible({ timeout: 20000 });
      await expect(finished.locator('.e2e-sync-finished-count')).toHaveText(/\d+/);
      await finished.locator('.e2e-sync-finished-close').click();
      await expect(finished).toBeHidden();

      const taskName = `SignedIn-${testRunId}`;
      await clientA.workView.addTask(taskName);
      await clientA.sync.syncAndWait();

      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await clientB.sync.setupSuperSync(config);
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, taskName);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });

  test('confirms sync when an immediate upload runs as the password dialog closes', async ({
    browser,
    baseURL,
    testRunId,
    serverHealthy,
  }) => {
    void serverHealthy;
    let client: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      client = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      const { page } = client;

      // Signing in writes the sync settings, which schedules an immediate upload.
      // Hold that timer, then run it in the moment between the password being set
      // and its dialog being gone. The op-log lock keeps the upload running past
      // that moment, as a slow device or a second tab would.
      await page.evaluate(
        ({ dialogSelector, debounceMs }) => {
          const held = new Map<number, () => void>();
          const originalSetInterval = window.setInterval.bind(window);
          const originalClearInterval = window.clearInterval.bind(window);
          window.setInterval = ((fn: () => void, ms?: number, ...args: unknown[]) => {
            if (ms !== debounceMs) return originalSetInterval(fn, ms, ...args);
            const id = originalSetInterval(() => undefined, 2 ** 30) as unknown as number;
            held.set(id, fn);
            return id;
          }) as typeof window.setInterval;
          window.clearInterval = ((id?: number) => {
            held.delete(id!);
            originalClearInterval(id);
          }) as typeof window.clearInterval;

          const observer = new MutationObserver(() => {
            const container = document
              .querySelector(dialogSelector)
              ?.closest('mat-dialog-container');
            if (!container?.classList.contains('mdc-dialog--closing')) return;
            observer.disconnect();
            window.setInterval = originalSetInterval as typeof window.setInterval;
            void navigator.locks.request('sp_op_log', async () => {
              while (container.isConnected) {
                await new Promise((resolve) => setTimeout(resolve, 50));
              }
              await new Promise((resolve) => setTimeout(resolve, 500));
            });
            held.forEach((fn) => fn());
          });
          observer.observe(document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['class'],
          });
        },
        { dialogSelector: PASSWORD_DIALOG, debounceMs: IMMEDIATE_UPLOAD_DEBOUNCE_MS },
      );
      const setupPassword = await signIn(client, user.token);
      // The held debounce only fires once its time has passed.
      await page.waitForTimeout(IMMEDIATE_UPLOAD_DEBOUNCE_MS);
      // A tab behind the server's page gets no animation frames, which the dialog
      // needs to be marked as closing.
      await page.bringToFront();
      const uploadStarted = page.waitForEvent('console', (msg) =>
        msg.text().includes('ImmediateUploadService: Starting immediate upload'),
      );
      await submitPassword(setupPassword, getSuperSyncConfig(user).password!);

      await uploadStarted;
      await expect(page.locator(FINISHED_DIALOG)).toBeVisible({ timeout: 20000 });
    } finally {
      if (client) await closeClient(client);
    }
  });
});
