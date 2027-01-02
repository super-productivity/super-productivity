import { inject, Injectable } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import {
  concatMap,
  distinctUntilChanged,
  filter,
  map,
  skipUntil,
  switchMap,
  take,
  tap,
  withLatestFrom,
} from 'rxjs/operators';
import { merge } from 'rxjs';
import { Action, Store } from '@ngrx/store';
import { IS_MAC_TOKEN } from '../../../util/is-mac';
import {
  KeyboardLayout,
  KeyboardLayoutService,
} from '../../../core/keyboard-layout/keyboard-layout.service';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { T } from '../../../t.const';
import { LanguageService } from '../../../core/language/language.service';
import { DateService } from '../../../core/date/date.service';
import { SnackService } from '../../../core/snack/snack.service';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { allDataWasLoaded } from '../../../root-store/meta/all-data-was-loaded.actions';
import { DEFAULT_GLOBAL_CONFIG } from '../default-global-config.const';
import { KeyboardConfig } from '@sp/keyboard-config';
import { updateGlobalConfigSection } from './global-config.actions';
import {
  selectConfigFeatureState,
  selectLocalizationConfig,
  selectMiscConfig,
} from './global-config.reducer';
import { mapKeyboardConfigToQwerty } from '../keyboard-shortcut.util';
import { MiscConfig } from '../global-config.model';
import { AppStateActions } from '../../../root-store/app-state/app-state.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { selectAllTasks } from '../../tasks/store/task.selectors';
import { normalizeStartOfNextDayConfig } from '../normalize-start-of-next-day-config';
import { Log } from '../../../core/log';
import { bulkApplyOperations } from '../../../op-log/apply/bulk-hydration.action';
import { FULL_STATE_OP_TYPES } from '../../../op-log/core/operation.types';
import { ReminderLocalSettingsService } from '../../../core/persistence/reminder-local-settings.service';

const LAYOUT_DETECTION_TIMEOUT_MS = 1000;

@Injectable()
export class GlobalConfigEffects {
  private _actions$ = inject(LOCAL_ACTIONS);
  private _languageService = inject(LanguageService);
  private _dateService = inject(DateService);
  private _snackService = inject(SnackService);
  private _store = inject(Store);
  private _keyboardLayoutService = inject(KeyboardLayoutService);
  private _isElectron = inject(IS_ELECTRON_TOKEN);
  private _isMac = inject(IS_MAC_TOKEN);
  private _reminderLocalSettingsService = inject(ReminderLocalSettingsService);

