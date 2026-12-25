import type { BrowserWindow } from 'electron';

// In a container without a GPU, painting took about 650 ms after loading. This
// leaves slower machines some room.
export const PAINT_FALLBACK_MS = 2000;

/**
 * Runs `onReady` once the hidden window has painted (`ready-to-show`).
 *
 * On Wayland without GPU acceleration that event may never come: a hidden
 * window gets no second frame there, so if the page was still empty in the
 * first one, the app keeps running without a window. In that case `onReady`
 * runs a moment after the page has loaded.
 */
export const onceReadyToShow = (
  win: BrowserWindow,
  onReady: () => void,
  isWayland: boolean,
): void => {
  let isDone = false;
  const run = (): void => {
    if (!isDone) {
      isDone = true;
      onReady();
    }
  };

  win.once('ready-to-show', run);

  if (isWayland) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        // Already visible: opened from the tray, which also lets it paint
        if (!win.isDestroyed() && !win.isVisible()) {
          run();
        }
      }, PAINT_FALLBACK_MS);
    });
  }
};
