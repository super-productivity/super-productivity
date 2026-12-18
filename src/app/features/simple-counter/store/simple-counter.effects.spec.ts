import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { TranslateService } from '@ngx-translate/core';
import { ReplaySubject, Subscription } from 'rxjs';
import { ConfettiService } from '../../../core/confetti/confetti.service';
import { DateService } from '../../../core/date/date.service';
import { NotifyService } from '../../../core/notify/notify.service';
import { SnackService } from '../../../core/snack/snack.service';
import { CapacitorPlatformService } from '../../../core/platform/capacitor-platform.service';
import { T } from '../../../t.const';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { SoundConfig } from '../../config/global-config.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { EMPTY_SIMPLE_COUNTER } from '../simple-counter.const';
import { SimpleCounter, SimpleCounterType } from '../simple-counter.model';
import {
  simpleCounterCountdownComplete,
  tickSimpleCounterLocal,
} from './simple-counter.actions';
import { SimpleCounterEffects } from './simple-counter.effects';
import { SIMPLE_COUNTER_FEATURE_NAME } from './simple-counter.reducer';

describe('SimpleCounterEffects', () => {
  let effects: SimpleCounterEffects;
  let actions$: ReplaySubject<unknown>;
  let store: MockStore;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let notifyServiceSpy: jasmine.SpyObj<NotifyService>;
  let confettiServiceSpy: jasmine.SpyObj<ConfettiService>;
  let playDoneSoundSpy: jasmine.Spy;
  let hasFocusSpy: jasmine.Spy;
  let soundSignal: ReturnType<typeof signal<SoundConfig | undefined>>;
  let todayStrValue: string;
  let subs: Subscription;

  const createCounter = (
    id: string,
    overrides: Partial<SimpleCounter> = {},
  ): SimpleCounter => ({
    ...EMPTY_SIMPLE_COUNTER,
    id,
    title: 'Standing Desk',
    isEnabled: true,
    type: SimpleCounterType.StopWatch,
    isTrackStreaks: true,
    streakMinValue: 60000,
    streakDirection: 'build',
    countOnDay: {},
    ...overrides,
  });

  const setCounters = (counters: SimpleCounter[]): void => {
    const entities: Record<string, SimpleCounter> = {};
    for (const c of counters) {
      entities[c.id] = c;
    }
    store.setState({
      [SIMPLE_COUNTER_FEATURE_NAME]: {
        ids: counters.map((c) => c.id),
        entities,
      },
    });
    store.refreshState();
  };

  beforeEach(() => {
    actions$ = new ReplaySubject(1);
    todayStrValue = '2026-04-22';
    subs = new Subscription();
    hasFocusSpy = spyOn(document, 'hasFocus').and.returnValue(false);

    snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
    notifyServiceSpy = jasmine.createSpyObj('NotifyService', ['notify']);
    notifyServiceSpy.notify.and.resolveTo(undefined);
    confettiServiceSpy = jasmine.createSpyObj('ConfettiService', ['createConfetti']);
    soundSignal = signal<SoundConfig | undefined>({
      volume: 75,
      isIncreaseDoneSoundPitch: true,
      doneSound: 'ding-small-bell.mp3',
      breakReminderSound: null,
      trackTimeSound: null,
    });

    TestBed.configureTestingModule({
      providers: [
        SimpleCounterEffects,
        provideMockActions(() => actions$),
        { provide: LOCAL_ACTIONS, useValue: actions$ },
        provideMockStore({
          initialState: {
            [SIMPLE_COUNTER_FEATURE_NAME]: {
              ids: [],
              entities: {},
            },
          },
        }),
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: NotifyService, useValue: notifyServiceSpy },
        { provide: ConfettiService, useValue: confettiServiceSpy },
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: false },
        {
          provide: CapacitorPlatformService,
          useValue: {
            isIOS: () => false,
          },
        },
        {
          provide: TranslateService,
          useValue: {
            instant: (key: string) => key,
          },
        },
        {
          provide: DateService,
          useValue: {
            todayStr: () => todayStrValue,
            getStartOfNextDayDiffMs: () => 0,
          },
        },
        {
          provide: GlobalConfigService,
          useValue: {
            sound: soundSignal,
          },
        },
      ],
    });

    store = TestBed.inject(MockStore);
    effects = TestBed.inject(SimpleCounterEffects);
    playDoneSoundSpy = spyOn(
      effects as unknown as { _playDoneSound: (soundCfg: SoundConfig) => void },
      '_playDoneSound',
    );
  });

  afterEach(() => {
    subs.unsubscribe();
  });

  describe('streakSuccessSnack$', () => {
    beforeEach(() => {
      subs.add(effects.streakSuccessSnack$.subscribe());
    });

    it('should play sound, notify, show snack, and celebrate when stopwatch crosses streakMinValue', () => {
      setCounters([
        createCounter('sw1', {
          title: 'Standing Desk',
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 60000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: todayStrValue }),
      );

      expect(playDoneSoundSpy).toHaveBeenCalledOnceWith(soundSignal());
      expect(notifyServiceSpy.notify).toHaveBeenCalledOnceWith({
        title: 'Standing Desk',
        body: T.F.SIMPLE_COUNTER.S.GOAL_REACHED_1,
      });
      expect(snackServiceSpy.open).toHaveBeenCalledTimes(1);
      expect(confettiServiceSpy.createConfetti).toHaveBeenCalledTimes(1);
    });

    it('should not fire before reaching streakMinValue', () => {
      setCounters([
        createCounter('sw1', {
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 59000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: todayStrValue }),
      );

      expect(playDoneSoundSpy).not.toHaveBeenCalled();
      expect(notifyServiceSpy.notify).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalled();
    });

    it('should not fire if already at or above streakMinValue before the tick', () => {
      setCounters([
        createCounter('sw1', {
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 65000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: todayStrValue }),
      );

      expect(playDoneSoundSpy).not.toHaveBeenCalled();
      expect(notifyServiceSpy.notify).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalled();
    });

    it('should not fire for avoid-direction habits or habits without streak tracking', () => {
      setCounters([
        createCounter('avoid1', {
          streakDirection: 'avoid',
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 60000 },
        }),
        createCounter('nostreak1', {
          isTrackStreaks: false,
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 60000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'avoid1', increaseBy: 1000, today: todayStrValue }),
      );
      actions$.next(
        tickSimpleCounterLocal({
          id: 'nostreak1',
          increaseBy: 1000,
          today: todayStrValue,
        }),
      );

      expect(playDoneSoundSpy).not.toHaveBeenCalled();
      expect(notifyServiceSpy.notify).not.toHaveBeenCalled();
    });

    it('should not play a sound when doneSound is disabled but still notify', () => {
      soundSignal.set({
        volume: 75,
        isIncreaseDoneSoundPitch: false,
        doneSound: null,
        breakReminderSound: null,
        trackTimeSound: null,
      });
      setCounters([
        createCounter('sw1', {
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 60000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: todayStrValue }),
      );

      expect(playDoneSoundSpy).not.toHaveBeenCalled();
      expect(notifyServiceSpy.notify).toHaveBeenCalledTimes(1);
      expect(snackServiceSpy.open).toHaveBeenCalledTimes(1);
    });

    it('should not notify when the app is focused', () => {
      hasFocusSpy.and.returnValue(true);
      setCounters([
        createCounter('sw1', {
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 60000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: todayStrValue }),
      );

      expect(notifyServiceSpy.notify).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).toHaveBeenCalledTimes(1);
      expect(confettiServiceSpy.createConfetti).toHaveBeenCalledTimes(1);
    });

    it('should fire again on the next day for the same habit', () => {
      const day1 = '2026-04-22';
      const day2 = '2026-04-23';
      setCounters([
        createCounter('sw1', {
          streakMinValue: 60000,
          countOnDay: { [day1]: 60000, [day2]: 60000 },
        }),
      ]);

      actions$.next(tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: day1 }));
      todayStrValue = day2;
      actions$.next(tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: day2 }));

      expect(playDoneSoundSpy).toHaveBeenCalledTimes(2);
      expect(notifyServiceSpy.notify).toHaveBeenCalledTimes(2);
    });

    it('should handle multiple stopwatches crossing their goal in the same tick', () => {
      setCounters([
        createCounter('sw1', {
          title: 'Standing Desk',
          streakMinValue: 60000,
          countOnDay: { [todayStrValue]: 60000 },
        }),
        createCounter('sw2', {
          title: 'Reading',
          streakMinValue: 30000,
          countOnDay: { [todayStrValue]: 30000 },
        }),
      ]);

      actions$.next(
        tickSimpleCounterLocal({ id: 'sw1', increaseBy: 1000, today: todayStrValue }),
      );
      actions$.next(
        tickSimpleCounterLocal({ id: 'sw2', increaseBy: 1000, today: todayStrValue }),
      );

      expect(playDoneSoundSpy).toHaveBeenCalledTimes(2);
      expect(notifyServiceSpy.notify).toHaveBeenCalledTimes(2);
    });
  });

  describe('countdownComplete$', () => {
    beforeEach(() => {
      subs.add(effects.countdownComplete$.subscribe());
    });

    it('should play sound and notify when a countdown completes', () => {
      setCounters([
        createCounter('cd1', {
          title: 'Stretch',
          type: SimpleCounterType.RepeatedCountdownReminder,
          countdownDuration: 1800000,
        }),
      ]);

      actions$.next(simpleCounterCountdownComplete({ id: 'cd1' }));

      expect(playDoneSoundSpy).toHaveBeenCalledOnceWith(soundSignal());
      expect(notifyServiceSpy.notify).toHaveBeenCalledOnceWith({
        title: 'Stretch',
        body: T.F.SIMPLE_COUNTER.N.COUNTDOWN_COMPLETE,
      });
    });

    it('should use fallback title when countdown counter title is empty', () => {
      setCounters([
        createCounter('cd1', {
          title: '',
          type: SimpleCounterType.RepeatedCountdownReminder,
          countdownDuration: 1800000,
        }),
      ]);

      actions$.next(simpleCounterCountdownComplete({ id: 'cd1' }));

      expect(notifyServiceSpy.notify).toHaveBeenCalledOnceWith({
        title: T.F.SIMPLE_COUNTER.N.COUNTDOWN_FALLBACK_TITLE,
        body: T.F.SIMPLE_COUNTER.N.COUNTDOWN_COMPLETE,
      });
    });

    it('should not play a sound when doneSound is disabled but still notify', () => {
      soundSignal.set({
        volume: 75,
        isIncreaseDoneSoundPitch: false,
        doneSound: null,
        breakReminderSound: null,
        trackTimeSound: null,
      });
      setCounters([
        createCounter('cd1', {
          title: 'Stretch',
          type: SimpleCounterType.RepeatedCountdownReminder,
          countdownDuration: 1800000,
        }),
      ]);

      actions$.next(simpleCounterCountdownComplete({ id: 'cd1' }));

      expect(playDoneSoundSpy).not.toHaveBeenCalled();
      expect(notifyServiceSpy.notify).toHaveBeenCalledTimes(1);
    });

    it('should not notify when the app is focused', () => {
      hasFocusSpy.and.returnValue(true);
      setCounters([
        createCounter('cd1', {
          title: 'Stretch',
          type: SimpleCounterType.RepeatedCountdownReminder,
          countdownDuration: 1800000,
        }),
      ]);

      actions$.next(simpleCounterCountdownComplete({ id: 'cd1' }));

      expect(notifyServiceSpy.notify).not.toHaveBeenCalled();
      expect(playDoneSoundSpy).toHaveBeenCalledOnceWith(soundSignal());
    });

    it('should ignore completion for an unknown counter id', () => {
      setCounters([]);

      actions$.next(simpleCounterCountdownComplete({ id: 'missing' }));

      expect(playDoneSoundSpy).not.toHaveBeenCalled();
      expect(notifyServiceSpy.notify).not.toHaveBeenCalled();
    });
  });
});
