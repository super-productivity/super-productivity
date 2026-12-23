import { TestBed } from '@angular/core/testing';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { DueTaskBadgeLocalSettingsService } from './due-task-badge-local-settings.service';

const STORAGE_KEY = 'sp_due_task_badge_local_settings';

describe('DueTaskBadgeLocalSettingsService', () => {
  beforeEach(() => localStorage.removeItem(STORAGE_KEY));
  afterEach(() => localStorage.removeItem(STORAGE_KEY));

  const createService = (isElectron: boolean): DueTaskBadgeLocalSettingsService => {
    TestBed.configureTestingModule({
      providers: [{ provide: IS_ELECTRON_TOKEN, useValue: isElectron }],
    });
    return TestBed.inject(DueTaskBadgeLocalSettingsService);
  };

  it('migrates the legacy desktop setting only once', () => {
    const service = createService(true);
    service.migrateLegacySetting(true);
    expect(service.isEnabled()).toBeTrue();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true');

    service.migrateLegacySetting(false);
    expect(service.isEnabled()).toBeTrue();
  });

  it('keeps an existing local preference instead of the legacy value', () => {
    localStorage.setItem(STORAGE_KEY, 'false');
    const service = createService(true);
    service.migrateLegacySetting(true);
    expect(service.isEnabled()).toBeFalse();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('false');
  });

  it('keeps a local choice made before migration', () => {
    const service = createService(true);
    service.setEnabled(false);
    service.migrateLegacySetting(true);
    expect(service.isEnabled()).toBeFalse();
  });

  it('does not migrate a synced legacy setting on iOS', () => {
    const service = createService(false);
    service.migrateLegacySetting(true);
    expect(service.isEnabled()).toBeFalse();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});
