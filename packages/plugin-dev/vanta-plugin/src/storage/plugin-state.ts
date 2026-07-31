import type { VantaSeverity } from '../domain/vanta-item';
import { DEFAULT_VANTA_TOKEN_SCOPE, DEFAULT_VANTA_TOKEN_URL } from '../api/vanta-client';

export interface VantaPluginPreferences {
  includeSeverities: VantaSeverity[];
  onlyApproachingSla: boolean;
  slaWindowDays: number;
  autoRefreshMinutes: number | null;
  tokenScope: string;
  tokenUrl: string;
}

export const DEFAULT_PREFERENCES: VantaPluginPreferences = {
  includeSeverities: ['critical', 'high', 'medium'],
  onlyApproachingSla: false,
  slaWindowDays: 30,
  autoRefreshMinutes: null,
  tokenScope: DEFAULT_VANTA_TOKEN_SCOPE,
  tokenUrl: DEFAULT_VANTA_TOKEN_URL,
};

const PREFERENCES_KEY = 'preferences';
const VALID_SEVERITIES: VantaSeverity[] = ['critical', 'high', 'medium', 'low', 'info', 'unknown'];

export const savePreferences = async (preferences: VantaPluginPreferences): Promise<void> => {
  await window.PluginAPI.persistDataSynced(
    JSON.stringify({ preferences: normalizePreferences(preferences) }),
    PREFERENCES_KEY,
  );
};

export const loadPreferences = async (): Promise<VantaPluginPreferences> => {
  const raw = await window.PluginAPI.loadSyncedData(PREFERENCES_KEY);

  if (!raw) {
    return DEFAULT_PREFERENCES;
  }

  try {
    const parsed = JSON.parse(raw) as { preferences?: Partial<VantaPluginPreferences> };
    return normalizePreferences({
      ...DEFAULT_PREFERENCES,
      ...parsed.preferences,
    });
  } catch {
    return DEFAULT_PREFERENCES;
  }
};

const normalizePreferences = (preferences: VantaPluginPreferences): VantaPluginPreferences => ({
  includeSeverities: preferences.includeSeverities.filter((severity) =>
    VALID_SEVERITIES.includes(severity),
  ),
  onlyApproachingSla: Boolean(preferences.onlyApproachingSla),
  slaWindowDays:
    Number.isFinite(preferences.slaWindowDays) && preferences.slaWindowDays > 0
      ? Math.round(preferences.slaWindowDays)
      : DEFAULT_PREFERENCES.slaWindowDays,
  autoRefreshMinutes:
    preferences.autoRefreshMinutes !== null &&
    Number.isFinite(preferences.autoRefreshMinutes) &&
    preferences.autoRefreshMinutes > 0
      ? Math.round(preferences.autoRefreshMinutes)
      : null,
  tokenScope: preferences.tokenScope.trim() || DEFAULT_PREFERENCES.tokenScope,
  tokenUrl: preferences.tokenUrl.trim() || DEFAULT_PREFERENCES.tokenUrl,
});
