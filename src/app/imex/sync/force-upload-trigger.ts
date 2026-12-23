import { T } from '../../t.const';

/**
 * Identifies which error or UI path triggered a destructive forceUpload.
 * Logged on every invocation so a future sync-stuck incident can be traced
 * back to its origin without diff-archaeology.
 */
export type ForceUploadTriggerSource =
  | 'EmptyRemoteBodySPError'
  | 'InvalidFilePrefixError'
  | 'JsonParseError'
  | 'LegacySyncFormatDetectedError'
  | 'StorageQuotaExceeded'
  | 'unknown';

/**
 * Translation key of the confirmation shown before a forceUpload.
 *
 * A full account gets its own text: there the overwrite is the expected way
 * out, and the generic warning reads as advice against it.
 */
export const forceUploadConfirmKey = (triggerSource: ForceUploadTriggerSource): string =>
  triggerSource === 'StorageQuotaExceeded'
    ? T.F.SYNC.C.FREE_UP_STORAGE
    : T.F.SYNC.C.FORCE_UPLOAD;
