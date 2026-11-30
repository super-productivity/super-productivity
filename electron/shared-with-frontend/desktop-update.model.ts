// This bridge deliberately exposes no engine objects, feed URLs or installer paths.
export type DesktopUpdateCapability =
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
  | 'error';

export interface DesktopUpdateState {
  revision: number;
  resultId: number;
  capability: DesktopUpdateCapability;
  isAutomaticCheckEnabled: boolean;
  status: DesktopUpdateStatus;
  version?: string;
  isUserTriggered?: boolean;
}

export const EMPTY_DESKTOP_UPDATE_STATE: DesktopUpdateState = {
  revision: 0,
  resultId: 0,
  capability: 'unavailable',
  isAutomaticCheckEnabled: false,
  status: 'idle',
};

export const canCheckDesktopUpdates = (capability: DesktopUpdateCapability): boolean =>
  capability === 'manual-download' || capability === 'package-manager';
