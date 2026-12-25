import {
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type APIRequestContext,
  type APIResponse,
} from '@playwright/test';
import { expect } from '@playwright/test';
import { waitForAppReady } from './waits';
import { recordSyncAudit } from './sync-audit';
import type { SyncPage } from '../pages/sync.page';
import {
  attachPageErrorCollector,
  guardContextCloseWithRuntimeErrorCheck,
  installDevErrorDialogHandler,
} from './runtime-errors';
import { normalizeDialogMessage, translationRegex } from './i18n-strings';

/**
 * The only native confirmation a WebDAV sync client may answer on its own.
 * Built from `en.json` so a copy edit surfaces as an explicit "unexpected
 * confirm dialog" failure instead of a silently non-matching literal.
 */
const FRESH_CLIENT_CONFIRM = translationRegex(
  'F.SYNC.D_FRESH_CLIENT_CONFIRM.TITLE',
  'F.SYNC.D_FRESH_CLIENT_CONFIRM.MESSAGE',
);

/**
 * WebDAV configuration interface
 */
export interface WebDavConfig {
  baseUrl: string;
  username: string;
  password: string;
  syncFolderPath: string;
}

/**
 * Default WebDAV configuration template for sync tests
 */
export const WEBDAV_CONFIG_TEMPLATE = {
  baseUrl: 'http://127.0.0.1:2345/',
  username: 'admin',
  password: 'admin',
};

// Test-only default. Individual migration/regression cases can override it via
// setupWebdavSync({ isUseSplitSyncFiles: ... }). The scheduled workflow runs the
// WebDAV job once per format (E2E_WEBDAV_FORMAT=v2 and v3).
export const WEBDAV_SYNC_FORMAT = process.env.E2E_WEBDAV_FORMAT ?? 'v2';
export const WEBDAV_SYNC_FILE =
  WEBDAV_SYNC_FORMAT === 'v3' ? 'sync-ops.json' : 'sync-data.json';

/** Read an unencrypted, uncompressed remote fixture (including its real prefix). */
export const readPrefixedFile = async <T>(
  request: APIRequestContext,
  url: string,
  authorization: string,
): Promise<T> => {
  const response = await request.get(url, {
    headers: { Authorization: authorization },
  });
  expect(response.ok(), `Expected remote sync file: ${url}`).toBe(true);
  const encoded = await response.text();
  const prefixEnd = encoded.indexOf('__');
  if (prefixEnd < 0) {
    throw new Error(`${url} is missing its format prefix`);
  }
  return JSON.parse(encoded.slice(prefixEnd + 2)) as T;
};

/**
 * Generates a unique sync folder name for test isolation.
 * @param prefix - Folder name prefix (default: 'e2e-test')
 * @returns Unique folder name with timestamp and random suffix
 */
export const generateSyncFolderName = (prefix: string = 'e2e-test'): string => {
  // Random suffix: parallel workers can start in the same millisecond (two
  // parametrized tests shared one WebDAV folder in scheduled run 41564833512).
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
};

/**
 * @deprecated Use generateSyncFolderName instead
 */
export const createUniqueSyncFolder = generateSyncFolderName;

/**
 * Creates a WebDAV folder on the server via MKCOL request.
 * Used to set up sync folder before tests.
 *
 * @param request - Playwright APIRequestContext
 * @param folderName - Name of the folder to create
 * @param baseUrl - WebDAV server base URL (default: from WEBDAV_CONFIG_TEMPLATE)
 */
