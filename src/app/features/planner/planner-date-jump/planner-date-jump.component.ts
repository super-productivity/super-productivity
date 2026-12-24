import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatDatepicker, MatDatepickerInput } from '@angular/material/datepicker';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { T } from '../../../t.const';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { parseDbDateStr } from '../../../util/parse-db-date-str';

@Component({
  selector: 'planner-date-jump',
  templateUrl: './planner-date-jump.component.html',
  styleUrl: './planner-date-jump.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButton,
    MatDatepicker,
    MatDatepickerInput,
    MatIcon,
    MatIconButton,
    TranslatePipe,
  ],
})
export class PlannerDateJumpComponent {
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);

  compact = input(false);
  visibleDayDate = input<string | null>(null);
  dateSelected = output<string>();

  readonly T = T;

  startAt = computed(() =>
    parseDbDateStr(
      this.visibleDayDate() || this._globalTrackingIntervalService.todayDateStr(),
    ),
  );

  minDate = computed(() =>
    parseDbDateStr(this._globalTrackingIntervalService.todayDateStr()),
  );

  onDateSelected(date: Date | null): void {
    if (date && !isNaN(date.getTime())) {
      this.dateSelected.emit(getDbDateStr(date));
    }
  }
}
