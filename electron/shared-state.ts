/**
 * Shared state module for Electron main process
 * Provides a single source of truth for application-wide flags
 */

// Irreversible for this process: native updater callbacks may still arrive
// after an error. Never recreate an editable renderer until a fresh launch.
let isDesktopUpdateHandoff = false;
let isDesktopUpdateNativeQuitAllowed = false;
export const getIsDesktopUpdateHandoff = (): boolean => isDesktopUpdateHandoff;
export const beginDesktopUpdateHandoff = (): void => {
  isDesktopUpdateHandoff = true;
};
export const allowDesktopUpdateNativeQuit = (): void => {
  if (isDesktopUpdateHandoff) isDesktopUpdateNativeQuitAllowed = true;
};
export const getIsDesktopUpdateNativeQuitAllowed = (): boolean =>
  isDesktopUpdateNativeQuitAllowed;

let isQuiting = false;
let isLocked = false;
let isMinimizeToTray = false;
let isTrayShowCurrentTask = false;
let isTrayShowCurrentCountdown = false;

export const getIsQuiting = (): boolean => isQuiting;

export const setIsQuiting = (value: boolean): void => {
  isQuiting = value;
};

export const getIsLocked = (): boolean => isLocked;

export const setIsLocked = (value: boolean): void => {
  isLocked = value;
};

export const getIsMinimizeToTray = (): boolean => isMinimizeToTray;

export const setIsMinimizeToTray = (value: boolean): void => {
  isMinimizeToTray = value;
};

export const getIsTrayShowCurrentTask = (): boolean => isTrayShowCurrentTask;

export const setIsTrayShowCurrentTask = (value: boolean): void => {
  isTrayShowCurrentTask = value;
};

export const getIsTrayShowCurrentCountdown = (): boolean => isTrayShowCurrentCountdown;

export const setIsTrayShowCurrentCountdown = (value: boolean): void => {
  isTrayShowCurrentCountdown = value;
};
