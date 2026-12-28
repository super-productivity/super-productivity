const SYNC_WINDOW_POLL_MS = 100;

/**
 * Resolves once the sync window is closed. Polls the live signal instead of
 * `isInSyncWindow$`: toObservable() replays a stale `false` right after
 * openSyncWindow() (e.g. on Android resume), which turns a
 * `do { await isInSyncWindow$ false } while (isInSyncWindow())` re-check into a
 * microtask spin that freezes the WebView, and it emits nothing for an
 * open/close round trip inside one task, which would stall the wait.
 *
 * Callers that must act while the window is closed re-check synchronously
 * after the await: `do { await waitUntilOutsideSyncWindow(…) } while (…)`.
 */
export const waitUntilOutsideSyncWindow = async (
  isInSyncWindow: () => boolean,
): Promise<void> => {
  while (isInSyncWindow()) {
    await new Promise((resolve) => setTimeout(resolve, SYNC_WINDOW_POLL_MS));
  }
};
