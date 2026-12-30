import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogContent,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatProgressBar } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';

export interface DialogSyncCatchUpData {
  changeCount: number;
}

/** Explains the wait while a long sync history is brought to this device. */
@Component({
  selector: 'dialog-sync-catch-up',
  templateUrl: './dialog-sync-catch-up.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DecimalPipe, MatDialogContent, MatDialogTitle, MatProgressBar, TranslatePipe],
})
export class DialogSyncCatchUpComponent {
  readonly data = inject<DialogSyncCatchUpData>(MAT_DIALOG_DATA);
  readonly T = T;
}
