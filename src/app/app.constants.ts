import { InjectionToken } from '@angular/core';
import { IS_ANDROID_WEB_VIEW, IS_F_DROID_APP } from './util/is-android-web-view';
import { IS_IOS_NATIVE } from './util/is-native-platform';

// Other Electron apps can embed the web app without our preload bridge.
export const IS_ELECTRON =
  navigator.userAgent.toLowerCase().indexOf(' electron/') > -1 && !!window.ea;

/**
 * Injection token for IS_ELECTRON to enable testing.
 * New DI-tested effects/services should prefer this token over the IS_ELECTRON
 * constant to ensure testability and prevent logic drift.
 */
export const IS_ELECTRON_TOKEN = new InjectionToken<boolean>('IS_ELECTRON', {
  providedIn: 'root',
  factory: () => IS_ELECTRON,
});
// effectively IS_BROWSER
export const IS_WEB_BROWSER = !IS_ELECTRON && !IS_ANDROID_WEB_VIEW;
// Only GNOME+Wayland force-disables the custom title bar (the Window-Controls-
// Overlay won't render there). Mirrors electron/common.const.ts so the renderer
// and main process agree. See global-theme.service.ts / main-window.ts.
// (window.ea.isGnomeDesktop() still exists on the bridge for plugin use.)
export const IS_GNOME_WAYLAND = IS_ELECTRON && window.ea.isGnomeWayland();
// True only inside the Electron build — preload exposes process.arch.
// Web builds can't reliably distinguish Apple Silicon from Intel and stay false.
export const IS_APPLE_SILICON = IS_ELECTRON && window.ea.isAppleSilicon();
interface DonationUiPlatformContext {
  isIosNative: boolean;
  isElectron: boolean;
  isMacOS: boolean;
  isAndroidWebView: boolean;
  isFDroid: boolean;
}

export const isDonationUiRestricted = ({
  isIosNative,
  isElectron,
  isMacOS,
  isAndroidWebView,
  isFDroid,
}: DonationUiPlatformContext): boolean =>
  isIosNative || (isElectron && isMacOS) || (isAndroidWebView && !isFDroid);

// The app stores forbid donation/contribution links that route around their own
// payment system: Apple's App Store guidelines (3.1.1) and Google Play's Payments
// policy. Apply the restriction to every macOS Electron build so App Store,
// direct-download and local review behavior cannot diverge based on the unreliable
// process.mas signal. On Android only F-Droid keeps the links: the APK on GitHub
// releases is the Google Play build.
export const IS_DONATION_UI_RESTRICTED = isDonationUiRestricted({
  isIosNative: IS_IOS_NATIVE,
  isElectron: IS_ELECTRON,
  isMacOS: IS_ELECTRON && window.ea.isMacOS(),
  isAndroidWebView: IS_ANDROID_WEB_VIEW,
  isFDroid: IS_F_DROID_APP,
});

export const IS_DONATION_UI_RESTRICTED_TOKEN = new InjectionToken<boolean>(
  'IS_DONATION_UI_RESTRICTED',
  {
    providedIn: 'root',
    factory: () => IS_DONATION_UI_RESTRICTED,
  },
);

export const TRACKING_INTERVAL = 1000;

export const DRAG_DELAY_FOR_TOUCH = 500;

// User docs on the website (built from docs/wiki/ and docs/public/). Never add
// query params (utm, version, locale): they would turn a help link into telemetry.
export const DOCS_URL = 'https://super-productivity.com/docs/';

// Maximum wall-clock gap credited on iOS resume when the WebView was suspended
// in the background. Larger gaps are capped to this value so an overnight
// charge can't silently add 8 h to the active task.
export const MOBILE_BACKGROUND_IDLE_CAP_MS = 4 * 60 * 60 * 1000;

// Maximum wall-clock gap credited to generic tick$ consumers (running
// stopwatch counters, break tracking) when the Android tick interval — paused
// while backgrounded (#8243) — restarts on resume. Deliberately more generous
// than the iOS cap above (a stopwatch left running through a workday away
// from the app keeps counting): unlike iOS, the active task is unaffected by
// this cap either way, since it reconciles from the native foreground-service
// counter.
export const ANDROID_BACKGROUND_TICK_CAP_MS = 8 * 60 * 60 * 1000;

// How long the "task deleted" snack offers UNDO. The remote-issue delete in
// issue-two-way-sync.effects.ts waits this out before firing, so that an UNDO
// cancels it. Both sites must read this value: if the snack ever outlives the
// defer, UNDO is live after the remote issue is already gone.
export const TASK_DELETE_UNDO_WINDOW_MS = 5000;

