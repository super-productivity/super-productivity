import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { filter } from 'rxjs/operators';
import {
  SYNC_CATCH_UP_DIALOG_ID,
  SyncCatchUpProgressService,
} from '../../op-log/sync/sync-catch-up-progress.service';
import {
  DialogSyncCatchUpComponent,
  DialogSyncCatchUpData,
} from './dialog-sync-catch-up/dialog-sync-catch-up.component';
import { SyncBusyService } from './sync-busy.service';

/**
 * Shows {@link DialogSyncCatchUpComponent} while a large sync download runs and
 * closes it when sync goes idle, after the download is applied. The user may
 * close it earlier; sync carries on either way.
 */
@Injectable({ providedIn: 'root' })
export class SyncCatchUpDialogService {
  private readonly _progress = inject(SyncCatchUpProgressService);
  private readonly _syncBusy = inject(SyncBusyService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _changeCount$ = toObservable(this._progress.changeCount);
  private _dialogRef?: MatDialogRef<DialogSyncCatchUpComponent>;

  /** Starts following the progress; call once at app start. */
  init(): void {
    this._changeCount$
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((changeCount) => this._show(changeCount));
    this._syncBusy.isBusy$
      .pipe(
        filter((isBusy) => !isBusy),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe(() => this._progress.end());
  }

  private _show(changeCount: number | null): void {
    if (changeCount === null) {
      this._dialogRef?.close();
      this._dialogRef = undefined;
      return;
    }
    if (this._dialogRef) {
      return;
    }
    const dialogRef = this._matDialog.open<
      DialogSyncCatchUpComponent,
      DialogSyncCatchUpData
    >(DialogSyncCatchUpComponent, {
      id: SYNC_CATCH_UP_DIALOG_ID,
      data: { changeCount },
    });
    this._dialogRef = dialogRef;
    // Closed by the user: stay closed for this download.
    dialogRef.afterClosed().subscribe(() => {
      if (this._dialogRef === dialogRef) {
        this._dialogRef = undefined;
      }
    });
  }
}
