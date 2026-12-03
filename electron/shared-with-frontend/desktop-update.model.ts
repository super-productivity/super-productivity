// This bridge deliberately exposes no engine objects, feed URLs or installer paths.
export type DesktopUpdateCapability =
  | 'self-install'
  | 'manual-download'
  | 'package-manager'
  | 'externally-managed'
  | 'disabled'
  | 'unavailable';

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'preparingInstall'
  | 'nativeHandoffPending'
  | 'nativeHandoffUncertain'
  | 'error';

export interface DesktopUpdateState {
  revision: number;
  resultId: number;
  capability: DesktopUpdateCapability;
  isAutomaticCheckEnabled: boolean;
  isAutomaticDownloadEnabled: boolean;
  downloadPercent?: number;
  status: DesktopUpdateStatus;
  version?: string;
  isUserTriggered?: boolean;
}

export const EMPTY_DESKTOP_UPDATE_STATE: DesktopUpdateState = {
  revision: 0,
  resultId: 0,
  capability: 'unavailable',
  isAutomaticCheckEnabled: false,
  isAutomaticDownloadEnabled: false,
  status: 'idle',
};

export const canCheckDesktopUpdates = (capability: DesktopUpdateCapability): boolean =>
  capability === 'self-install' ||
  capability === 'manual-download' ||
  capability === 'package-manager';
