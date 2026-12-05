import { Injectable, signal } from '@angular/core';

/**
 * Downloads of at least this many changes are worth telling the user about:
 * they take tens of seconds, and the rowless catch-up starts at the same size.
 */
export const LARGE_CATCH_UP_MIN_OPS = 5000;

/**
 * MatDialog id of the progress dialog. Here, not next to the dialog: the lazily
 * loaded sync setup checks for it, and any module shared only between that
 * chunk and the app shell becomes one more script loaded at startup.
 */
export const SYNC_CATCH_UP_DIALOG_ID = 'sync-catch-up';

/**
 * Reports a large sync download while it is downloaded and applied, so the UI
 * can explain the wait. The download sets the count; the dialog in `imex/sync`
 * clears it when sync goes idle, which covers every path that downloads.
 */
@Injectable({ providedIn: 'root' })
export class SyncCatchUpProgressService {
  private readonly _changeCount = signal<number | null>(null);

  /** Changes being brought to this device, or null when no large download runs. */
  readonly changeCount = this._changeCount.asReadonly();

  /** Called once the server reports how many changes the download covers. */
  begin(changeCount: number): void {
    if (changeCount >= LARGE_CATCH_UP_MIN_OPS) {
      this._changeCount.set(changeCount);
    }
  }

  /** Called once the sync that reported the download is no longer busy. */
  end(): void {
    this._changeCount.set(null);
  }
}
