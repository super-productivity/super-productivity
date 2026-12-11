import { AppFeaturesConfig } from '../../features/config/global-config.model';
import { INBOX_PROJECT } from '../../features/project/project.const';
import { LS } from '../../core/persistence/storage-keys.const';
import { T } from '../../t.const';
import { NAV_SECTION_ICON } from '../magic-side-nav/nav-section-icons.const';
import { PluginMenuEntryCfg } from '../../plugins/plugin-api.model';
import { BoardCfg } from '../../features/boards/boards.model';
import { getViewIcon } from '../../features/boards/boards.util';

export type BottomNavRouteSlotId = 'planner' | 'inbox' | 'boards' | 'schedule' | 'search';

export interface BottomNavRouteSlot {
  kind: 'route';
  // `view:<boardId>`: one saved view.
  id: BottomNavRouteSlotId | `${typeof VIEW_SLOT_PREFIX}${string}`;
  route: string;
  icon: string;
  // A translation key, or a view's own title (the translate pipe passes it through).
  labelKey: string;
  // Unset: always available.
  featureKey?: keyof AppFeaturesConfig;
}

/** A plugin's side-nav entry (`registerMenuEntry`); a tap runs its action. */
export interface BottomNavPluginSlot {
  kind: 'plugin';
  // `plugin:<pluginId>:<label>`: a plugin may register several entries.
  id: string;
  pluginId: string;
  label: string;
  icon: string;
  onClick: () => void;
}

export type BottomNavSlotOption = BottomNavRouteSlot | BottomNavPluginSlot;

export const DEFAULT_BOTTOM_NAV_SLOT: BottomNavRouteSlotId = 'planner';

const PLUGIN_SLOT_PREFIX = 'plugin:';
const VIEW_SLOT_PREFIX = 'view:';

/** What the slot needs besides the app features: plugin entries and views. */
export interface BottomNavSlotSources {
  pluginEntries?: readonly PluginMenuEntryCfg[];
  views?: readonly Pick<BoardCfg, 'id' | 'title' | 'cols'>[];
}

export const BOTTOM_NAV_SLOT_OPTIONS: readonly BottomNavRouteSlot[] = [
  {
    kind: 'route',
    id: 'planner',
    route: '/planner',
    icon: NAV_SECTION_ICON.PLANNER,
    labelKey: T.MH.PLANNER,
    featureKey: 'isPlannerEnabled',
  },
  {
    kind: 'route',
    id: 'inbox',
    route: `/project/${INBOX_PROJECT.id}/tasks`,
    icon: 'inbox',
    labelKey: T.G.INBOX_PROJECT_TITLE,
  },
  {
    kind: 'route',
    id: 'boards',
    route: '/boards',
    icon: NAV_SECTION_ICON.BOARDS,
    labelKey: T.MH.BOARDS,
    featureKey: 'isBoardsEnabled',
  },
  {
    kind: 'route',
    id: 'schedule',
    route: '/schedule',
    icon: NAV_SECTION_ICON.SCHEDULE,
    labelKey: T.MH.SCHEDULE,
    featureKey: 'isSchedulerEnabled',
  },
  {
    kind: 'route',
    id: 'search',
    route: '/search',
    icon: NAV_SECTION_ICON.SEARCH,
    labelKey: T.MH.SEARCH,
    featureKey: 'isSearchEnabled',
  },
];

const toPluginSlot = (entry: PluginMenuEntryCfg): BottomNavPluginSlot => ({
  kind: 'plugin',
  id: `${PLUGIN_SLOT_PREFIX}${entry.pluginId}:${entry.label}`,
  pluginId: entry.pluginId,
  label: entry.label,
  icon: entry.icon || 'extension',
  onClick: entry.onClick,
});

const toViewSlot = (
  view: Pick<BoardCfg, 'id' | 'title' | 'cols'>,
): BottomNavRouteSlot => ({
  kind: 'route',
  id: `${VIEW_SLOT_PREFIX}${view.id}`,
  route: `/boards/${view.id}`,
  icon: getViewIcon(view),
  labelKey: view.title,
  featureKey: 'isBoardsEnabled',
});

/**
 * The options of the slot menu. Each view is an option of its own, in place
 * of the generic Views entry (which opens the last view); that one is only
 * offered while there are no views.
 */
export const getAvailableBottomNavSlotOptions = (
  features: AppFeaturesConfig,
  { pluginEntries = [], views = [] }: BottomNavSlotSources = {},
): BottomNavSlotOption[] => [
  ...BOTTOM_NAV_SLOT_OPTIONS.flatMap((o) =>
    o.id === 'boards' && views.length ? views.map(toViewSlot) : [o],
  ).filter((o) => !o.featureKey || features[o.featureKey]),
  ...pluginEntries.map(toPluginSlot),
];

