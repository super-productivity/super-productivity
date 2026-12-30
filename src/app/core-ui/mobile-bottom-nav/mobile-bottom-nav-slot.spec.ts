import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import { AppFeaturesConfig } from '../../features/config/global-config.model';
import { LS } from '../../core/persistence/storage-keys.const';
import { PluginMenuEntryCfg } from '../../plugins/plugin-api.model';
import {
  BOTTOM_NAV_SLOT_OPTIONS,
  BottomNavSlotOption,
  findBottomNavSlot,
  getAvailableBottomNavSlotOptions,
  getBottomNavSlotPickerOptions,
  isBottomNavSlotActive,
  readStoredBottomNavSlot,
  resolveBottomNavSlot,
  writeStoredBottomNavSlot,
} from './mobile-bottom-nav-slot';

describe('mobile bottom nav slot', () => {
  const features = (over: Partial<AppFeaturesConfig> = {}): AppFeaturesConfig => ({
    ...DEFAULT_GLOBAL_CONFIG.appFeatures,
    ...over,
  });

  describe('resolveBottomNavSlot', () => {
    it('defaults to Planner when nothing is stored', () => {
      expect(resolveBottomNavSlot(null, features())?.id).toBe('planner');
    });

    BOTTOM_NAV_SLOT_OPTIONS.forEach((option) => {
      it(`resolves the stored "${option.id}" option`, () => {
        expect(resolveBottomNavSlot(option.id, features())).toBe(option);
      });
    });

    it('falls back to Planner for an unknown stored value', () => {
      expect(resolveBottomNavSlot('nonsense', features())?.id).toBe('planner');
      expect(resolveBottomNavSlot('', features())?.id).toBe('planner');
    });

    it('falls back to Planner when the stored option is disabled', () => {
      expect(
        resolveBottomNavSlot('boards', features({ isBoardsEnabled: false }))?.id,
      ).toBe('planner');
      expect(
        resolveBottomNavSlot('schedule', features({ isSchedulerEnabled: false }))?.id,
      ).toBe('planner');
      expect(
        resolveBottomNavSlot('search', features({ isSearchEnabled: false }))?.id,
      ).toBe('planner');
    });

    it('keeps an enabled choice while Planner is disabled', () => {
      expect(
        resolveBottomNavSlot('inbox', features({ isPlannerEnabled: false }))?.id,
      ).toBe('inbox');
    });

    it('hides the slot when the fallback Planner is disabled too', () => {
      const noPlanner = features({ isPlannerEnabled: false });
      expect(resolveBottomNavSlot(null, noPlanner)).toBeNull();
      expect(resolveBottomNavSlot('planner', noPlanner)).toBeNull();
      expect(
        resolveBottomNavSlot('boards', { ...noPlanner, isBoardsEnabled: false }),
      ).toBeNull();
    });
  });

  describe('getAvailableBottomNavSlotOptions', () => {
    it('offers every option by default', () => {
      expect(getAvailableBottomNavSlotOptions(features()).map((o) => o.id)).toEqual([
        'planner',
        'inbox',
        'boards',
        'schedule',
        'search',
      ]);
    });

    it('leaves out options whose feature is disabled, but always offers Inbox', () => {
      const ids = getAvailableBottomNavSlotOptions(
        features({
          isPlannerEnabled: false,
          isBoardsEnabled: false,
          isSchedulerEnabled: false,
          isSearchEnabled: false,
        }),
      ).map((o) => o.id);
      expect(ids).toEqual(['inbox']);
    });
  });

  describe('views', () => {
    const views = [
      { id: 'v1', title: 'Week focus', cols: 1 },
      { id: 'v2', title: 'Kanban', cols: 3 },
    ];

    it('offers each view in place of the generic Views entry', () => {
      const options = getAvailableBottomNavSlotOptions(features(), { views });
      expect(options.map((o) => o.id)).toEqual([
        'planner',
        'inbox',
        'view:v1',
        'view:v2',
        'schedule',
        'search',
      ]);
      const kanban = options[3];
      expect(kanban.kind === 'route' && kanban.route).toBe('/boards/v2');
      expect(kanban.kind === 'route' && kanban.labelKey).toBe('Kanban');
      expect(kanban.icon).toBe('view_kanban');
      expect(options[2].icon).toBe('view_list');
    });

    it('resolves a pinned view', () => {
      expect(resolveBottomNavSlot('view:v2', features(), { views })?.id).toBe('view:v2');
    });

    it('opens the last view for a stored generic entry or a deleted view', () => {
      expect(resolveBottomNavSlot('boards', features(), { views })?.id).toBe('boards');
      expect(resolveBottomNavSlot('view:gone', features(), { views })?.id).toBe('boards');
    });

    it('falls back to Planner when Views are disabled', () => {
      const off = features({ isBoardsEnabled: false });
      expect(resolveBottomNavSlot('view:v1', off, { views })?.id).toBe('planner');
      expect(getAvailableBottomNavSlotOptions(off, { views }).map((o) => o.id)).toEqual([
        'planner',
        'inbox',
        'schedule',
        'search',
      ]);
    });
  });

  describe('plugin entries', () => {
    const entry = (pluginId: string, label: string): PluginMenuEntryCfg => ({
      pluginId,
      label,
      onClick: () => undefined,
    });
    const entries = [
      entry('p1', 'Doc Mode'),
      entry('p1', 'Other'),
      entry('p2', 'Kanban'),
    ];

    it('offers every registered entry after the built-in options', () => {
      const ids = getAvailableBottomNavSlotOptions(features(), {
        pluginEntries: entries,
      }).map((o) => o.id);
      expect(ids.slice(5)).toEqual([
        'plugin:p1:Doc Mode',
        'plugin:p1:Other',
        'plugin:p2:Kanban',
      ]);
    });

    it('resolves a stored entry, with a fallback icon', () => {
      const slot = resolveBottomNavSlot('plugin:p2:Kanban', features(), {
        pluginEntries: entries,
      });
      expect(slot?.kind).toBe('plugin');
      expect(slot?.icon).toBe('extension');
      expect(slot?.kind === 'plugin' && slot.pluginId).toBe('p2');
    });

    it("falls back to the plugin's first entry when the label changed", () => {
      expect(
        resolveBottomNavSlot('plugin:p1:Renamed', features(), { pluginEntries: entries })
          ?.id,
      ).toBe('plugin:p1:Doc Mode');
    });

    it('falls back to Planner while the plugin is not (yet) registered', () => {
      expect(
        resolveBottomNavSlot('plugin:p3:Gone', features(), { pluginEntries: entries })
          ?.id,
      ).toBe('planner');
      expect(
        resolveBottomNavSlot('plugin:p1:Doc Mode', features(), { pluginEntries: [] })?.id,
      ).toBe('planner');
    });
  });

  describe('isBottomNavSlotActive', () => {
    const route = (id: string): BottomNavSlotOption =>
      BOTTOM_NAV_SLOT_OPTIONS.find((o) => o.id === id)!;
    const plugin: BottomNavSlotOption = {
      kind: 'plugin',
      id: 'plugin:p1:Doc Mode',
      pluginId: 'p1',
      label: 'Doc Mode',
      icon: 'extension',
      onClick: () => undefined,
    };

    it('is active on the slot route and below it', () => {
      expect(isBottomNavSlotActive(route('schedule'), '/schedule')).toBe(true);
      expect(isBottomNavSlotActive(route('planner'), '/planner?x=1')).toBe(true);
      expect(isBottomNavSlotActive(plugin, '/plugins/p1/index')).toBe(true);
    });

    it('is not active on a sibling route that shares the prefix', () => {
      expect(isBottomNavSlotActive(route('schedule'), '/scheduled-list')).toBe(false);
      expect(isBottomNavSlotActive(plugin, '/plugins/p12/index')).toBe(false);
    });

    it('is not active without a slot', () => {
      expect(isBottomNavSlotActive(null, '/planner')).toBe(false);
    });
  });

  // The panels button has no destination by default: `null` means it shows
  // the panels, so a stale choice must give `null`, never Planner.
  describe('findBottomNavSlot', () => {
    const views = [{ id: 'v1', title: 'Week focus', cols: 1 }];
    const pluginEntries: PluginMenuEntryCfg[] = [
      { pluginId: 'p1', label: 'Doc Mode', onClick: () => undefined },
    ];

    it('is null when nothing is stored', () => {
      expect(findBottomNavSlot(null, features())).toBeNull();
    });

    it('resolves a stored destination', () => {
      expect(findBottomNavSlot('search', features())?.id).toBe('search');
      expect(findBottomNavSlot('view:v1', features(), { views })?.id).toBe('view:v1');
      expect(
        findBottomNavSlot('plugin:p1:Doc Mode', features(), { pluginEntries })?.id,
      ).toBe('plugin:p1:Doc Mode');
    });

    it('is null for a destination that is gone or disabled', () => {
      expect(findBottomNavSlot('nonsense', features())).toBeNull();
      expect(
        findBottomNavSlot('plugin:p2:Gone', features(), { pluginEntries }),
      ).toBeNull();
      expect(
        findBottomNavSlot('search', features({ isSearchEnabled: false })),
      ).toBeNull();
      expect(
        findBottomNavSlot('view:v1', features({ isBoardsEnabled: false }), { views }),
      ).toBeNull();
    });

    it('opens the last view for a deleted view', () => {
      expect(findBottomNavSlot('view:gone', features(), { views })?.id).toBe('boards');
    });
  });

  describe('getBottomNavSlotPickerOptions', () => {
    const route = (id: string): BottomNavSlotOption =>
      BOTTOM_NAV_SLOT_OPTIONS.find((o) => o.id === id)!;

    it("leaves out the other slot's destination", () => {
      expect(
        getBottomNavSlotPickerOptions(
          BOTTOM_NAV_SLOT_OPTIONS,
          null,
          route('planner'),
        ).map((o) => o.id),
      ).toEqual(['inbox', 'boards', 'schedule', 'search']);
    });

    it('offers everything when the other slot has no destination', () => {
      expect(
        getBottomNavSlotPickerOptions(BOTTOM_NAV_SLOT_OPTIONS, route('planner'), null)
          .length,
      ).toBe(5);
    });

    it('keeps its own choice when both slots show the same one', () => {
      const planner = route('planner');
      expect(
        getBottomNavSlotPickerOptions(BOTTOM_NAV_SLOT_OPTIONS, planner, planner).map(
          (o) => o.id,
        ),
      ).toEqual(['planner', 'inbox', 'boards', 'schedule', 'search']);
    });
  });

  describe('persistence', () => {
    afterEach(() => {
      localStorage.removeItem(LS.BOTTOM_NAV_SLOT);
      localStorage.removeItem(LS.BOTTOM_NAV_PANELS_SLOT);
    });

    it('round-trips the choice through localStorage', () => {
      expect(readStoredBottomNavSlot('primary')).toBeNull();
      writeStoredBottomNavSlot('primary', 'inbox');
      expect(localStorage.getItem(LS.BOTTOM_NAV_SLOT)).toBe('inbox');
      expect(readStoredBottomNavSlot('primary')).toBe('inbox');
    });

    it('stores the panels button under its own key', () => {
      writeStoredBottomNavSlot('panels', 'search');
      expect(localStorage.getItem(LS.BOTTOM_NAV_PANELS_SLOT)).toBe('search');
      expect(readStoredBottomNavSlot('panels')).toBe('search');
      expect(readStoredBottomNavSlot('primary')).toBeNull();
    });

    it('clears the choice to restore the default', () => {
      writeStoredBottomNavSlot('panels', 'search');
      writeStoredBottomNavSlot('panels', null);
      expect(localStorage.getItem(LS.BOTTOM_NAV_PANELS_SLOT)).toBeNull();
      expect(readStoredBottomNavSlot('panels')).toBeNull();
    });

    it('survives storage that throws', () => {
      spyOn(Storage.prototype, 'getItem').and.throwError('denied');
      spyOn(Storage.prototype, 'setItem').and.throwError('denied');
      const removeItem = spyOn(Storage.prototype, 'removeItem').and.throwError('denied');
      expect(readStoredBottomNavSlot('panels')).toBeNull();
      expect(() => writeStoredBottomNavSlot('panels', 'inbox')).not.toThrow();
      expect(() => writeStoredBottomNavSlot('panels', null)).not.toThrow();
      // afterEach clears storage before Jasmine removes the spy.
      removeItem.and.callThrough();
    });
  });
});
