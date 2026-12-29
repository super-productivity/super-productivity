import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatDialogRef } from '@angular/material/dialog';
import { SyncLocalStateService } from '../../../op-log/sync/sync-local-state.service';
import { SyncFirstChoiceComponent } from '../sync-first-choice/sync-first-choice.component';
import { DialogConflictResolutionResult } from '../sync.model';

/** This device and the account both have data: a person says which side to keep. */
@Component({
  selector: 'dialog-sync-conflict',
  template: '<sync-first-choice (chosen)="close($event)" />',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SyncFirstChoiceComponent],
})
export class DialogSyncConflictComponent {
  private _dialogRef =
    inject<MatDialogRef<DialogSyncConflictComponent, DialogConflictResolutionResult>>(
      MatDialogRef,
    );
  private _localState = inject(SyncLocalStateService);

  close(choice?: DialogConflictResolutionResult): void {
    if (
      choice === 'USE_LOCAL' &&
      !this._localState.confirmOverwriteOfUndecryptableRemoteOps()
    )
      return;
    this._dialogRef.close(choice);
  }
}
