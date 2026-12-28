import { inject, Injectable } from '@angular/core';

import { Observable } from 'rxjs';
import { map, mergeMap, take, tap } from 'rxjs/operators';

import { createEffect, ofType } from '@ngrx/effects';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { select, Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';

import { ConfettiService } from '../../../core/confetti/confetti.service';
import { DateService } from '../../../core/date/date.service';
import { NotifyService } from '../../../core/notify/notify.service';
import { SnackService } from '../../../core/snack/snack.service';
import { T } from '../../../t.const';
import { GlobalConfigService } from '../../config/global-config.service';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { CapacitorPlatformService } from '../../../core/platform/capacitor-platform.service';
import { playSound } from '../../../util/play-sound';
import { getSimpleCounterStreakDuration } from '../get-simple-counter-streak-duration';
import {
  simpleCounterCountdownComplete,
  tickSimpleCounterLocal,
  updateAllSimpleCounters,
} from './simple-counter.actions';
import { selectSimpleCounterById } from './simple-counter.reducer';

@Injectable()
export class SimpleCounterEffects {
  private _actions$ = inject(LOCAL_ACTIONS);
  private _store$ = inject(Store);
  private _snackService = inject(SnackService);
  private _translateService = inject(TranslateService);
  private readonly _confettiService = inject(ConfettiService);
  private readonly _dateService = inject(DateService);
  private readonly _notifyService = inject(NotifyService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _isAndroidWebView = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  private readonly _isIosNative = inject(CapacitorPlatformService).isIOS();

  successFullCountersMap: { [key: string]: boolean } = {};

  // Note: StopWatch tick handling moved to SimpleCounterService for batched sync

  updateCfgSuccessSnack$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(updateAllSimpleCounters),
        tap(() =>
          this._snackService.open({
            type: 'SUCCESS',
            msg: T.F.CONFIG.S.UPDATE_SECTION,
            translateParams: { sectionKey: 'Simple Counters' },
          }),
        ),
      ),
    { dispatch: false },
  );

  streakSuccessSnack$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(tickSimpleCounterLocal),
        mergeMap((action) =>
          this._store$.pipe(
            select(selectSimpleCounterById, { id: action.id }),
            take(1),
            map((sc) => ({ sc, action })),
          ),
        ),
        tap(({ sc, action }) => {
          if (!sc || !sc.isTrackStreaks || sc.streakDirection === 'avoid') {
            return;
          }

          const todayStr = action.today || this._dateService.todayStr();
          const completionKey = `${sc.id}_${todayStr}`;
          if (this.successFullCountersMap[completionKey]) {
            return;
          }

          const streakMinValue = sc.streakMinValue || 0;
          const todayCount = sc.countOnDay?.[todayStr] ?? 0;
          const previousCount = todayCount - action.increaseBy;

          if (
            streakMinValue > 0 &&
            previousCount < streakMinValue &&
            todayCount >= streakMinValue
          ) {
            const streakDuration = getSimpleCounterStreakDuration(
              sc,
              this._dateService.getStartOfNextDayDiffMs(),
            );
            // eslint-disable-next-line max-len
            const msg = `<strong>${sc.title}</strong> <br />${this._translateService.instant(T.F.SIMPLE_COUNTER.S.GOAL_REACHED_1)}<br /> ${this._translateService.instant(T.F.SIMPLE_COUNTER.S.GOAL_REACHED_2)} <strong>${streakDuration}🔥</strong>`;

            const DURATION = 4000;
            this._snackService.open({
              type: 'SUCCESS',
              ico: sc.icon || undefined,
              config: {
                duration: DURATION,
                horizontalPosition: 'center',
                verticalPosition: 'top',
              },
              msg,
            });
            this.successFullCountersMap[completionKey] = true;

            this._playCompletionSound();
            if (this._shouldNotify()) {
              void this._notifyService.notify({
                title: sc.title,
                body: T.F.SIMPLE_COUNTER.S.GOAL_REACHED_1,
              });
            }
            this._celebrate();
          }
        }),
      ),
    { dispatch: false },
  );

  countdownComplete$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(simpleCounterCountdownComplete),
        mergeMap((action) =>
          this._store$.pipe(select(selectSimpleCounterById, { id: action.id }), take(1)),
        ),
        tap((sc) => {
          if (!sc) {
            return;
          }

          this._playCompletionSound();
          if (this._shouldNotify()) {
            void this._notifyService.notify({
              title: sc.title || T.F.SIMPLE_COUNTER.N.COUNTDOWN_FALLBACK_TITLE,
              body: T.F.SIMPLE_COUNTER.N.COUNTDOWN_COMPLETE,
            });
          }
        }),
      ),
    { dispatch: false },
  );

  // Attention-grabbing, so both the sound and the notification wait for the user
  // to pick a habit goal sound in the sound settings (off by default).
  private _habitGoalSound(): string | null {
    return this._globalConfigService.sound()?.habitGoalSound || null;
  }

  private _playCompletionSound(): void {
    const sound = this._habitGoalSound();
    if (sound) {
      this._playSound(sound, this._globalConfigService.sound()?.volume ?? 0);
    }
  }

  private _playSound(sound: string, volume: number): void {
    void playSound(sound, volume);
  }

  private _shouldNotify(): boolean {
    return (
      !!this._habitGoalSound() &&
      !document.hasFocus() &&
      !this._isAndroidWebView &&
      !this._isIosNative
    );
  }

  private _celebrate(): void {
    this._confettiService.createConfetti({
      particleCount: 100,
      spread: 70,
      origin: { y: 0.6 },
    });
  }
}
