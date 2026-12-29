export const SYNC_ERROR_CODES = {
  STORAGE_QUOTA_EXCEEDED: 'STORAGE_QUOTA_EXCEEDED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
} as const;

export interface SyncDeviceInfo {
  clientId: string;
  lastSeenAt: number;
}

export const MS_PER_MINUTE = 60 * 1000;
export const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;
/** Devices that weren't seen for this long are forgotten. */
export const RETENTION_DAYS = 45;
export const RETENTION_MS = RETENTION_DAYS * MS_PER_DAY;
export const DEVICE_TOUCH_THROTTLE_MS = 2 * MS_PER_MINUTE;
