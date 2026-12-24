import { type Page } from '@playwright/test';

const DEFAULT_ROUTE_REGEX = /#\/(tag|project)\/.+\/tasks/;

type WaitForAppReadyOptions = {
  /**
   * Additional selector that should be visible before returning.
   */
  selector?: string;
  /**
   * Whether to wait for a work-view style route.
   */
  ensureRoute?: boolean;
  /**
   * Custom route regex if ensureRoute is enabled.
   */
  routeRegex?: RegExp;
};

export const skipOnboardingForE2E = (): void => {
  // Playwright's addInitScript runs in every frame, including iframes the app
  // creates with a `data:` URL (e.g. plugin-index destroys its iframe by
  // swapping in `data:text/html,<html><body></body></html>`). data: URLs have
  // an opaque origin and accessing localStorage throws SecurityError, which
  // the runtime-error collector would surface as a test failure.
  try {
    localStorage.setItem('SUP_ONBOARDING_PRESET_DONE', 'true');
    localStorage.setItem('SUP_ONBOARDING_HINTS_DONE', 'true');
    localStorage.setItem('SUP_IS_SHOW_TOUR', 'true');
    localStorage.setItem('SUP_EXAMPLE_TASKS_CREATED', 'true');
  } catch {
    // No localStorage in this frame (data:/sandboxed); the host frame already ran us.
  }
};

/**
 * Dismiss up to `maxAttempts` blocking confirmation dialogs.
 * Some app flows show chained dialogs (e.g., pre-migration + data-repair)
 * that must be dismissed before the app shell becomes interactive.
 */
const dismissBlockingDialogs = async (page: Page, maxAttempts = 3): Promise<void> => {
  const dialogConfirmBtn = page.locator('dialog-confirm button[e2e="confirmBtn"]');
  // A rendered route without a loader or confirmation dialog needs no grace period.
  // Require routed content: the empty shell can appear before startup dialogs.
  const readyRoute = page.locator(
    'body:not(:has(.loading-full-page-wrapper:visible)):not(:has(dialog-confirm:visible)) ' +
      '.route-wrapper > :not(router-outlet):visible',
  );
  for (let i = 0; i < maxAttempts; i++) {
    try {
      // After dismissing a dialog, preserve the grace period for chained dialogs.
      const nextReadyElement =
        i === 0
          ? dialogConfirmBtn.filter({ visible: true }).or(readyRoute)
          : dialogConfirmBtn;
      await nextReadyElement.first().waitFor({
        state: 'visible',
        timeout: 2000,
      });
      if (!(await dialogConfirmBtn.isVisible())) return;
      await dialogConfirmBtn.click();
      await page.waitForTimeout(500);
    } catch {
      break;
    }
  }
};

/**
 * Simplified wait that relies on Playwright's auto-waiting.
 * Previously used Angular testability API to check Zone.js stability.
 * Now just checks DOM readiness - Playwright handles element actionability.
 *
 * Experiment showed: Angular stability checks not needed for most UI tests.
 * Playwright's auto-waiting (before click, fill, assertions) is sufficient.
 */
export const waitForAngularStability = async (
  page: Page,
  timeout = 3000,
): Promise<void> => {
  await page.waitForFunction(
    () =>
      document.readyState === 'complete' && !!document.querySelector('.route-wrapper'),
    { timeout },
  );
};

/**
 * Shared helper to wait until the application shell and Angular are ready.
 * Optimized for speed - removed networkidle wait and redundant checks.
 *
 * Note: The app shows a loading screen while initial sync and data load completes.
 * This screen hides the .route-wrapper, so we must wait for loading to complete first.
 */
export const waitForAppReady = async (
  page: Page,
  options: WaitForAppReadyOptions = {},
): Promise<void> => {
  const { selector, ensureRoute = true, routeRegex = DEFAULT_ROUTE_REGEX } = options;

  // Wait for initial page load
  await page.waitForLoadState('domcontentloaded');

  // Handle any blocking dialogs (pre-migration, confirmation, etc.)
  // These dialogs block app until dismissed
  await dismissBlockingDialogs(page);

  // Wait for the loading screen to disappear (if visible).
  // The app shows `.loading-full-page-wrapper` while syncing/importing data.
  const loadingWrapper = page.locator('.loading-full-page-wrapper');
  try {
    const isLoadingVisible = await loadingWrapper.isVisible().catch(() => false);
    if (isLoadingVisible) {
      await loadingWrapper.waitFor({ state: 'hidden', timeout: 30000 });
    }
  } catch {
    // Loading screen might not appear at all - that's fine
  }

  // Wait for route to match (if required)
  // Use longer timeout with retry for slow-loading apps (especially second client)
  if (ensureRoute) {
    try {
      await page.waitForURL(routeRegex, { timeout: 20000 });
    } catch {
      // If route doesn't match, try refreshing once and waiting again
      console.log('[waitForAppReady] Route timeout, attempting reload...');
      await page.reload();
      await page.waitForLoadState('domcontentloaded');
      await page.waitForURL(routeRegex, { timeout: 15000 });
    }
  }

  // Re-check loading screen (may appear after initial check during Angular bootstrap)
  const loadingRecheck = page.locator('.loading-full-page-wrapper');
  const isStillLoading = await loadingRecheck.isVisible().catch(() => false);
  if (isStillLoading) {
    await loadingRecheck.waitFor({ state: 'hidden', timeout: 30000 });
  }

  // Wait for main route wrapper to be visible (indicates app shell loaded)
  try {
    await page
      .locator('.route-wrapper')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });
  } catch {
    // Safety net: reload and retry if app got stuck
    console.log(
      '[waitForAppReady] .route-wrapper not visible after 15s, attempting reload...',
    );
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await dismissBlockingDialogs(page);
    const rl = page.locator('.loading-full-page-wrapper');
    if (await rl.isVisible().catch(() => false)) {
      await rl.waitFor({ state: 'hidden', timeout: 30000 });
    }
    if (ensureRoute) {
      await page.waitForURL(routeRegex, { timeout: 15000 });
    }
    await page
      .locator('.route-wrapper')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 });
  }

  // Wait for optional selector
  if (selector) {
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: 8000 });
  }

  await waitForAngularStability(page).catch(() => {});

  // Small buffer to ensure animations settle.
  // Check if page is still open before waiting (handles test timeout scenarios)
  if (!page.isClosed()) {
    await page.waitForTimeout(200);
  }
};

