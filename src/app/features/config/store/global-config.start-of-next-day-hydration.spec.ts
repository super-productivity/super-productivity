import { TestBed } from '@angular/core/testing';
import { Action, Store, StoreModule } from '@ngrx/store';
import { Actions, EffectsModule } from '@ngrx/effects';
import { Subscription, take } from 'rxjs';
import { DateService } from '../../../core/date/date.service';
import { GlobalConfigEffects } from './global-config.effects';
import {
  CONFIG_FEATURE_NAME,
  globalConfigReducer,
  selectMiscConfig,
} from './global-config.reducer';
import { DEFAULT_GLOBAL_CONFIG } from '../default-global-config.const';
import { GlobalConfigState, MiscConfig } from '../global-config.model';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { AppDataComplete } from '../../../op-log/model/model-config';
import { fieldSyncMetaReducer } from '../../../field-sync/field-sync-state';
import { newsFromElsewhere } from '../../../field-sync/testing/news';
import { initialTaskState, TASK_FEATURE_NAME } from '../../tasks/store/task.reducer';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  appStateFeatureKey,
  appStateReducer,
} from '../../../root-store/app-state/app-state.reducer';
import { AppStateActions } from '../../../root-store/app-state/app-state.actions';
import { selectStartOfNextDayDiffMs } from '../../../root-store/app-state/app-state.selectors';
import { LanguageService } from '../../../core/language/language.service';
import { SnackService } from '../../../core/snack/snack.service';
import { KeyboardLayoutService } from '../../../core/keyboard-layout/keyboard-layout.service';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { IS_MAC_TOKEN } from '../../../util/is-mac';

describe('start-of-next-day offset when it changes elsewhere', () => {
  const SIX_AM_MS = 6 * 60 * 60 * 1000;

  const misc = (startOfNextDay: number, startOfNextDayTime: string): MiscConfig => ({
    ...DEFAULT_GLOBAL_CONFIG.misc,
    startOfNextDay,
    startOfNextDayTime,
  });

  const appDataWithMisc = (miscCfg: MiscConfig): AppDataComplete =>
    ({
      globalConfig: {
        ...DEFAULT_GLOBAL_CONFIG,
        misc: miscCfg,
      } as GlobalConfigState,
    }) as unknown as AppDataComplete;

  let store: Store;
  let dateService: DateService;
  let observedActions: Action[];
  let actionsSubscription: Subscription;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [
        StoreModule.forRoot(
          {
            [CONFIG_FEATURE_NAME]: globalConfigReducer,
            [TASK_FEATURE_NAME]: () => initialTaskState,
            [appStateFeatureKey]: appStateReducer,
          },
          { metaReducers: [fieldSyncMetaReducer] },
        ),
        EffectsModule.forRoot([GlobalConfigEffects]),
      ],
      providers: [
        { provide: LanguageService, useValue: { setLng: (): void => undefined } },
        { provide: SnackService, useValue: { open: (): void => undefined } },
        { provide: KeyboardLayoutService, useValue: new KeyboardLayoutService() },
        { provide: IS_ELECTRON_TOKEN, useValue: false },
        { provide: IS_MAC_TOKEN, useValue: false },
      ],
    });

    store = TestBed.inject(Store);
    dateService = TestBed.inject(DateService);
    observedActions = [];
    actionsSubscription = TestBed.inject(Actions).subscribe((action) =>
      observedActions.push(action),
    );
  });

  afterEach(() => actionsSubscription.unsubscribe());

  const readStoreHour = (): number => {
    let hour = -1;
    store
      .select(selectMiscConfig)
      .pipe(take(1))
      .subscribe((cfg) => (hour = cfg.startOfNextDay));
    return hour;
  };

  const readAppStateOffset = (): number => {
    let offset = -1;
    store
      .select(selectStartOfNextDayDiffMs)
      .pipe(take(1))
      .subscribe((value) => (offset = value));
    return offset;
  };

  const bootFromSnapshotAt = (miscCfg: MiscConfig): void => {
    store.dispatch(loadAllData({ appDataComplete: appDataWithMisc(miscCfg) }));
    observedActions = [];
  };

  const fromElsewhere = (sections: Partial<GlobalConfigState>): void => {
    let state: object = {};
    store.pipe(take(1)).subscribe((x) => (state = x));
    store.dispatch(
      newsFromElsewhere(state, ({ globalConfig }) => ({
        globalConfig: { ...(globalConfig as object), ...sections },
      })),
    );
  };

  it('installs the offset when the config change arrives from another device', () => {
    bootFromSnapshotAt(misc(0, '00:00'));

    fromElsewhere({ misc: misc(6, '06:00') });

    expect(readStoreHour()).toBe(6);
    expect(dateService.getStartOfNextDayDiffMs()).toBe(SIX_AM_MS);
    expect(readAppStateOffset()).toBe(SIX_AM_MS);
  });

  it('does not re-mint task updates while replaying the config operation', () => {
    bootFromSnapshotAt(misc(0, '00:00'));

    fromElsewhere({ misc: misc(6, '06:00') });

    expect(
      observedActions.some(
        (action) => action.type === TaskSharedActions.updateTasks.type,
      ),
    ).toBeFalse();
  });

  it('ignores bulk operations that cannot change the day-start config', () => {
    bootFromSnapshotAt(misc(0, '00:00'));

    fromElsewhere({ sound: { ...DEFAULT_GLOBAL_CONFIG.sound } });

    expect(dateService.getStartOfNextDayDiffMs()).toBe(0);
    expect(
      observedActions.some(
        (action) => action.type === AppStateActions.setTodayString.type,
      ),
    ).toBeFalse();
  });
});