// The snack's UNDO stays clickable longer than its duration. The grace covers
// SnackService's 100ms open debounce, MatSnackBar arming the duration only
// after its enter animation (up to 200ms), the button staying live through the
// exit animation (up to 200ms) and timer jitter.
export const REMOTE_ISSUE_DELETE_DEFER_MS = TASK_DELETE_UNDO_WINDOW_MS + 1000;

// TODO use
// const CORS_SKIP_EXTRA_HEADER_PROP = 'sp_cors_skip' as const;
// export const CORS_SKIP_EXTRA_HEADERS: { [name: string]: string } = IS_ANDROID_WEB_VIEW
//   ? ({
//       [CORS_SKIP_EXTRA_HEADER_PROP]: 'true',
//     } as const)
//   : {};
export const CORS_SKIP_EXTRA_HEADERS: { [name: string]: string } = IS_ANDROID_WEB_VIEW
  ? {}
  : {};

export enum BodyClass {
  isElectron = 'isElectron',
  isWeb = 'isWeb',
  isMac = 'isMac',
  isNoMac = 'isNoMac',
  isNoFirefox = 'isNoFirefox',
  isExtension = 'isExtension',
  isAdvancedFeatures = 'isAdvancedFeatures',
  isNoAdvancedFeatures = 'isNoAdvancedFeatures',
  isTouchOnly = 'isTouchOnly',
  isNoTouchOnly = 'isNoTouchOnly',

  isTouchPrimary = 'isTouchPrimary',
  isMousePrimary = 'isMousePrimary',
  isLightTheme = 'isLightTheme',
  isDarkTheme = 'isDarkTheme',
  isDisableBackgroundTint = 'isDisableBackgroundTint',
  isDisableAnimations = 'isDisableAnimations',
  isObsidianStyleHeader = 'isObsidianStyleHeader',
  isVerticalActionBar = 'isVerticalActionBar',
  isDataImportInProgress = 'isDataImportInProgress',
  hasBgImage = 'hasBgImage',
  hasMobileBottomNav = 'hasMobileBottomNav',

  isAndroidKeyboardShown = 'isAndroidKeyboardShown',
  isAndroidKeyboardHidden = 'isAndroidKeyboardHidden',
  isFullScreen = 'isFullScreen',
  isAddTaskBarOpen = 'isAddTaskBarOpen',
  isDraggingMiddleTask = 'isDraggingMiddleTask',
  isMaterialSymbolsLoaded = 'isMaterialSymbolsLoaded',
  hasAndroidWebViewTextZoom = 'hasAndroidWebViewTextZoom',

  // iOS-specific classes
  isIOS = 'isIOS',
  isIOSWebKit = 'isIOSWebKit',
  isIPad = 'isIPad',
  isNativeMobile = 'isNativeMobile',
  isKeyboardVisible = 'isKeyboardVisible',
}

export enum HelperClasses {
  isHideForAdvancedFeatures = 'isHideForAdvancedFeatures',
  isHideForNoAdvancedFeatures = 'isHideForNoAdvancedFeatures',
}

/* eslint-disable @typescript-eslint/naming-convention */
export enum THEME_COLOR_MAP {
  'light-blue' = '#03a9f4',
  'pink' = '#e91e63',
  'indigo' = '#3f51b5',
  'purple' = '#9c27b0',
  'deep-purple' = '#673ab7',
  'blue' = '#2196f3',
  'cyan' = '#00bcd4',
  'teal' = '#009688',
  'green' = '#4caf50',
  'light-green' = '#8bc34a',
  'lime' = '#cddc39',
  'yellow' = '#ffeb3b',
  'amber' = '#ffc107',
  'orange' = '#ff9800',
  'deep-orange' = '#ff5722',
  'brown' = '#795548',
  'grey' = '#9e9e9e',
  'blue-grey' = '#607d8b',
}

export const HANDLED_ERROR_PROP_STR = 'HANDLED_ERROR_PROP';

/**
 * Constants representing history state keys.
 * Used in the `window.history.pushState/replaceState` methods when opening an overlay
 * that can later be closed by pressing the "back" button in the browser or mobile app.
 *
 * ATTENTION: `window.history.state` can be `null`.
 * Always use optional chaining: `window.history.state?.[HISTORY_STATE.MOBILE_NAVIGATION]`
 */
export const HISTORY_STATE = {
  MOBILE_NAVIGATION: 'mobileSideNav',
  TASK_DETAIL_PANEL: 'taskDetailPanel',
  DIALOG_FULLSCREEN_MARKDOWN: 'dialogFullscreenMarkdown',
  NOTES: 'notes',
};
