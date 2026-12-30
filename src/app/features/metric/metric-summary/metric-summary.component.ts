import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TranslatePipe, TranslateService, TranslateStore } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { getPluralKey } from '../../../util/get-plural-key';
import { SimpleMetrics } from '../metric.model';

// msToString floors to whole minutes, so anything shorter would render as "-".
const ONE_MINUTE_MS = 60 * 1000;

/** Two-line summary of the simple metrics: the lead numbers, then the details. */
@Component({
  selector: 'metric-summary',
  templateUrl: './metric-summary.component.html',
  styleUrls: ['./metric-summary.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, MsToStringPipe, LocaleDatePipe],
})
export class MetricSummaryComponent {
  private readonly _translateService = inject(TranslateService);
  private readonly _translateStore = inject(TranslateStore);
  // Passed to the pure `localeDate` pipe so dates re-render on a locale change.
  readonly locale = inject(DateTimeFormatService).currentLocale;

  readonly metrics = input.required<SimpleMetrics>();

  readonly T: typeof T = T;
  readonly ONE_MINUTE_MS = ONE_MINUTE_MS;

  /** "1 day" vs "N days" in the tracked-time segment. */
  readonly trackedKey = computed(() =>
    getPluralKey(
      this._translateService,
      this._translateStore,
      this.metrics().daysWorked,
      'F.METRIC.CMP.SUMMARY_TRACKED',
    ),
  );
}
