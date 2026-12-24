import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ErrorHandler,
  inject,
} from '@angular/core';
import { Store } from '@ngrx/store';
import { MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { MatIcon } from '@angular/material/icon';
import { MsToMinuteClockStringPipe } from '../../../ui/duration/ms-to-minute-clock-string.pipe';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { FocusModeService } from '../../../features/focus-mode/focus-mode.service';
import { MetricService } from '../../../features/metric/metric.service';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { KeyboardConfig } from '@sp/keyboard-config';
import { DateService } from '../../../core/date/date.service';
import { adjustRemainingTime } from '../../../features/focus-mode/store/focus-mode.actions';
import { FocusModeMode } from '../../../features/focus-mode/focus-mode.model';
import { ProgressCircleComponent } from '../../../ui/progress-circle/progress-circle.component';
import { MatDialog } from '@angular/material/dialog';
import { LongPressDirective } from '../../../ui/longpress/longpress.directive';
import { first } from 'rxjs/operators';

@Component({
  selector: 'focus-button',
  templateUrl: './focus-button.component.html',
  styleUrls: ['./focus-button.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIconButton,
    MatTooltip,
    MatIcon,
    MsToMinuteClockStringPipe,
    TranslatePipe,
    ProgressCircleComponent,
    LongPressDirective,
  ],
})
export class FocusButtonComponent {
  private readonly _store = inject(Store);
  private readonly _metricService = inject(MetricService);
  private readonly _configService = inject(GlobalConfigService);
  private readonly _dateService = inject(DateService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _errorHandler = inject(ErrorHandler);
  readonly focusModeService = inject(FocusModeService);

  T: typeof T = T;

  readonly kb = computed<KeyboardConfig>(() => {
    return (this._configService.cfg()?.keyboard as KeyboardConfig) || {};
  });

  readonly isSessionRunning = this.focusModeService.isSessionRunning;
  readonly isSessionPaused = this.focusModeService.isSessionPaused;
  readonly isBreakActive = this.focusModeService.isBreakActive;
  readonly progress = this.focusModeService.progress;
  readonly mode = this.focusModeService.mode;
  readonly currentCycle = this.focusModeService.currentCycle;
  readonly FocusModeMode = FocusModeMode;

  readonly focusSummaryToday = computed(() =>
    this._metricService.getFocusSummaryForDay(this._dateService.todayStr()),
  );

  readonly tooltipSuffix = computed(() => {
    const shortcut = this.kb().goToFocusMode;
    return shortcut ? ` [${shortcut}]` : '';
  });

  // Indicator stays visible while a session is paused too — otherwise the
  // user loses sight of the session until they manually reopen the overlay.
  readonly circleVisible = computed(
    () => this.isSessionRunning() || this.isSessionPaused() || this.isBreakActive(),
  );

  readonly isCountdownMode = computed(() => {
    const mode = this.mode();
    return mode === FocusModeMode.Countdown || mode === FocusModeMode.Pomodoro;
  });

  readonly canAdjustTimeWithWheel = computed(
    () => this.circleVisible() && !this.isBreakActive() && this.isCountdownMode(),
  );

  readonly circleProgress = computed<number | null>(() => {
    if (!this.circleVisible()) {
      return null;
    }
    // Show progress for both work sessions and breaks in countdown modes
    if (this.isCountdownMode() || this.isBreakActive()) {
      const progress = this.progress();
      return typeof progress === 'number' ? Math.min(100, Math.max(0, progress)) : 0;
    }
    // Flowtime has no end to show progress towards. A static full ring marks
    // the session; a looping animation would redraw every frame for hours.
    return 100;
  });

  readonly buttonColor = computed(() => (this.circleVisible() ? 'accent' : undefined));

  readonly runningTimeMs = computed<number | null>(() => {
    if (!this.circleVisible()) {
      return null;
    }
    // Breaks always use countdown
    if (this.isBreakActive() || this.isCountdownMode()) {
      const remaining = this.focusModeService.timeRemaining();
      return typeof remaining === 'number' ? Math.max(0, remaining) : 0;
    }
    const elapsed = this.focusModeService.timeElapsed();
    return typeof elapsed === 'number' ? Math.max(0, elapsed) : 0;
  });

  /** Cycle label (Pomodoro only) — break shows the cycle that just finished. */
  readonly cycleLabel = computed(() => {
    if (this.mode() !== FocusModeMode.Pomodoro) return null;
    const cycle = this.currentCycle() || 1;
    return this.isBreakActive() ? Math.max(1, cycle - 1) : cycle;
  });

  enableFocusMode(): void {
    this.focusModeService.openOverlay();
  }

  onRunningTimeWheel(ev: WheelEvent): void {
    if (
      !this.canAdjustTimeWithWheel() ||
      ev.deltaY === 0 ||
      ev.shiftKey ||
      ev.ctrlKey ||
      ev.metaKey
    )
      return;

    ev.preventDefault();
    ev.stopPropagation();
    this._store.dispatch(
      adjustRemainingTime({ amountMs: ev.deltaY < 0 ? 60_000 : -60_000 }),
    );
  }

  openFocusSessionDialog(): void {
    const dayStr = this._dateService.todayStr();
    this._metricService
      .getMetricForDay$(dayStr)
      .pipe(first())
      .subscribe((metric) => {
        // Loaded on demand; the pages barrel is already a preloaded chunk.
        import('../../../routes/pages.routes')
          .then(({ DialogFocusSessionEditComponent }) => {
            this._matDialog.open(DialogFocusSessionEditComponent, {
              restoreFocus: true,
              data: {
                day: dayStr,
                focusSessions: metric.focusSessions ?? [],
              },
            });
          })
          .catch((err) => this._errorHandler.handleError(err));
      });
  }
}