export const createSyncFolder = async (
  request: APIRequestContext,
  folderName: string,
  baseUrl: string = WEBDAV_CONFIG_TEMPLATE.baseUrl,
): Promise<void> => {
  const mkcolUrl = `${baseUrl}${folderName}`;
  console.log(`Creating WebDAV folder: ${mkcolUrl}`);
  let response: APIResponse;
  try {
    response = await request.fetch(mkcolUrl, {
      method: 'MKCOL',
      headers: {
        Authorization:
          'Basic ' +
          Buffer.from(
            `${WEBDAV_CONFIG_TEMPLATE.username}:${WEBDAV_CONFIG_TEMPLATE.password}`,
          ).toString('base64'),
      },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(
      `Error creating WebDAV folder "${folderName}" at ${mkcolUrl}: ${message}`,
    );
  }
  if (!response.ok() && response.status() !== 405) {
    throw new Error(
      `Failed to create WebDAV folder "${folderName}": ${response.status()} ${response.statusText()}`,
    );
  }
};

/**
 * @deprecated Use createSyncFolder instead
 */
export const createWebDavFolder = async (
  request: APIRequestContext,
  folderName: string,
): Promise<void> => createSyncFolder(request, folderName);

/**
 * Creates a new browser context and page for sync testing.
 * Handles app initialization and auto-accepts fresh client sync confirmations.
 *
 * @param browser - Playwright Browser instance
 * @param baseURL - Base URL for the app
 * @param acceptedConfirms - Exact extra confirmations the test deliberately triggers
 * @param initScript - Extra init script run before the app boots, e.g. a native bridge stub
 * @param installClock - Install test timers before the app creates native timers
 * @returns Object with context and page
 */
export const setupSyncClient = async (
  browser: Browser,
  baseURL: string | undefined,
  acceptedConfirms: readonly RegExp[] = [],
  initScript?: () => void,
  installClock = false,
): Promise<{ context: BrowserContext; page: Page }> => {
  // A context created here does not inherit the config's user agent; the app
  // needs PLAYWRIGHT in it to start with every app feature on (as in the
  // regular suite) instead of the new-install set.
  const context = await browser.newContext({
    baseURL,
    userAgent: 'PLAYWRIGHT WEBDAV-SYNC-CLIENT',
  });
  const page = await context.newPage();
  if (installClock) {
    await page.clock.install();
  }
  const pageErrors = attachPageErrorCollector(page, 'WebDAV sync client');
  installDevErrorDialogHandler(page, 'WebDAV sync client');
  guardContextCloseWithRuntimeErrorCheck(context, pageErrors, 'WebDAV sync client');

  // Skip onboarding, hints, and example tasks before the app boots.
  // This runs before any page JavaScript, so Angular sees the flags immediately.
  await page.addInitScript(() => {
    localStorage.setItem('SUP_ONBOARDING_PRESET_DONE', 'true');
    localStorage.setItem('SUP_ONBOARDING_HINTS_DONE', 'true');
    localStorage.setItem('SUP_IS_SHOW_TOUR', 'true');
    localStorage.setItem('SUP_EXAMPLE_TASKS_CREATED', 'true');
  });
  if (initScript) {
    await page.addInitScript(initScript);
  }

  // Auto-accept only the native confirmation for a genuinely fresh client.
  // This handler lives for the page lifetime, so broad words such as "sync" or
  // "remote" would also authorize later destructive repair/overwrite prompts.
  page.on('dialog', async (dialog) => {
    const message = dialog.message();
    if (
      dialog.type() === 'beforeunload' ||
      message.startsWith('Throw an error for error?') ||
      (dialog.type() === 'alert' && message.startsWith('devERR:'))
    ) {
      return;
    }

    if (dialog.type() === 'confirm') {
      const isExpectedDialog = [FRESH_CLIENT_CONFIRM, ...acceptedConfirms].some(
        (pattern) => pattern.test(normalizeDialogMessage(message)),
      );

      if (!isExpectedDialog) {
        console.error(`[E2E] Unexpected confirm dialog: "${message}"`);
        await dialog.dismiss();
        throw new Error(
          `Unexpected confirm dialog message: "${message}". ` +
            `Expected fresh client sync confirmation.`,
        );
      }

      console.log(`Auto-accepting confirm dialog: ${message}`);
      await dialog.accept();
      return;
    }

    await dialog.dismiss();
    throw new Error(
      `Unexpected ${dialog.type()} dialog: "${message}". ` +
        'Only the fresh-client confirmation is expected.',
    );
  });

  await page.goto('/');
  await waitForAppReady(page);
  return { context, page };
};

/**
 * @deprecated Use setupSyncClient instead
 */
export const setupClient = setupSyncClient;

type TerminalSyncState =
  | { kind: 'success' }
  | { kind: 'conflict' }
  | { kind: 'error'; message: string }
  | null;

const readTerminalSyncState = async (
  page: Page,
  syncPage: SyncPage,
  allowResponseOnlyCompletion: boolean,
): Promise<TerminalSyncState> => {
  // Error and conflict states can coexist with the old success icon, so they
  // must always win over the success check below.
  if (await syncPage.syncErrorIcon.isVisible().catch(() => false)) {
    return { kind: 'error', message: 'sync error icon is visible' };
  }

  const snackBars = page.locator('.mat-mdc-snack-bar-container');
  const snackBarTexts = await snackBars.allInnerTexts().catch(() => []);
  const errorText = snackBarTexts.find((text) =>
    /\b(error|failed?|failure|unable)\b|could not/i.test(text),
  );
  if (errorText) {
    return { kind: 'error', message: errorText };
  }

  const conflictDialog = page.locator('dialog-sync-conflict');
  if (await conflictDialog.isVisible().catch(() => false)) {
    return { kind: 'conflict' };
  }

  const conflictMatDialog = page.locator('mat-dialog-container', {
    hasText: 'Conflicting Data',
  });
  if (await conflictMatDialog.isVisible().catch(() => false)) {
    return { kind: 'conflict' };
  }

  const [spinnerVisible, confirmedIconVisible] = await Promise.all([
    syncPage.syncSpinner.isVisible().catch(() => false),
    syncPage.syncConfirmedIcon.isVisible().catch(() => false),
  ]);
  if (!spinnerVisible && (confirmedIconVisible || allowResponseOnlyCompletion)) {
    return { kind: 'success' };
  }

  return null;
};

/**
 * Waits for a newly-triggered provider request and then a terminal sync state.
 * Throws on error UI or timeout.
 *
 * @param page - Playwright page
 * @param syncPage - SyncPage instance
 * @param timeout - Maximum wait time in ms (default 30000)
 * @param options.allowResponseOnlyCompletion - Require the remote-confirmed state
 * by default. Conflict resolution paths may opt into a stable idle state after the
 * witnessed response because those actions do not expose a reliable terminal
 * state. Such callers must assert the exact resulting state.
 * @param options.expectConflict - The whole-dataset conflict dialog is a
 * terminal state only for callers that expect it: they get 'conflict' back and
 * resolve the dialog themselves. For everyone else the dialog fails the wait,
 * so a spurious conflict cannot pass as a completed sync.
 * @returns 'success' | 'conflict' | void
 */
export const waitForSyncComplete = async (
  page: Page,
  syncPage: SyncPage,
  timeout: number = 30000,
  options: { allowResponseOnlyCompletion?: boolean; expectConflict?: boolean } = {},
): Promise<'success' | 'conflict' | void> => {
  const startTime = Date.now();
  const allowResponseOnlyCompletion = options.allowResponseOnlyCompletion ?? false;

  // Ensure sync button is visible first
  await expect(syncPage.syncBtn).toBeVisible({ timeout: 10000 });

  const responseTimeout = Math.max(1, timeout - (Date.now() - startTime));
  await syncPage.waitForTriggeredSyncResponse(responseTimeout);

  const terminalTimeout = Math.max(1, timeout - (Date.now() - startTime));
  const terminalState: { value: TerminalSyncState } = { value: null };
  let consecutiveSuccessChecks = 0;

  try {
    await expect
      .poll(
        async () => {
          const state = await readTerminalSyncState(
            page,
            syncPage,
            allowResponseOnlyCompletion,
          );
          if (state?.kind === 'success') {
            consecutiveSuccessChecks++;
            terminalState.value =
              consecutiveSuccessChecks >= 3 ? state : terminalState.value;
          } else {
            consecutiveSuccessChecks = 0;
            terminalState.value = state;
          }
          return terminalState.value?.kind ?? 'pending';
        },
        {
          timeout: terminalTimeout,
          message: 'Expected sync to reach a terminal success, conflict, or error state',
        },
      )
      .not.toBe('pending');
  } finally {
    // Consume the witness on EVERY exit, including a poll timeout. A resolved
    // witness left behind would satisfy the next wait instantly — the exact
    // stale-cycle false positive this contract exists to prevent.
    syncPage.completeTriggeredSyncCycle();
  }

  const state = terminalState.value;
  if (!state) {
    throw new Error(`Sync timeout after ${timeout}ms: no terminal state appeared`);
  }
  if (state.kind === 'error') {
    throw new Error(`Sync failed with error: ${state.message}`);
  }
  if (state.kind === 'conflict') {
    recordSyncAudit('webdav:conflict-returned');
    if (!options.expectConflict) {
      throw new Error(
        'Sync stopped at the whole-dataset conflict dialog. Pass { expectConflict: true } ' +
          'if the test expects it; otherwise this is the regression the test should catch.',
      );
    }
    return 'conflict';
  }

  if (allowResponseOnlyCompletion) {
    const confirmed = await syncPage.syncConfirmedIcon.isVisible().catch(() => false);
    if (!confirmed) {
      recordSyncAudit('webdav:response-only-completion');
    }
  }

  return 'success';
};

/**
 * @deprecated Use waitForSyncComplete instead
 */
export const waitForSync = async (
  page: Page,
  syncPage: SyncPage,
): Promise<'success' | 'conflict' | void> => waitForSyncComplete(page, syncPage);

/**
 * While sync is off, the sync button opens the browser sign-in dialog instead
 * of the settings. Continues to the settings from either, so provider setup
 * helpers work on fresh and on configured clients.
 */
export const passSyncSignInDialog = async (page: Page): Promise<void> => {
  const signIn = page.locator('dialog-sync-setup');
  const settings = page.locator('dialog-sync-cfg');
  await expect(signIn.or(settings)).toBeVisible({ timeout: 10000 });
  if (await signIn.isVisible()) {
    await signIn.locator('.e2e-other-sync-options').click();
  }
  await settings.waitFor({ state: 'visible', timeout: 10000 });
};

/**
 * Fills both fields of the open change-password dialog and returns its enabled
 * confirm button.
 *
 * The dialog moves focus to its first field when it finishes opening, so a
 * concurrent fill() of the second field can type into the first one. fill() can
 * also resolve before ngModel commits the value. Both leave the confirm button
 * disabled, so refill both fields until it is enabled.
 */
export const fillChangePasswordDialog = async (
  dialog: Locator,
  password: string,
): Promise<Locator> => {
  const confirmBtn = dialog.locator('button[mat-flat-button][color="warn"]');
  await expect(async () => {
    for (const name of ['newPassword', 'confirmPassword']) {
      const input = dialog.locator(`input[name="${name}"]`);
      await input.fill(password);
      await input.blur(); // Trigger ngModel update
    }
    await expect(confirmBtn).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 10000 });
  return confirmBtn;
};

/**
 * Completes the optional overwrite-warning step of the ordinary sync conflict
 * dialog. The warning is conditional on the measured change counts, so wait
 * for either that exact dialog or the parent conflict dialog closing instead
 * of probing for a fixed delay and silently swallowing the result.
 */
export const confirmSyncConflictOverwriteIfShown = async (
  page: Page,
  conflictDialog: Locator,
): Promise<void> => {
  // Both wordings must match: OVERWRITE_WARNING (known counts) says
  // "overwrite", OVERWRITE_WARNING_UNKNOWN says "replace the entire … dataset".
  const overwriteConfirm = page
    .locator('dialog-confirm')
    .filter({ hasText: /WARNING:[\s\S]*(overwrit|replace)/i });

  await expect
    .poll(
      async () => {
        if (await overwriteConfirm.isVisible().catch(() => false)) {
          return 'confirm';
        }
        if (!(await conflictDialog.isVisible().catch(() => false))) {
          return 'closed';
        }
        return 'pending';
      },
      {
        timeout: 5000,
        message: 'Expected the sync conflict to close or show its overwrite warning',
      },
    )
    .not.toBe('pending');

  if (await overwriteConfirm.isVisible().catch(() => false)) {
    await overwriteConfirm.locator('[e2e="confirmBtn"]').click();
  }
  await expect(conflictDialog).toBeHidden({ timeout: 5000 });
};

/**
 * Waits for archive operations to complete and persist.
 * Archive operations (finish day, archive task) involve async IndexedDB writes
 * that may not complete immediately. This helper ensures state is stable before proceeding.
 *
 * @param page - Playwright page instance
 * @param waitMs - Time to wait in milliseconds (default: 1000ms)
 */
export const waitForArchivePersistence = async (
  page: Page,
  waitMs: number = 1000,
): Promise<void> => {
  // Wait for IndexedDB operations to complete
  await page.waitForTimeout(waitMs);

  // Additional check: wait for any pending micro-tasks/animations
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
};

/**
 * Simulates network failure by aborting all WebDAV requests.
 * Useful for testing offline/error scenarios.
 */
export const simulateNetworkFailure = async (page: Page): Promise<void> => {
  await page.route('**/127.0.0.1:2345/**', (route) => route.abort('connectionfailed'));
};

/**
 * Restores network by removing WebDAV request interception.
 */
export const restoreNetwork = async (page: Page): Promise<void> => {
  await page.unroute('**/127.0.0.1:2345/**');
};

/**
 * Safely close multiple browser contexts with proper error handling
 * for Playwright trace file race conditions.
 *
 * When tests pass on retry with `trace: 'retain-on-failure'`, trace files
 * may still be writing asynchronously while context disposal happens synchronously.
 * This causes ENOENT errors that fail otherwise-passing tests.
 *
 * @param contexts - Browser contexts to close (null/undefined values are ignored)
 */
export const closeContextsSafely = async (
  ...contexts: (BrowserContext | null | undefined)[]
): Promise<void> => {
  for (const context of contexts) {
    if (!context) continue;
    try {
      await context.close();
    } catch (error) {
      if (error instanceof Error) {
        const ignorableErrors = [
          'ENOENT',
          'Target page, context or browser has been closed',
          'Protocol error',
          'End of central directory record',
        ];
        if (!ignorableErrors.some((msg) => error.message.includes(msg))) {
          throw error;
        }
        // Silently ignore trace-related cleanup errors
      }
    }
  }
};
