import { ReminderLocalSettingsService } from '../../core/persistence/reminder-local-settings.service';

describe('ReminderLocalSettingsService', () => {
  const storageKey = 'sp_reminder_local_settings';

  beforeEach(() => localStorage.removeItem(storageKey));
  afterEach(() => localStorage.removeItem(storageKey));

  it('defaults alarm-style reminders to off on a device with no saved setting', () => {
    const service = new ReminderLocalSettingsService();

    expect(service.settings().useAlarmStyleReminders).toBe(false);
  });

  it('persists and restores the setting from this device local storage', () => {
    const service = new ReminderLocalSettingsService();
    service.update({ useAlarmStyleReminders: true });

    const restoredService = new ReminderLocalSettingsService();

    expect(restoredService.settings().useAlarmStyleReminders).toBe(true);
    expect(JSON.parse(localStorage.getItem(storageKey) || '{}')).toEqual({
      useAlarmStyleReminders: true,
    });
  });
});
