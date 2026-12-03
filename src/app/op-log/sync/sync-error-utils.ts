/**
 * Utility functions for handling common sync errors.
 */
export const getSyncErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  const maybeError = error as { code?: unknown; errorCode?: unknown };
  if (typeof maybeError.errorCode === 'string') {
    return maybeError.errorCode;
  }
  if (typeof maybeError.code === 'string') {
    return maybeError.code;
  }
  return undefined;
};

const getSyncErrorMessage = (error: unknown): string | undefined => {
  if (typeof error === 'string') {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message: unknown }).message;
    return typeof message === 'string' ? message : undefined;
  }
  return undefined;
};

export const isStorageQuotaError = (error: unknown): boolean => {
  const errorCode = getSyncErrorCode(error);
  if (errorCode === 'STORAGE_QUOTA_EXCEEDED') {
    return true;
  }

  const message = getSyncErrorMessage(error);
  if (!message) {
    return false;
  }

  return (
    message.includes('STORAGE_QUOTA_EXCEEDED') ||
    message.includes('Storage quota exceeded')
  );
};
