import { Injectable, signal } from '@angular/core';
import { Log } from '../log';

export type ReminderLocalConfig = Readonly<{
  useAlarmStyleReminders: boolean;
}>;

const STORAGE_KEY = 'sp_reminder_local_settings';

const DEFAULT_REMINDER_LOCAL_CONFIG: Required<ReminderLocalConfig> = {
  useAlarmStyleReminders: false,
};

@Injectable({ providedIn: 'root' })
export class ReminderLocalSettingsService {
  private _legacyMigrationAttempted = false;
  private readonly _settings = signal<Required<ReminderLocalConfig>>(
    this._loadFromStorage(),
  );
  readonly settings = this._settings.asReadonly();

  initializeFromLegacyConfig(useAlarmStyleReminders?: boolean): void {
    if (this._legacyMigrationAttempted) {
      return;
    }
    this._legacyMigrationAttempted = true;

    if (typeof localStorage !== 'undefined') {
      try {
        if (localStorage.getItem(STORAGE_KEY) !== null) {
          return;
        }
      } catch (e) {
        Log.err('Failed to check reminder local settings in localStorage', e);
        return;
      }
    }

    this.update({ useAlarmStyleReminders: useAlarmStyleReminders ?? false });
  }

  update(partial: Partial<ReminderLocalConfig>): void {
    const next: Required<ReminderLocalConfig> = { ...this._settings(), ...partial };
    this._settings.set(next);
    this._persistToStorage(next);
  }

  private _loadFromStorage(): Required<ReminderLocalConfig> {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_REMINDER_LOCAL_CONFIG };
    }
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_REMINDER_LOCAL_CONFIG };
      const parsed = JSON.parse(raw) as Partial<ReminderLocalConfig>;
      return { ...DEFAULT_REMINDER_LOCAL_CONFIG, ...parsed };
    } catch (e) {
      Log.err('Failed to read reminder local settings from localStorage', e);
      return { ...DEFAULT_REMINDER_LOCAL_CONFIG };
    }
  }

  private _persistToStorage(value: Required<ReminderLocalConfig>): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch (e) {
      Log.err('Failed to persist reminder local settings to localStorage', e);
    }
  }
}