/**
 * Wait for local state changes to persist before triggering sync.
 * This ensures IndexedDB writes have completed after UI state changes.
 * Uses Angular stability + networkidle as indicators that async operations have settled.
 *
 * Note: IndexedDB writes happen asynchronously outside of Angular's zone and network
 * requests, so we add an explicit delay after stability checks to ensure persistence
 * completes before operations like page reload.
 */
export const waitForStatePersistence = async (page: Page): Promise<void> => {
  // Check if page is still open
  if (page.isClosed()) {
    return;
  }
  // Wait for Angular to become stable (async operations complete)
  await waitForAngularStability(page, 3000).catch(() => {});
  // Wait for any pending network requests to complete
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  // Additional delay for IndexedDB writes to complete (they happen outside Angular zone)
  // The operation log effects use concatMap which serializes writes, but the actual
  // IndexedDB transaction may still be pending when Angular reports stability.
  // Reduced from 500ms to 200ms as a minimal safety buffer - Angular stability check
  // already ensures most async work is complete.
  if (!page.isClosed()) {
    await page.waitForTimeout(200);
  }
};

/**
 * Wait until every captured op is written to IndexedDB. Ops are written
 * asynchronously, so a reload right after a change can drop the last ones.
 * Needs the E2E helpers that non-production builds expose in `main.ts`.
 */
export const flushPendingWrites = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    const helpers = (
      window as unknown as {
        __e2eTestHelpers?: { flushPendingWrites: () => Promise<unknown> };
      }
    ).__e2eTestHelpers;
    if (!helpers) {
      throw new Error('E2E test helpers are not exposed');
    }
    await helpers.flushPendingWrites();
  });
};

/**
 * Wait until every open `mat-menu` panel has finished its enter animation.
 *
 * The panel scales from 0.8 to 1 over 120ms, so every item slides down while it
 * runs. Playwright's own stability check can pass inside that window, and then
 * the click lands on the right item but leaves the cursor parked where the item
 * *above* ends up once the panel settles. Material opens that item's submenu on
 * the resulting `mouseenter` and closes the one we just opened, which is how the
 * "Toggle Tags" submenu got replaced by the estimate submenu mid-test (#9880).
 *
 * In the panel's first frame the animation is pending and `transform` still reads
 * `none`, so the running animations are checked too.
 *
 * On touch contexts it also waits out the touch guard, which silently drops
 * taps on a menu item within 300ms of its panel opening (#4436, see
 * `mat-menu-touch-monkey-patch.ts`). The panel animation can settle inside that
 * window, so a tap right after it was swallowed and the test failed on the
 * missing side effect. The panel carries `data-menu-open-time` only when the
 * guard is installed, so desktop runs don't wait.
 *
 * Call this after opening a menu and before clicking anything inside it.
 */
export const waitForMenuSettled = async (page: Page, timeout = 5000): Promise<void> => {
  await page.waitForFunction(
    () => {
      const panels = Array.from(document.querySelectorAll('.mat-mdc-menu-panel'));
      return (
        panels.length > 0 &&
        panels.every((panel) => {
          const { transform } = getComputedStyle(panel);
          const openTime = Number(panel.getAttribute('data-menu-open-time') ?? 0);
          return (
            (transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)') &&
            panel.getAnimations().length === 0 &&
            Date.now() - openTime >= 300
          );
        })
      );
    },
    undefined,
    { timeout },
  );
};

/**
 * Wait until every open dialog has finished its open animation.
 *
 * A dialog grows from 80% to full size, and Playwright's stability check can pass
 * before the first frame of that. The press then lands on the button while the
 * release misses it, because the button has moved: no click fires and the dialog
 * stays open.
 *
 * Call this after opening a dialog and before clicking anything inside it.
 */
export const waitForDialogSettled = async (page: Page, timeout = 5000): Promise<void> => {
  await page.waitForFunction(
    () => {
      const dialogs = Array.from(document.querySelectorAll('mat-dialog-container'));
      return (
        dialogs.length > 0 &&
        dialogs.every(
          (dialog) =>
            dialog.classList.contains('mdc-dialog--open') &&
            !dialog.classList.contains('mdc-dialog--opening') &&
            !dialog.querySelector('.mdc-dialog__container')?.getAnimations().length,
        )
      );
    },
    undefined,
    { timeout },
  );
};
