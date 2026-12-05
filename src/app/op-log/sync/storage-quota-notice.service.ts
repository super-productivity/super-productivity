import { inject, Injectable, Injector } from '@angular/core';
import { SnackService } from '../../core/snack/snack.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { T } from '../../t.const';
import { isStorageQuotaError } from './sync-error-utils';

// A blocked account is rejected on every upload, i.e. after every change
// (hosted server, 2026-11: 50-80 rejections per account and day).
const REMIND_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Tells the user their sync account is full and offers the way out.
 *
 * A full account stays full: the server can only delete history behind a
 * second full-state op, and routine sync never uploads one (#9962). Force
 * Overwrite replaces the stored history with one snapshot of this device.
 */
@Injectable({ providedIn: 'root' })
export class StorageQuotaNoticeService {
  private _snackService = inject(SnackService);
  private _injector = inject(Injector);
  private _lastShownAt = 0;

  /**
   * Shows the notice if `error` is a storage quota error.
   *
   * @returns whether it was one
   */
  handle(error: unknown): boolean {
    if (!isStorageQuotaError(error)) {
      return false;
    }
    const now = Date.now();
    if (now - this._lastShownAt < REMIND_INTERVAL_MS) {
      return true;
    }
    this._lastShownAt = now;
    this._snackService.open({
      msg: T.F.SYNC.S.SERVER_STORAGE_FULL,
      type: 'ERROR',
      // Sticky: the generic sync error that follows the same rejection would
      // otherwise take the app's single snack slot and remove the action.
      config: { duration: 0 },
      actionStr: T.F.SYNC.S.BTN_FREE_UP_SPACE,
      // Resolved on click: SyncWrapperService depends on the services that call this.
      actionFn: () =>
        this._injector.get(SyncWrapperService).forceUpload('StorageQuotaExceeded'),
    });
    return true;
  }
}
