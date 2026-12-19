import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { EnergyCheckinRating, ImpactOfWorkRating, MetricCopy } from '../metric.model';
import { MetricService } from '../metric.service';
import { Observable } from 'rxjs';
import { shareReplay, switchMap } from 'rxjs/operators';
import { T } from '../../../t.const';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { RatingControlComponent } from '../rating-control/rating-control.component';
import { ReflectionNoteComponent } from '../reflection-note/reflection-note.component';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';

const isImpactOfWorkRating = (value: number): value is ImpactOfWorkRating =>
  Number.isInteger(value) && value >= 0 && value <= 5;

const isEnergyCheckinRating = (value: number): value is EnergyCheckinRating =>
  value === 1 || value === 2 || value === 3;

@Component({
  selector: 'evaluation-sheet',
  templateUrl: './evaluation-sheet.component.html',
  styleUrls: ['./evaluation-sheet.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, TranslatePipe, RatingControlComponent, ReflectionNoteComponent],
})
export class EvaluationSheetComponent {
  private readonly _metricService = inject(MetricService);
  private readonly _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);

  readonly dayStr$ = input<Observable<string> | null>(null);
  readonly isWeek = input(false);

  readonly T = T;
  readonly impactRatingLabelKeys = [
    T.F.METRIC.EVAL_FORM.IMPACT_LEVEL_1,
    T.F.METRIC.EVAL_FORM.IMPACT_LEVEL_2,
    T.F.METRIC.EVAL_FORM.IMPACT_LEVEL_3,
    T.F.METRIC.EVAL_FORM.IMPACT_LEVEL_4,
    T.F.METRIC.EVAL_FORM.IMPACT_LEVEL_5,
  ];
  readonly energyRatingLabelKeys = [
    T.F.METRIC.EVAL_FORM.ENERGY_LEVEL_EXHAUSTED,
    T.F.METRIC.EVAL_FORM.ENERGY_LEVEL_OK,
    T.F.METRIC.EVAL_FORM.ENERGY_LEVEL_ENERGIZED,
  ];
  // Internal signals

  private readonly _day$ = toObservable(this.dayStr$).pipe(
    switchMap((custom$) => custom$ ?? this._globalTrackingIntervalService.todayDateStr$),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
  readonly day = toSignal(this._day$, {
    initialValue: this._globalTrackingIntervalService.todayDateStr(),
  });

  // Metric data for the selected day
  readonly metricForDay = toSignal<MetricCopy | undefined>(
    this._day$.pipe(switchMap((day) => this._metricService.getMetricForDay$(day))),
    { initialValue: undefined },
  );

  updateImpactOfWork(impactOfWork: number): void {
    if (!isImpactOfWorkRating(impactOfWork)) {
      throw new RangeError('Impact rating must be an integer from 0 to 5.');
    }
    this._update({ impactOfWork });
  }

  updateEnergyCheckin(energyCheckin: number): void {
    if (!isEnergyCheckinRating(energyCheckin)) {
      throw new RangeError('Energy check-in must be 1, 2, or 3.');
    }
    this._update({ energyCheckin });
  }

  private _update(updateData: Partial<MetricCopy>): void {
    const currentMetric = this.metricForDay();
    if (!currentMetric) {
      return;
    }

    const updatedMetric: MetricCopy = {
      ...currentMetric,
      ...updateData,
    };

    this._metricService.upsertMetric(updatedMetric);
  }
}
