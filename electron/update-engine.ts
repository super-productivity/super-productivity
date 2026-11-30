import type { AppUpdater } from 'electron-updater';

/** Apply before any check: downloading never grants permission to install. */
export const configureUpdateEngine = (updater: AppUpdater): void => {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  // Start with full downloads; enable differential updates only with signed evidence.
  updater.disableDifferentialDownload = true;
  // Engine errors can contain paths, URLs and headers. The controller publishes
  // bounded reason codes instead of forwarding the engine's diagnostic logger.
  updater.logger = null;
};
