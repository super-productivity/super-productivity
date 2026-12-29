import { parsePositiveIntegerEnv } from '../../util/env';

const DEFAULT_STORAGE_QUOTA_BYTES = 100 * 1024 * 1024;

export const getDefaultStorageQuotaBytes = (): number =>
  parsePositiveIntegerEnv(
    'SUPERSYNC_DEFAULT_STORAGE_QUOTA_BYTES',
    DEFAULT_STORAGE_QUOTA_BYTES,
  );