/**
 * The stored choice if it is known and its feature is enabled. A plugin choice
 * whose entry was renamed falls back to that plugin's first entry. The generic
 * Views entry (`boards`, stored before views were options of their own) and a
 * view that is gone resolve to the generic entry: it opens the last view.
 * `null` when none of that applies.
 *
 * Plugins register their entries after startup, so a stored plugin choice is
 * `null` until the plugin has loaded. The stored value is never rewritten
 * here, so the choice comes back once the entry appears.
 */
export const findBottomNavSlot = (
  storedId: string | null,
  features: AppFeaturesConfig,
  sources: BottomNavSlotSources = {},
): BottomNavSlotOption | null => {
  const available = getAvailableBottomNavSlotOptions(features, sources);
  const storedPluginId = storedId?.startsWith(PLUGIN_SLOT_PREFIX)
    ? storedId.slice(PLUGIN_SLOT_PREFIX.length).split(':')[0]
    : undefined;
  const isViews = storedId === 'boards' || !!storedId?.startsWith(VIEW_SLOT_PREFIX);
  const viewsFallback = BOTTOM_NAV_SLOT_OPTIONS.find(
    (o) => isViews && o.id === 'boards' && features.isBoardsEnabled,
  );
  return (
    available.find((o) => o.id === storedId) ??
    available.find((o) => o.kind === 'plugin' && o.pluginId === storedPluginId) ??
    viewsFallback ??
    null
  );
};

/**
 * The second slot: the stored choice (see `findBottomNavSlot`), else Planner.
 * `null` when Planner is the fallback but disabled: the slot is then hidden,
 * as it was before the slot became configurable.
 */
export const resolveBottomNavSlot = (
  storedId: string | null,
  features: AppFeaturesConfig,
  sources: BottomNavSlotSources = {},
): BottomNavSlotOption | null =>
  findBottomNavSlot(storedId, features, sources) ??
  findBottomNavSlot(DEFAULT_BOTTOM_NAV_SLOT, features, sources);

/**
 * A slot's picker leaves out what the other slot shows, so one destination is
 * not on the bar twice. Its own choice stays, should both have fallen back to
 * the same one.
 */
export const getBottomNavSlotPickerOptions = (
  options: readonly BottomNavSlotOption[],
  own: BottomNavSlotOption | null,
  other: BottomNavSlotOption | null,
): BottomNavSlotOption[] => options.filter((o) => o.id === own?.id || o.id !== other?.id);

/**
 * Whether `url` is the slot's page or below it. A bare `startsWith` would
 * also match a sibling route sharing the prefix (`/schedule` and
 * `/scheduled-list`).
 */
export const isBottomNavSlotActive = (
  slot: BottomNavSlotOption | null,
  url: string,
): boolean => {
  if (!slot) {
    return false;
  }
  // A plugin entry is an action; its page, when it opens one, lives here.
  const base = slot.kind === 'route' ? slot.route : `/plugins/${slot.pluginId}`;
  if (!url.startsWith(base)) {
    return false;
  }
  const rest = url.slice(base.length);
  return rest === '' || /^[/?#]/.test(rest);
};

/**
 * The bar's two swappable buttons: the second slot (Planner by default) and
 * the panels button. Device-local on purpose: the bar only exists on narrow
 * screens, so the choice belongs to the device and is never synced.
 */
const BOTTOM_NAV_SLOT_STORAGE_KEYS = {
  primary: LS.BOTTOM_NAV_SLOT,
  panels: LS.BOTTOM_NAV_PANELS_SLOT,
} as const;

export type BottomNavSlotKey = keyof typeof BOTTOM_NAV_SLOT_STORAGE_KEYS;

export const readStoredBottomNavSlot = (key: BottomNavSlotKey): string | null => {
  try {
    return localStorage.getItem(BOTTOM_NAV_SLOT_STORAGE_KEYS[key]);
  } catch {
    return null;
  }
};

/** `null` clears the choice: the slot goes back to its default. */
export const writeStoredBottomNavSlot = (
  key: BottomNavSlotKey,
  id: string | null,
): void => {
  try {
    if (id === null) {
      localStorage.removeItem(BOTTOM_NAV_SLOT_STORAGE_KEYS[key]);
    } else {
      localStorage.setItem(BOTTOM_NAV_SLOT_STORAGE_KEYS[key], id);
    }
  } catch {
    // Storage unavailable: the choice just lasts for this session.
  }
};
