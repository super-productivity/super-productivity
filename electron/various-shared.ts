import { app, BrowserWindow } from 'electron';
import { info } from 'electron-log/main';
import { getWin, getWasMaximizedBeforeHide } from './main-window';
import { getWasFullScreen } from './window-full-screen-state';
import {
  getIsTaskWidgetAlwaysShow,
  getIsTaskWidgetUserForcedVisible,
  hideTaskWidget,
} from './task-widget/task-widget';
import { getIsMinimizeToTray, setIsQuiting } from './shared-state';
import { ensureIndicator } from './indicator';
import { IS_MAC } from './common.const';

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export function quitApp(): void {
  setIsQuiting(true);
  app.quit();
}

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export function showOrFocus(passedWin: BrowserWindow): void {
  // default to main winpc
  const win = passedWin || getWin();

  // sometimes when starting a second instance we get here although we don't want to
  if (!win) {
    info(
      'special case occurred when showOrFocus is called even though, this is a second instance of the app',
    );
    return;
  }

  // Preserve these before restore(): its synchronous unmaximize and
  // leave-full-screen events can clear them.
  const wasMaximized = getWasMaximizedBeforeHide();
  const wasFullScreen = getWasFullScreen();
  const isHiddenOrMinimized = !win.isVisible() || win.isMinimized();
  // Always show the window even if isVisible() is stale (#8448), but avoid
  // restoring an already-visible maximized or full-screen window just to bring
  // it to the front: restore() un-maximizes it and leaves full screen.
  const isMaximizedOrFullScreen = win.isMaximized() || win.isFullScreen();
  if (isHiddenOrMinimized || !isMaximizedOrFullScreen) {
    win.restore();
  }
  win.show();
  // macOS 手动缩放不一定触发 unmaximize；已显示的窗口应保留当前尺寸。
  // 仅在重新显示隐藏或最小化的窗口时应用保存的最大化状态。
  // maximize() on a full-screen window leaves full screen on X11.
  if (isHiddenOrMinimized && wasMaximized && !win.isFullScreen()) win.maximize();
  // After maximize(), so leaving full screen lands on the maximized window.
  // Also covers a --start-minimized window, which skipped it at creation.
  if (wasFullScreen && !win.isFullScreen()) win.setFullScreen(true);

  _hideTaskWidgetUnlessPinned();

  // focus window afterwards always
  setTimeout(() => {
    if (win.isDestroyed()) return;
    win.focus();
    // Ensure Chromium renderer also gets keyboard focus (electron#20464)
    if (!win.webContents.isDestroyed()) {
      win.webContents.focus();
    }
  }, 60);
}

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
function _hideTaskWidgetUnlessPinned(): void {
  // Hide task widget when main window is shown, unless the user explicitly
  // pinned it visible via the global shortcut.
  if (!getIsTaskWidgetAlwaysShow() && !getIsTaskWidgetUserForcedVisible()) {
    hideTaskWidget();
  }
}

/**
 * Bring the window to the front for a reminder when the user enabled
 * "focus window on reminder", without taking keyboard focus so typing in another
 * app doesn't land in SP. Windows' focus-stealing prevention ignores a plain
 * raise from a background app (#10410); a brief always-on-top toggle lifts the
 * window above others, and the taskbar button flashes until the user switches in.
 * macOS/Linux keep the regular showOrFocus behavior.
 */
// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export function raiseForReminder(passedWin: BrowserWindow): void {
  const win = passedWin || getWin();
  if (process.platform !== 'win32') {
    showOrFocus(win);
    return;
  }
  if (!win || win.isDestroyed()) {
    return;
  }

  // restore() (SC_RESTORE) is the only call that brings a minimized window back
  // in its pre-minimize state, maximized included; it may try to activate, but a
  // minimized window is in the background, where Windows' foreground lock blocks
  // activation. Otherwise showInactive() shows without activating (SW_SHOWNA
  // keeps a maximized window maximized); no maximize(), its SC_MAXIMIZE activates.
  if (win.isMinimized()) {
    win.restore();
  }
  win.showInactive();
  _hideTaskWidgetUnlessPinned();
  win.setAlwaysOnTop(true);
  win.moveTop();
  win.setAlwaysOnTop(false);

  if (!win.isFocused()) {
    win.flashFrame(true);
    win.once('focus', () => win.flashFrame(false));
  }
}

// One physical key press can fire this action several times in a row: Electron's
// globalShortcut auto-repeats while the key is held (X11 XGrabKey), and a held compositor
// key bound to `xdg-open superproductivity://toggle-visibility` spawns repeated launches.
// Without a guard the burst hides the window and immediately re-shows it — the #7114
// flicker. We debounce in BOTH directions (a repeat must never undo the first event's
// toggle) with a sliding quiet-gap: every event — even a swallowed one — extends the
// window, so a held key settles on a single toggle instead of oscillating. The gap has to
// exceed the OS/compositor auto-repeat *initial* delay (commonly 250–660 ms) or the first
// repeat slips through and flickers again; 750 ms covers typical setups while keeping a
// deliberate later re-press responsive.
const TOGGLE_VISIBILITY_REPEAT_GAP_MS = 750;
let lastToggleVisibilityEvent = 0;

/**
 * Show the window if it is hidden/unfocused, otherwise hide it. Shared by the
 * `globalShowHide` global shortcut and the `superproductivity://toggle-visibility`
 * protocol action so both entry points behave identically.
 */
// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
export function toggleWindowVisibility(passedWin: BrowserWindow): void {
  const win = passedWin || getWin();
  if (!win) {
    return;
  }

  const now = Date.now();
  const sinceLastMs = now - lastToggleVisibilityEvent;
  // Update on every event (even swallowed ones) so a held key keeps the gap alive.
  lastToggleVisibilityEvent = now;
  if (sinceLastMs < TOGGLE_VISIBILITY_REPEAT_GAP_MS) {
    return;
  }

  if (!win.isFocused()) {
    showOrFocus(win);
    return;
  }

  // Hide strategy differs by platform:
  // - macOS: the dock icon always remains after hide(), so the window stays reachable
  //   without any tray. Match the native Cmd+H gesture users expect from "show/hide".
  // - Windows/Linux: hide() removes the taskbar entry. Without a visible tray icon the
  //   window becomes unreachable (#7282). Only hide to tray when minimize-to-tray is
  //   enabled AND the tray was successfully (re)created; otherwise minimize so a taskbar
  //   handle remains as a safety net. blur() is a Windows focus workaround (electron#20464)
  //   and a no-op elsewhere.
  if (IS_MAC) {
    win.hide();
  } else if (getIsMinimizeToTray() && ensureIndicator()) {
    win.blur();
    win.hide();
  } else {
    win.minimize();
  }
}
