import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { timer } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { take } from 'rxjs/operators';
import { T } from '../../../t.const';
import { TranslatePipe } from '@ngx-translate/core';
import { fadeAnimation } from '../../../ui/animations/fade.ani';
import {
  DEFAULT_PREPARATION_DURATION_SECONDS,
  getFocusModePreparationDuration,
} from '../focus-mode.model';
import {
  FocusModePreparationRocketComponent,
  type RocketState,
} from './rocket/focus-mode-preparation-rocket.component';

@Component({
  selector: 'focus-mode-countdown',
  templateUrl: './focus-mode-countdown.component.html',
  styleUrls: ['./focus-mode-countdown.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [fadeAnimation],
  imports: [TranslatePipe, FocusModePreparationRocketComponent],
})
export class FocusModeCountdownComponent implements OnInit {
  readonly duration = input<number>(DEFAULT_PREPARATION_DURATION_SECONDS);
  readonly countdownComplete = output<void>();

  readonly T = T;
  countdownValue = signal<number>(DEFAULT_PREPARATION_DURATION_SECONDS);
  rocketState = signal<RocketState>('pulse-5');

  private readonly _destroyRef = inject(DestroyRef);

  ngOnInit(): void {
    this.startCountdown();
  }

  private _getRocketPulseState(remaining: number): RocketState {
    if (remaining <= 5) {
      return `pulse-${remaining}` as RocketState;
    }
    // Only pulse-0..pulse-5 have CSS; alternating two restarts the bounce each second.
    return remaining % 2 === 0 ? 'pulse-2' : 'pulse-1';
  }

  private startCountdown(): void {
    const duration = getFocusModePreparationDuration(this.duration());
    this.countdownValue.set(duration);
    this.rocketState.set(this._getRocketPulseState(duration));

    timer(0, 1000)
      .pipe(takeUntilDestroyed(this._destroyRef), take(duration + 1))
      .subscribe((tick) => {
        const remaining = duration - tick;
        this.countdownValue.set(remaining);

        if (remaining > 0) {
          this.rocketState.set(this._getRocketPulseState(remaining));
        } else {
          this.rocketState.set('launch');
          window.setTimeout(() => {
            this.countdownComplete.emit();
          }, 900);
        }
      });
  }
}
