import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import {
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { FormsModule } from '@angular/forms';
import { MatButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { DateService } from '../../../core/date/date.service';
import { DatePickerInputComponent } from '../../../ui/date-picker-input/date-picker-input.component';
import { getDbDateStr } from '../../../util/get-db-date-str';

/**
 * Asks for the day all running recurring tasks resume on (#4865). Closes with
 * that day as `YYYY-MM-DD`, or `undefined` when cancelled.
 */
@Component({
  selector: 'dialog-pause-all-repeat-cfgs',
  templateUrl: './dialog-pause-all-repeat-cfgs.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatDialogClose,
    MatButton,
    FormsModule,
    TranslatePipe,
    DatePickerInputComponent,
  ],
})
export class DialogPauseAllRepeatCfgsComponent {
  private _matDialogRef =
    inject<MatDialogRef<DialogPauseAllRepeatCfgsComponent, string>>(MatDialogRef);
  private _dateService = inject(DateService);

  readonly T: typeof T = T;
  // A resume day of today or earlier would be no pause at all.
  readonly minDay = this._getLogicalTomorrow();
  resumeOn: Date | null = null;

  submit(): void {
    if (this.resumeOn) {
      this._matDialogRef.close(getDbDateStr(this.resumeOn));
    }
  }

  private _getLogicalTomorrow(): Date {
    const day = new Date(this._dateService.getLogicalTodayDate());
    day.setDate(day.getDate() + 1);
    return day;
  }
}
