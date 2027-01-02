import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Subject } from 'rxjs';
import { Action } from '@ngrx/store';
import { GlobalConfigEffects } from './global-config.effects';
import {
  mapKeyboardConfigToQwerty,
  mapShortcutToQwerty,
} from '../keyboard-shortcut.util';
import {
  KeyboardLayout,
  KeyboardLayoutService,
} from '../../../core/keyboard-layout/keyboard-layout.service';
import { DateService } from 'src/app/core/date/date.service';
import { LanguageService } from '../../../core/language/language.service';
import { LanguageCode } from '../../../core/locale.constants';
import { SnackService } from '../../../core/snack/snack.service';
import { updateGlobalConfigSection } from './global-config.actions';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { AppStateActions } from '../../../root-store/app-state/app-state.actions';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { allDataWasLoaded } from '../../../root-store/meta/all-data-was-loaded.actions';
import { DEFAULT_GLOBAL_CONFIG } from '../default-global-config.const';
import { AppFeaturesConfig } from '../global-config.model';
import { KeyboardConfig } from '@sp/keyboard-config';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { selectAllTasks } from '../../tasks/store/task.selectors';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { IS_MAC_TOKEN } from '../../../util/is-mac';
import {
  selectConfigFeatureState,
  selectLocalizationConfig,
} from './global-config.reducer';
import { bulkApplyOperations } from '../../../op-log/apply/bulk-hydration.action';
import { Operation, OpType } from '../../../op-log/core/operation.types';
import { ReminderLocalSettingsService } from '../../../core/persistence/reminder-local-settings.service';
import { AppDataComplete } from '../../../op-log/model/model-config';

