import { SyncConfig } from './global-config.model';

/**
 * Local-only sync settings — two tiers, both per-device:
 *
 * - SCHEDULE keys (`syncInterval`, `isManualSyncOnly`): must NEVER leave the
 *   device. Stripped (`Omit`-style) at every upload boundary.
 * - DEVICE-IDENTITY keys (`syncProvider`, `isEnabled`, `isEncryptionEnabled`):
 *   exist on every device but the local value must win on hydration. On upload
 *   `syncProvider` is nulled (so a remote import never picks a provider for
 *   you); on hydration the local values are re-applied via
 *   {@link applyLocalOnlySyncSettingsToAppData}.
 *
 * The key arrays below are the single source of truth — both the
 * `LocalOnlySyncSettings` type and the reducer-side preservation helper
 * (`withLocalOnlySyncSettings`) derive from them.
 * Add a new local-only key here and the type + reducer + strip helpers pick it
 * up automatically.
 */
export const LOCAL_ONLY_SYNC_SCHEDULE_KEYS = [
  'syncInterval',
  'isManualSyncOnly',
] as const satisfies readonly (keyof SyncConfig)[];

export const LOCAL_ONLY_SYNC_DEVICE_KEYS = [
  'syncProvider',
  'isEnabled',
  'isEncryptionEnabled',
] as const satisfies readonly (keyof SyncConfig)[];

export const LOCAL_ONLY_SYNC_KEYS = [
  ...LOCAL_ONLY_SYNC_SCHEDULE_KEYS,
  ...LOCAL_ONLY_SYNC_DEVICE_KEYS,
] as const;

export type LocalOnlySyncSettings = Pick<
  SyncConfig,
  (typeof LOCAL_ONLY_SYNC_KEYS)[number]
>;

// Overwrite every local-only key on a remote incoming config with this device's
// value. Own-client replay intentionally bypasses this helper so a post-snapshot
// local operation is restored faithfully. Keys are sourced from LOCAL_ONLY_SYNC_KEYS
// so adding a new local-only key above preserves it here too.
export const withLocalOnlySyncSettings = (
  incomingSyncConfig: SyncConfig,
  localSyncConfig: SyncConfig,
): SyncConfig => {
  const merged = { ...incomingSyncConfig } as Record<string, unknown>;
  for (const key of LOCAL_ONLY_SYNC_KEYS) {
    merged[key] = localSyncConfig[key];
  }
  return merged as SyncConfig;
};

export const stripLocalOnlySyncScheduleSettings = <T extends Record<string, unknown>>(
  syncConfig: T,
): Omit<T, (typeof LOCAL_ONLY_SYNC_SCHEDULE_KEYS)[number]> => {
  const stripped = { ...syncConfig };
  for (const key of LOCAL_ONLY_SYNC_SCHEDULE_KEYS) {
    delete stripped[key];
  }
  return stripped;
};

export const stripLocalOnlyAlarmStyleReminderSetting = <
  T extends Record<string, unknown>,
>(
  reminderConfig: T,
): Omit<T, 'useAlarmStyleReminders'> => {
  const stripped = { ...reminderConfig };
  delete stripped['useAlarmStyleReminders'];
  return stripped;
};

const _stripLocalOnlySyncSettings = (
  syncConfig: Record<string, unknown>,
): Record<string, unknown> => ({
  ...stripLocalOnlySyncScheduleSettings(syncConfig),
  syncProvider: null,
});

const _updateSyncConfigInAppData = <T>(
  data: T,
  updateSyncConfig: (syncConfig: Record<string, unknown>) => Record<string, unknown>,
): T => {
  if (!data || typeof data !== 'object') {
    return data;
  }

  const typedData = data as Record<string, unknown>;
  if (!typedData['globalConfig'] || typeof typedData['globalConfig'] !== 'object') {
    return data;
  }

  const globalConfig = typedData['globalConfig'] as Record<string, unknown>;
  if (!globalConfig['sync'] || typeof globalConfig['sync'] !== 'object') {
    return data;
  }

  return {
    ...typedData,
    globalConfig: {
      ...globalConfig,
      sync: updateSyncConfig(globalConfig['sync'] as Record<string, unknown>),
    },
  } as T;
};

const _stripLocalOnlyAlarmStyleReminderFromAppData = <T>(data: T): T => {
  if (!data || typeof data !== 'object') {
    return data;
  }

  const typedData = data as Record<string, unknown>;
  const globalConfig = typedData['globalConfig'];
  if (!globalConfig || typeof globalConfig !== 'object') {
    return data;
  }

  const config = globalConfig as Record<string, unknown>;
  const reminderConfig = config['reminder'];
  if (!reminderConfig || typeof reminderConfig !== 'object') {
    return data;
  }

  const reminder = stripLocalOnlyAlarmStyleReminderSetting(
    reminderConfig as Record<string, unknown>,
  );
  if (Object.keys(reminder).length === Object.keys(reminderConfig).length) {
    return data;
  }

  return {
    ...typedData,
    globalConfig: {
      ...config,
      reminder,
    },
  } as T;
};

export const stripLocalOnlySyncSettingsFromGlobalConfig = (
  globalConfig: Record<string, unknown>,
): Record<string, unknown> => {
  const syncConfig = globalConfig['sync'];
  const globalConfigWithSync =
    syncConfig && typeof syncConfig === 'object'
      ? {
          ...globalConfig,
          sync: _stripLocalOnlySyncSettings(syncConfig as Record<string, unknown>),
        }
      : globalConfig;
  const reminderConfig = globalConfigWithSync['reminder'];
  if (!reminderConfig || typeof reminderConfig !== 'object') {
    return globalConfigWithSync;
  }
  const reminder = stripLocalOnlyAlarmStyleReminderSetting(
    reminderConfig as Record<string, unknown>,
  );
  if (Object.keys(reminder).length === Object.keys(reminderConfig).length) {
    return globalConfigWithSync;
  }
  return {
    ...globalConfigWithSync,
    reminder,
  };
};

export const applyLocalOnlySyncSettingsToAppData = <T>(
  data: T,
  localOnlySettings: LocalOnlySyncSettings,
): T => {
  return _updateSyncConfigInAppData(data, (syncConfig) => ({
    ...syncConfig,
    ...localOnlySettings,
  }));
};

export const stripLocalOnlySyncSettingsFromAppData = (data: unknown): unknown => {
  const syncSettingsStripped = _updateSyncConfigInAppData(
    data,
    _stripLocalOnlySyncSettings,
  );
  return _stripLocalOnlyAlarmStyleReminderFromAppData(syncSettingsStripped);
};
