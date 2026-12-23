import {
  ManualConflictResolutionRequiredError,
  UnsupportedMultiEntityConflictError,
} from '../../op-log/core/errors/sync-errors';
import type { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { escapeHtml } from '../../util/escape-html';
import { getSyncErrorStr } from './get-sync-error-str';

export const offerConflictResolutionFromBackgroundSync = (
  error: ManualConflictResolutionRequiredError | UnsupportedMultiEntityConflictError,
  snackService: SnackService,
  onResolve: () => Promise<unknown>,
): void => {
  if (snackService.hasPendingPersistentAction()) {
    return;
  }

  const isManualConflictResolution =
    error instanceof ManualConflictResolutionRequiredError;
  snackService.open({
    msg: isManualConflictResolution
      ? T.F.SYNC.S.MANUAL_CONFLICT_RESOLUTION_REQUIRED
      : T.F.SYNC.S.UNSUPPORTED_MULTI_ENTITY_CONFLICT,
    type: 'ERROR',
    actionStr: T.F.SYNC.S.BTN_RESOLVE_CONFLICT,
    actionFn: onResolve,
    ...(error instanceof UnsupportedMultiEntityConflictError
      ? {
          translateParams: {
            details: escapeHtml(getSyncErrorStr(error)),
          },
        }
      : {}),
  });
};