  migrateLegacyAlarmStyleReminderSetting$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(loadAllData),
        filter(({ appDataComplete }) => !!appDataComplete.globalConfig),
        tap(({ appDataComplete }) =>
          this._reminderLocalSettingsService.initializeFromLegacyConfig(
            appDataComplete.globalConfig?.reminder?.useAlarmStyleReminders,
          ),
        ),
      ),
    { dispatch: false },
  );

  snackUpdate$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(updateGlobalConfigSection),
        tap(({ sectionKey, sectionCfg, isSkipSnack }) => {
          const isPublicSection = sectionKey.charAt(0) !== '_';
          const isPublicPropUpdated = Object.keys(sectionCfg).find(
            (key) => key.charAt(0) !== '_',
          );
          // The switch shows its new state, and its feature appears or goes at once.
          const isAppFeatureSwitch = sectionKey === 'appFeatures';
          if (
            isPublicPropUpdated &&
            isPublicSection &&
            !isSkipSnack &&
            !isAppFeatureSwitch
          ) {
            this._snackService.open({
              type: 'SUCCESS',
              msg: T.F.CONFIG.S.UPDATE_SECTION,
              translateParams: { sectionKey },
            });
          }
        }),
      ),
    { dispatch: false },
  );

  updateGlobalShortcut$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(updateGlobalConfigSection),
        filter(
          ({ sectionKey, sectionCfg }) => this._isElectron && sectionKey === 'keyboard',
        ),
        tap(({ sectionKey, sectionCfg }) => {
          let keyboardCfg: KeyboardConfig = sectionCfg as KeyboardConfig;
          if (this._isMac) {
            keyboardCfg = mapKeyboardConfigToQwerty(
              keyboardCfg,
              this._keyboardLayoutService.layout,
            );
          }
          window.ea.registerGlobalShortcuts(keyboardCfg);
        }),
      ),
    { dispatch: false },
  );

  // Register from the store, never from a loadAllData payload: at boot loadAllData
  // carries the snapshot, and shortcut changes newer than it only arrive afterwards
  // via tail-op replay. Registering the stale snapshot value shows a "registration
  // failed" error for a shortcut the user already changed or cleared (#12152).
  // So the first registration waits for allDataWasLoaded (hydration incl. replay
  // done); later imports and replayed keyboard ops (remote sync) re-register.
  // One concatMap keeps registrations ordered while macOS waits for the layout.
  registerGlobalShortcutsFromState$ = createEffect(
    () => {
      const isHydrated$ = this._actions$.pipe(ofType(allDataWasLoaded), take(1));
      const laterChanges$ = this._actions$.pipe(
        ofType(loadAllData, bulkApplyOperations),
        filter(
          (action) =>
            action.type === loadAllData.type ||
            action.operations.some(
              (op) =>
                (op.entityType === 'GLOBAL_CONFIG' && op.entityId === 'keyboard') ||
                FULL_STATE_OP_TYPES.has(op.opType),
            ),
        ),
        skipUntil(isHydrated$),
      );
      return merge(isHydrated$, laterChanges$).pipe(
        filter(() => this._isElectron),
        withLatestFrom(this._store.select(selectConfigFeatureState)),
        concatMap(async ([, globalConfig]) => {
          const keyboardCfg: KeyboardConfig = globalConfig.keyboard;
          let layout: KeyboardLayout = new Map();
          if (this._isMac) {
            layout = await Promise.race([
              this._keyboardLayoutService.layoutReady,
              new Promise<KeyboardLayout>((resolve) => {
                const timeoutId = setTimeout(() => {
                  Log.log(
                    `Layout detection timed out after ${LAYOUT_DETECTION_TIMEOUT_MS}ms. Falling back to empty layout.`,
                  );
                  resolve(new Map());
                }, LAYOUT_DETECTION_TIMEOUT_MS);
                void this._keyboardLayoutService.layoutReady.then(() =>
                  clearTimeout(timeoutId),
                );
              }),
            ]);
          }
          return { keyboardCfg, layout };
        }),
        tap(({ keyboardCfg, layout }) => {
          let cfg = keyboardCfg;
          if (this._isMac) {
            cfg = mapKeyboardConfigToQwerty(keyboardCfg, layout);
          }
          window.ea.registerGlobalShortcuts(cfg);
        }),
      );
    },
    { dispatch: false },
  );

  // Selector-based effect to apply language from state.
  // This fires on initial load, local changes, AND remote sync.
  // Intentional: UI config should apply from any source, dispatch: false
  applyLanguageFromState$ = createEffect(
    () =>
      this._store.select(selectLocalizationConfig).pipe(
        map((config) => config.lng),
        distinctUntilChanged(),
        tap((lng) => this._languageService.setLng(lng)),
      ),
    { dispatch: false },
  );

  setStartOfNextDayDiffOnChange = createEffect(() =>
    this._actions$.pipe(
      ofType(updateGlobalConfigSection),
      filter(({ sectionKey }) => sectionKey === 'misc'),
      filter(
        ({ sectionCfg }) =>
          sectionCfg &&
          (typeof (sectionCfg as MiscConfig).startOfNextDay === 'number' ||
            typeof (sectionCfg as MiscConfig).startOfNextDayTime === 'string'),
      ),
      withLatestFrom(this._store.select(selectAllTasks)),
      switchMap(([{ sectionCfg }, allTasks]) => {
        const oldTodayStr = this._dateService.todayStr();
        const miscCfg = normalizeStartOfNextDayConfig(sectionCfg as Partial<MiscConfig>);
        this._dateService.setStartOfNextDayDiff(
          miscCfg.startOfNextDayTime,
          miscCfg.startOfNextDay,
        );
        const newTodayStr = this._dateService.todayStr();

        const actions: Action[] = [
          AppStateActions.setTodayString({
            todayStr: newTodayStr,
            startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
          }),
        ];

        // Migrate active task dueDays so "today" tasks stay "today" after offset change.
        // Archived tasks are intentionally excluded — their dueDay is historical.
        if (oldTodayStr !== newTodayStr) {
          const taskUpdates = allTasks
            .filter((t) => t.dueDay === oldTodayStr)
            .map((t) => ({ id: t.id, changes: { dueDay: newTodayStr } }));

          if (taskUpdates.length > 0) {
            actions.push(TaskSharedActions.updateTasks({ tasks: taskUpdates }));
          }
        }

        return actions;
      }),
    ),
  );

  setStartOfNextDayDiffOnLoad = createEffect(() =>
    this._actions$.pipe(
      ofType(loadAllData),
      tap(({ appDataComplete }) => {
        const cfg = appDataComplete.globalConfig || DEFAULT_GLOBAL_CONFIG;
        const misc = cfg?.misc ?? DEFAULT_GLOBAL_CONFIG.misc;
        const normalizedMisc = normalizeStartOfNextDayConfig(misc);
        this._dateService.setStartOfNextDayDiff(
          normalizedMisc.startOfNextDayTime,
          normalizedMisc.startOfNextDay,
        );
      }),
      map(() =>
        AppStateActions.setTodayString({
          todayStr: this._dateService.todayStr(),
          startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        }),
      ),
    ),
  );

  // Bulk replay intentionally hides its inner actions from effects. Reconcile this
  // local, non-persistent runtime state after reducers finish, but keep the persistent
  // dueDay migration in the direct local-change effect above.
  setStartOfNextDayDiffOnBulkApply = createEffect(() =>
    this._actions$.pipe(
      ofType(bulkApplyOperations),
      filter(({ operations }) =>
        operations.some(
          (op) =>
            (op.entityType === 'GLOBAL_CONFIG' && op.entityId === 'misc') ||
            FULL_STATE_OP_TYPES.has(op.opType),
        ),
      ),
      withLatestFrom(this._store.select(selectMiscConfig)),
      map(([, misc]) => {
        const normalizedMisc = normalizeStartOfNextDayConfig(misc);
        this._dateService.setStartOfNextDayDiff(
          normalizedMisc.startOfNextDayTime,
          normalizedMisc.startOfNextDay,
        );
        return AppStateActions.setTodayString({
          todayStr: this._dateService.todayStr(),
          startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        });
      }),
    ),
  );

  notifyElectronAboutCfgChange = createEffect(
    () =>
      this._actions$.pipe(
        ofType(updateGlobalConfigSection),
        filter(() => this._isElectron),
        withLatestFrom(this._store.select(selectConfigFeatureState)),
        tap(([action, globalConfig]) => {
          // Send the entire settings object to electron for overlay initialization
          window.ea.sendSettingsUpdate(globalConfig);
        }),
      ),
    { dispatch: false },
  );

  notifyElectronAboutCfgChangeInitially = createEffect(
    () =>
      this._actions$.pipe(
        ofType(loadAllData),
        filter(() => this._isElectron),
        tap(({ appDataComplete }) => {
          const cfg = appDataComplete.globalConfig || DEFAULT_GLOBAL_CONFIG;
          // Send initial settings to electron for overlay initialization
          window.ea.sendSettingsUpdate(cfg);
        }),
      ),
    { dispatch: false },
  );
}