describe('GlobalConfigEffects', () => {
  let effects: GlobalConfigEffects;
  let actions$: Subject<Action>;
  let dateServiceSpy: jasmine.SpyObj<DateService>;
  let store: MockStore;

  const setup = (
    isElectron = false,
    isMac = false,
    keyboardLayoutService?: KeyboardLayoutService,
  ): void => {
    actions$ = new Subject<Action>();
    dateServiceSpy = jasmine.createSpyObj('DateService', [
      'setStartOfNextDayDiff',
      'todayStr',
      'getStartOfNextDayDiffMs',
    ]);
    dateServiceSpy.todayStr.and.returnValue('2026-02-20');
    dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(0);

    TestBed.configureTestingModule({
      providers: [
        GlobalConfigEffects,
        provideMockActions(() => actions$),
        provideMockStore(),
        { provide: LOCAL_ACTIONS, useValue: actions$ },
        { provide: DateService, useValue: dateServiceSpy },
        {
          provide: LanguageService,
          useValue: { setLng: jasmine.createSpy('setLng') },
        },
        {
          provide: SnackService,
          useValue: { open: jasmine.createSpy('open') },
        },
        { provide: IS_ELECTRON_TOKEN, useValue: isElectron },
        { provide: IS_MAC_TOKEN, useValue: isMac },
        {
          provide: KeyboardLayoutService,
          useValue: keyboardLayoutService || new KeyboardLayoutService(),
        },
      ],
    });

    store = TestBed.inject(MockStore);
    store.overrideSelector(selectAllTasks, []);
    effects = TestBed.inject(GlobalConfigEffects);
    effects.setStartOfNextDayDiffOnLoad.subscribe();
  };

  afterEach(() => {
    if (store) {
      store.resetSelectors();
    }
  });

  describe('applyLanguageFromState$', () => {
    beforeEach(() => setup());

    // `undefined`: nothing chosen yet, `null`: "System default" chosen
    [undefined, null, LanguageCode.de].forEach((lng) => {
      it(`should pass the stored language "${lng}" to the LanguageService`, () => {
        store.overrideSelector(selectLocalizationConfig, { lng });

        effects.applyLanguageFromState$.subscribe();

        expect(TestBed.inject(LanguageService).setLng).toHaveBeenCalledOnceWith(lng);
      });
    });
  });

  describe('snackUpdate$', () => {
    beforeEach(() => {
      setup();
      effects.snackUpdate$.subscribe();
    });

    it('should confirm a changed setting', () => {
      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 4 },
        }),
      );

      expect(TestBed.inject(SnackService).open).toHaveBeenCalledTimes(1);
    });

    it('should stay quiet for an App Features switch, which shows its own state', () => {
      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'appFeatures',
          sectionCfg: { isBoardsEnabled: true } as Partial<AppFeaturesConfig>,
        }),
      );

      expect(TestBed.inject(SnackService).open).not.toHaveBeenCalled();
    });
  });

  describe('setStartOfNextDayDiffOnChange', () => {
    beforeEach(() => setup());
    it('should call setStartOfNextDayDiff when startOfNextDay is set to a non-zero value', () => {
      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 4 },
        }),
      );

      expect(dateServiceSpy.setStartOfNextDayDiff).toHaveBeenCalledWith('04:00', 4);
    });

    it('should call setStartOfNextDayDiff when startOfNextDay is set to 0', () => {
      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 0 },
        }),
      );

      expect(dateServiceSpy.setStartOfNextDayDiff).toHaveBeenCalledWith('00:00', 0);
    });

    it('should not call setStartOfNextDayDiff for other config sections', () => {
      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'keyboard',
          sectionCfg: { globalShowHide: 'Ctrl+Shift+X' },
        }),
      );

      expect(dateServiceSpy.setStartOfNextDayDiff).not.toHaveBeenCalled();
      expect(dispatched.length).toBe(0);
    });

    it('should dispatch setTodayString when startOfNextDay changes', () => {
      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 4 },
        }),
      );

      expect(dispatched).toContain(
        AppStateActions.setTodayString({
          todayStr: '2026-02-20',
          startOfNextDayDiffMs: 0,
        }),
      );
    });

    it('should dispatch updateTasks when todayStr shifts and tasks have old dueDay', () => {
      // First call returns old date, second call (after setStartOfNextDayDiff) returns new date
      dateServiceSpy.todayStr.and.returnValues('2026-02-20', '2026-02-19');

      store.overrideSelector(selectAllTasks, [
        { id: 'task1', dueDay: '2026-02-20' } as any,
        { id: 'task2', dueDay: '2026-02-20' } as any,
        { id: 'task3', dueDay: '2026-02-18' } as any,
      ]);
      store.refreshState();

      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 4 },
        }),
      );

      const updateTasksAction = dispatched.find(
        (a) => a.type === TaskSharedActions.updateTasks.type,
      );
      expect(updateTasksAction).toBeTruthy();
      expect((updateTasksAction as any).tasks).toEqual([
        { id: 'task1', changes: { dueDay: '2026-02-19' } },
        { id: 'task2', changes: { dueDay: '2026-02-19' } },
      ]);
    });

    it('should not dispatch updateTasks when todayStr does not change', () => {
      // Both calls return the same date
      dateServiceSpy.todayStr.and.returnValue('2026-02-20');

      store.overrideSelector(selectAllTasks, [
        { id: 'task1', dueDay: '2026-02-20' } as any,
      ]);
      store.refreshState();

      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 0 },
        }),
      );

      const updateTasksAction = dispatched.find(
        (a) => a.type === TaskSharedActions.updateTasks.type,
      );
      expect(updateTasksAction).toBeUndefined();
    });

    it('should dispatch setTodayString with todayStr and startOfNextDayDiffMs', () => {
      dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(14400000);
      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((action) => {
        dispatched.push(action);
      });

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { startOfNextDay: 4 },
        }),
      );

      expect(dispatched).toContain(
        AppStateActions.setTodayString({
          todayStr: '2026-02-20',
          startOfNextDayDiffMs: 14400000,
        }),
      );
    });

    it('should normalize invalid startOfNextDayTime before updating DateService', () => {
      const dispatched: Action[] = [];
      effects.setStartOfNextDayDiffOnChange.subscribe((a) => dispatched.push(a));

      actions$.next(
        updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: {
            startOfNextDay: 4,
            startOfNextDayTime: '24:00',
          },
        }),
      );

      expect(dateServiceSpy.setStartOfNextDayDiff).toHaveBeenCalledWith('00:00', 0);
    });
  });

  describe('setStartOfNextDayDiffOnLoad', () => {
    beforeEach(() => setup());
    it('should call setStartOfNextDayDiff when loadAllData is dispatched', () => {
      actions$.next(
        loadAllData({
          appDataComplete: {
            globalConfig: {
              ...DEFAULT_GLOBAL_CONFIG,
              misc: {
                ...DEFAULT_GLOBAL_CONFIG.misc,
                startOfNextDay: 4,
                startOfNextDayTime: undefined,
              },
            },
          } as unknown as AppDataComplete,
        }),
      );

      expect(dateServiceSpy.setStartOfNextDayDiff).toHaveBeenCalledWith('04:00', 4);
    });

    it('should dispatch setTodayString when loadAllData is dispatched', () => {
      dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(14400000);
      let emittedAction: Action | undefined;
      effects.setStartOfNextDayDiffOnLoad.subscribe((action) => {
        emittedAction = action;
      });

      actions$.next(
        loadAllData({
          appDataComplete: {
            globalConfig: {
              ...DEFAULT_GLOBAL_CONFIG,
              misc: {
                ...DEFAULT_GLOBAL_CONFIG.misc,
                startOfNextDay: 4,
                startOfNextDayTime: undefined,
              },
            },
          } as any,
        }),
      );

      expect(emittedAction).toEqual(
        AppStateActions.setTodayString({
          todayStr: '2026-02-20',
          startOfNextDayDiffMs: 14400000,
        }),
      );
    });

    it('should normalize invalid loaded startOfNextDayTime before updating DateService', () => {
      actions$.next(
        loadAllData({
          appDataComplete: {
            globalConfig: {
              ...DEFAULT_GLOBAL_CONFIG,
              misc: {
                ...DEFAULT_GLOBAL_CONFIG.misc,
                startOfNextDay: 4,
                startOfNextDayTime: '24:00',
              },
            },
          } as any,
        }),
      );

      expect(dateServiceSpy.setStartOfNextDayDiff).toHaveBeenCalledWith('00:00', 0);
    });
  });

  describe('migrateLegacyAlarmStyleReminderSetting$', () => {
    const storageKey = 'sp_reminder_local_settings';

    beforeEach(() => {
      localStorage.removeItem(storageKey);
      setup();
    });

    afterEach(() => localStorage.removeItem(storageKey));

    it('copies the stored legacy value to local settings when no local entry exists', () => {
      effects.migrateLegacyAlarmStyleReminderSetting$.subscribe();

      actions$.next(
        loadAllData({
          appDataComplete: {
            globalConfig: {
              ...DEFAULT_GLOBAL_CONFIG,
              reminder: {
                ...DEFAULT_GLOBAL_CONFIG.reminder,
                useAlarmStyleReminders: true,
              },
            },
          } as any,
        }),
      );

      expect(
        TestBed.inject(ReminderLocalSettingsService).settings().useAlarmStyleReminders,
      ).toBe(true);
    });
  });

  describe('shortcut mapping logic', () => {
    beforeEach(() => setup());
    let mockLayout: KeyboardLayout;

    beforeEach(() => {
      // Create a mock keyboard layout representing QWERTZ
      mockLayout = new Map([
        ['KeyA', 'a'],
        ['KeyB', 'b'],
        ['KeyY', 'z'],
        ['KeyZ', 'y'],
        ['Digit1', '1'],
        ['Digit2', '2'],
        ['BracketRight', '+'],
      ]);
    });

    describe('mapShortcutToQwerty', () => {
      it('should handle QWERTZ Y -> Z mapping', () => {
        expect(mapShortcutToQwerty('Ctrl+Y', mockLayout)).toBe('Ctrl+Z');
        expect(mapShortcutToQwerty('Ctrl+y', mockLayout)).toBe('Ctrl+Z');
      });

      it('should handle QWERTZ Z -> Y mapping', () => {
        expect(mapShortcutToQwerty('Ctrl+Z', mockLayout)).toBe('Ctrl+Y');
        expect(mapShortcutToQwerty('Ctrl+z', mockLayout)).toBe('Ctrl+Y');
      });

      it('should handle digit keys', () => {
        expect(mapShortcutToQwerty('Ctrl+1', mockLayout)).toBe('Ctrl+1');
        expect(mapShortcutToQwerty('Ctrl+Alt+2', mockLayout)).toBe('Ctrl+Alt+2');
      });

      it('should map punctuation key according to qwertyCodeMap (BracketRight -> + key on German layout)', () => {
        expect(mapShortcutToQwerty('Ctrl++', mockLayout)).toBe('Ctrl+]');
        expect(mapShortcutToQwerty('+', mockLayout)).toBe(']');
      });

      it('should return unchanged if character is not found in layout', () => {
        expect(mapShortcutToQwerty('Ctrl+F2', mockLayout)).toBe('Ctrl+F2');
        expect(mapShortcutToQwerty('Ctrl+Y', new Map())).toBe('Ctrl+Y');
      });

      it('should return null/undefined/empty inputs unchanged', () => {
        expect(mapShortcutToQwerty(null, mockLayout)).toBeNull();
        expect(mapShortcutToQwerty(undefined, mockLayout)).toBeUndefined();
        expect(mapShortcutToQwerty('', mockLayout)).toBe('');
      });
    });

    describe('mapKeyboardConfigToQwerty', () => {
      it('should map keyboard config shortcuts', () => {
        const keyboardCfg = {
          globalShowHide: 'Ctrl+Y',
          globalToggleTaskStart: 'Ctrl++',
          globalAddNote: 'Ctrl+F2',
          globalAddTask: null,
          globalToggleTaskWidget: undefined,
          toggleBacklog: 'Ctrl+Y',
        } as KeyboardConfig;

        const result = mapKeyboardConfigToQwerty(keyboardCfg, mockLayout);

        expect(result.globalShowHide).toBe('Ctrl+Z');
        expect(result.globalToggleTaskStart).toBe('Ctrl+]');
        expect(result.globalAddNote).toBe('Ctrl+F2');
        expect(result.globalAddTask).toBeNull();
        expect(result.globalToggleTaskWidget).toBeUndefined();
        expect(result.toggleBacklog).toBe('Ctrl+Y');
      });
    });
  });

  describe('global shortcut effects', () => {
    let registerGlobalShortcutsSpy: jasmine.Spy;

    beforeEach(() => {
      registerGlobalShortcutsSpy = jasmine.createSpy('registerGlobalShortcuts');
      (window as any).ea = {
        registerGlobalShortcuts: registerGlobalShortcutsSpy,
      };
    });

    afterEach(() => {
      delete (window as any).ea;
    });

    describe('updateGlobalShortcut$', () => {
      it('should register shortcuts in Electron', () => {
        setup(true, false);
        effects.updateGlobalShortcut$.subscribe();

        const keyboardCfg = {
          ...DEFAULT_GLOBAL_CONFIG.keyboard,
          globalShowHide: 'Ctrl+X',
        };
        actions$.next(
          updateGlobalConfigSection({
            sectionKey: 'keyboard',
            sectionCfg: keyboardCfg,
          }),
        );

        expect(registerGlobalShortcutsSpy).toHaveBeenCalledWith(keyboardCfg);
      });

      it('should translate shortcuts to QWERTY on macOS Electron', () => {
        const keyboardLayoutService = new KeyboardLayoutService();
        setup(true, true, keyboardLayoutService);
        keyboardLayoutService.setLayout(
          new Map([
            ['KeyY', 'z'],
            ['KeyZ', 'y'],
          ]),
        );
        effects.updateGlobalShortcut$.subscribe();

        const keyboardCfg = {
          ...DEFAULT_GLOBAL_CONFIG.keyboard,
          globalShowHide: 'Ctrl+Y',
        };
        actions$.next(
          updateGlobalConfigSection({
            sectionKey: 'keyboard',
            sectionCfg: keyboardCfg,
          }),
        );

        // Ctrl+Y on QWERTZ is KeyY, which is Ctrl+Z on QWERTY
        expect(registerGlobalShortcutsSpy).toHaveBeenCalledWith(
          jasmine.objectContaining({
            globalShowHide: 'Ctrl+Z',
          }),
        );
      });

      it('should NOT register shortcuts if NOT in Electron', () => {
        setup(false, false);
        effects.updateGlobalShortcut$.subscribe();
        actions$.next(
          updateGlobalConfigSection({
            sectionKey: 'keyboard',
            sectionCfg: DEFAULT_GLOBAL_CONFIG.keyboard,
          }),
        );
        expect(registerGlobalShortcutsSpy).not.toHaveBeenCalled();
      });
    });

    describe('registerGlobalShortcutsFromState$', () => {
      const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));
      const withKeyboard = (globalShowHide: string): KeyboardConfig => ({
        ...DEFAULT_GLOBAL_CONFIG.keyboard,
        globalShowHide,
      });
      const setStoreKeyboard = (keyboard: KeyboardConfig): void => {
        store.overrideSelector(selectConfigFeatureState, {
          ...DEFAULT_GLOBAL_CONFIG,
          keyboard,
        });
        store.refreshState();
      };
      const keyboardOp = (entityId: string): Action =>
        bulkApplyOperations({
          operations: [
            { entityType: 'GLOBAL_CONFIG', entityId, opType: OpType.Update } as Operation,
          ],
        });
      const snapshotLoad = (keyboard: KeyboardConfig): Action =>
        loadAllData({
          appDataComplete: {
            globalConfig: { ...DEFAULT_GLOBAL_CONFIG, keyboard },
          } as any,
        });

      it('should register the store config once hydration is done', async () => {
        setup(true, false);
        setStoreKeyboard(withKeyboard('Ctrl+X'));
        effects.registerGlobalShortcutsFromState$.subscribe();

        actions$.next(allDataWasLoaded());
        await flush();

        expect(registerGlobalShortcutsSpy).toHaveBeenCalledOnceWith(
          withKeyboard('Ctrl+X'),
        );
      });

      // #12152: the boot snapshot still holds the old shortcut; the user's change is
      // replayed as a tail op afterwards. The stale one must never be registered,
      // otherwise Electron reports "Global Shortcut registration failed".
      it('should never register the stale snapshot shortcut during boot', async () => {
        setup(true, false);
        setStoreKeyboard(withKeyboard('Ctrl+Shift+X'));
        effects.registerGlobalShortcutsFromState$.subscribe();

        actions$.next(snapshotLoad(withKeyboard('Ctrl+Shift+X')));
        setStoreKeyboard(withKeyboard('Ctrl+Alt+Shift+X'));
        actions$.next(keyboardOp('keyboard'));
        actions$.next(allDataWasLoaded());
        await flush();

        expect(registerGlobalShortcutsSpy).toHaveBeenCalledOnceWith(
          withKeyboard('Ctrl+Alt+Shift+X'),
        );
      });

      it('should re-register when a keyboard op is replayed after boot', async () => {
        setup(true, false);
        setStoreKeyboard(withKeyboard('Ctrl+X'));
        effects.registerGlobalShortcutsFromState$.subscribe();
        actions$.next(allDataWasLoaded());
        await flush();

        setStoreKeyboard(withKeyboard('Ctrl+Y'));
        actions$.next(keyboardOp('keyboard'));
        await flush();

        expect(registerGlobalShortcutsSpy).toHaveBeenCalledTimes(2);
        expect(registerGlobalShortcutsSpy.calls.mostRecent().args[0]).toEqual(
          withKeyboard('Ctrl+Y'),
        );
      });

      it('should re-register on a data import after boot', async () => {
        setup(true, false);
        setStoreKeyboard(withKeyboard('Ctrl+X'));
        effects.registerGlobalShortcutsFromState$.subscribe();
        actions$.next(allDataWasLoaded());
        await flush();

        setStoreKeyboard(withKeyboard('Ctrl+Y'));
        actions$.next(snapshotLoad(withKeyboard('Ctrl+Y')));
        await flush();

        expect(registerGlobalShortcutsSpy).toHaveBeenCalledTimes(2);
        expect(registerGlobalShortcutsSpy.calls.mostRecent().args[0]).toEqual(
          withKeyboard('Ctrl+Y'),
        );
      });

      it('should ignore replayed ops that do not touch the keyboard config', async () => {
        setup(true, false);
        setStoreKeyboard(DEFAULT_GLOBAL_CONFIG.keyboard);
        effects.registerGlobalShortcutsFromState$.subscribe();
        actions$.next(allDataWasLoaded());
        await flush();

        actions$.next(keyboardOp('misc'));
        await flush();

        expect(registerGlobalShortcutsSpy).toHaveBeenCalledTimes(1);
      });

      it('should NOT register shortcuts if NOT in Electron', async () => {
        setup(false, false);
        setStoreKeyboard(DEFAULT_GLOBAL_CONFIG.keyboard);
        effects.registerGlobalShortcutsFromState$.subscribe();
        actions$.next(allDataWasLoaded());
        await flush();

        expect(registerGlobalShortcutsSpy).not.toHaveBeenCalled();
      });

      it('should wait for layout and translate to QWERTY on macOS Electron', (done) => {
        const keyboardLayoutService = new KeyboardLayoutService();
        setup(true, true, keyboardLayoutService);
        // layoutReady stays pending until setLayout below
        setStoreKeyboard(withKeyboard('Ctrl+Y'));

        effects.registerGlobalShortcutsFromState$.subscribe(() => {
          expect(registerGlobalShortcutsSpy).toHaveBeenCalledWith(
            jasmine.objectContaining({ globalShowHide: 'Ctrl+Z' }),
          );
          done();
        });

        actions$.next(allDataWasLoaded());

        // resolve the layout in a macrotask so the await is exercised
        setTimeout(() => {
          keyboardLayoutService.setLayout(
            new Map([
              ['KeyY', 'z'],
              ['KeyZ', 'y'],
            ]),
          );
        });
      });
    });
  });
});
