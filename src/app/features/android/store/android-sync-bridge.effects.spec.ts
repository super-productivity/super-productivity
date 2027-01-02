import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject } from 'rxjs';
import { distinctUntilChanged, filter, map } from 'rxjs/operators';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { CurrentProviderPrivateCfg } from '../../../op-log/core/types/sync.types';
import type { SuperSyncPrivateCfg } from '@sp/sync-providers/super-sync';
import type { DropboxPrivateCfg } from '@sp/sync-providers/dropbox';
import type { WebdavPrivateCfg } from '@sp/sync-providers/webdav';
import { ReminderConfig } from '../../config/global-config.model';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { selectAllTaskRepeatCfgs } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';
import { selectArchivedProjectIds } from '../../project/store/project.selectors';
import {
  AndroidSyncBridgeEffects,
  BackgroundSyncBridgeCommand,
  bridgeCommandEqual,
  getBackgroundReminderBridgeSettings,
  getBackgroundReminderSettings,
  getCapturePublicKeyForNative,
  getFileSyncCredentialBridgeCommand,
  getSuperSyncCredentialBridgeCommand,
  isBackgroundFileSyncProvider,
  SuperSyncCredentialBridgeCommand,
} from './android-sync-bridge.effects';

/**
 * Tests for AndroidSyncBridgeEffects credential mirroring logic.
 *
 * Since the actual effect is gated by IS_ANDROID_WEB_VIEW (false in tests),
 * we test the core logic directly: the credential set/clear decision logic
 * and the command-level dedup used by distinctUntilChanged.
 */
describe('AndroidSyncBridgeEffects - credential mirroring logic', () => {
  const superSyncCfg = (
    accessToken: string,
    baseUrl?: string,
    encryptKey?: string,
  ): CurrentProviderPrivateCfg => ({
    providerId: SyncProviderId.SuperSync,
    privateCfg: { accessToken, baseUrl, encryptKey } as SuperSyncPrivateCfg,
  });

  const dropboxCfg = (): CurrentProviderPrivateCfg => ({
    providerId: SyncProviderId.Dropbox,
    privateCfg: { accessToken: 'dropbox-token' } as DropboxPrivateCfg,
  });

  const webdavCfg = (): CurrentProviderPrivateCfg => ({
    providerId: SyncProviderId.WebDAV,
    privateCfg: {} as WebdavPrivateCfg,
  });

  // Comparator input as the effect produces it: cfg mapped to a command
  const cmd = (
    cfg: CurrentProviderPrivateCfg | null,
  ): SuperSyncCredentialBridgeCommand | null =>
    cfg ? getSuperSyncCredentialBridgeCommand(cfg) : null;

  describe('distinctUntilChanged comparator (bridgeCommandEqual)', () => {
    it('should detect provider change from null to SuperSync', () => {
      expect(bridgeCommandEqual(null, cmd(superSyncCfg('token1')))).toBe(false);
    });

    it('should detect provider change from SuperSync to Dropbox', () => {
      expect(bridgeCommandEqual(cmd(superSyncCfg('token1')), cmd(dropboxCfg()))).toBe(
        false,
      );
    });

    it('should detect access token change within SuperSync', () => {
      expect(
        bridgeCommandEqual(cmd(superSyncCfg('token1')), cmd(superSyncCfg('token2'))),
      ).toBe(false);
    });

    it('should detect baseUrl change within SuperSync', () => {
      expect(
        bridgeCommandEqual(
          cmd(superSyncCfg('token1', 'https://a.com')),
          cmd(superSyncCfg('token1', 'https://b.com')),
        ),
      ).toBe(false);
    });

    it('should treat same SuperSync credentials as equal', () => {
      expect(
        bridgeCommandEqual(
          cmd(superSyncCfg('token1', 'https://a.com')),
          cmd(superSyncCfg('token1', 'https://a.com')),
        ),
      ).toBe(true);
    });

    it('should detect encryption key change within SuperSync', () => {
      expect(
        bridgeCommandEqual(
          cmd(superSyncCfg('token1', 'https://a.com', 'old-pass')),
          cmd(superSyncCfg('token1', 'https://a.com', 'new-pass')),
        ),
      ).toBe(false);
    });

    it('should treat same encryption key as equal', () => {
      expect(
        bridgeCommandEqual(
          cmd(superSyncCfg('token1', 'https://a.com', 'pass')),
          cmd(superSyncCfg('token1', 'https://a.com', 'pass')),
        ),
      ).toBe(true);
    });

    it('should treat all non-SuperSync emissions as equal to prevent repeated clears', () => {
      expect(bridgeCommandEqual(cmd(dropboxCfg()), cmd(dropboxCfg()))).toBe(true);
      // Even across different non-SuperSync providers — same clear command
      expect(bridgeCommandEqual(cmd(dropboxCfg()), cmd(webdavCfg()))).toBe(true);
    });

    it('should distinguish the two clear reasons', () => {
      expect(bridgeCommandEqual(cmd(superSyncCfg('')), cmd(dropboxCfg()))).toBe(false);
    });

    it('should treat two nulls as equal', () => {
      expect(bridgeCommandEqual(null, null)).toBe(true);
    });
  });

  describe('credential set/clear decision', () => {
    it('should set credentials for SuperSync with valid token', () => {
      expect(
        getSuperSyncCredentialBridgeCommand(
          superSyncCfg('my-token', 'https://sync.example.com'),
        ),
      ).toEqual({
        type: 'set',
        baseUrl: 'https://sync.example.com',
        accessToken: 'my-token',
        encryptionPassword: '',
      });
    });

    it('should include the encryption password when configured', () => {
      expect(
        getSuperSyncCredentialBridgeCommand(
          superSyncCfg('my-token', 'https://sync.example.com', 'my-e2ee-pass'),
        ),
      ).toEqual({
        type: 'set',
        baseUrl: 'https://sync.example.com',
        accessToken: 'my-token',
        encryptionPassword: 'my-e2ee-pass',
      });
    });

    it('should clear when SuperSync has empty access token', () => {
      expect(getSuperSyncCredentialBridgeCommand(superSyncCfg(''))).toEqual({
        type: 'clear',
        reason: 'no-token',
      });
    });

    it('should clear when provider is Dropbox', () => {
      expect(getSuperSyncCredentialBridgeCommand(dropboxCfg())).toEqual({
        type: 'clear',
        reason: 'not-supersync',
      });
    });

    it('should clear when provider is WebDAV', () => {
      expect(getSuperSyncCredentialBridgeCommand(webdavCfg())).toEqual({
        type: 'clear',
        reason: 'not-supersync',
      });
    });

    it('should clear when privateCfg is null', () => {
      const cfg: CurrentProviderPrivateCfg = {
        providerId: SyncProviderId.SuperSync,
        privateCfg: null,
      };
      expect(getSuperSyncCredentialBridgeCommand(cfg)).toEqual({
        type: 'clear',
        reason: 'not-supersync',
      });
    });
  });

  describe('file sync command (WebDAV/Nextcloud)', () => {
    const readRequest = {
      url: 'https://dav.example.com/sp/sync-data.json',
      authorization: 'Basic abc',
    };

    it('only treats WebDAV and Nextcloud as background-readable file providers', () => {
      expect(isBackgroundFileSyncProvider(SyncProviderId.WebDAV)).toBe(true);
      expect(isBackgroundFileSyncProvider(SyncProviderId.Nextcloud)).toBe(true);
      expect(isBackgroundFileSyncProvider(SyncProviderId.Dropbox)).toBe(false);
      expect(isBackgroundFileSyncProvider(SyncProviderId.OneDrive)).toBe(false);
      expect(isBackgroundFileSyncProvider(SyncProviderId.LocalFile)).toBe(false);
      expect(isBackgroundFileSyncProvider(SyncProviderId.SuperSync)).toBe(false);
    });

    it('carries the read request and the encryption password', () => {
      expect(
        getFileSyncCredentialBridgeCommand(
          { encryptKey: 'pw', isEncryptionEnabled: true },
          readRequest,
        ),
      ).toEqual({
        type: 'set-file',
        fileUrl: readRequest.url,
        authorization: readRequest.authorization,
        isEncryptionExpected: true,
        encryptionPassword: 'pw',
      });
    });

    it('expects encryption from the key alone on configs without the flag', () => {
      expect(
        getFileSyncCredentialBridgeCommand({ encryptKey: 'pw' }, readRequest)
          .isEncryptionExpected,
      ).toBe(true);
      expect(
        getFileSyncCredentialBridgeCommand({}, readRequest).isEncryptionExpected,
      ).toBe(false);
    });

    it('keeps expecting encryption when the flag is set but the key was dropped', () => {
      const command = getFileSyncCredentialBridgeCommand(
        { isEncryptionEnabled: true },
        readRequest,
      );
      expect(command.isEncryptionExpected).toBe(true);
      expect(command.encryptionPassword).toBe('');
    });

    it('re-emits only when the file target or credentials change', () => {
      const a = getFileSyncCredentialBridgeCommand({}, readRequest);
      expect(
        bridgeCommandEqual(a, getFileSyncCredentialBridgeCommand({}, readRequest)),
      ).toBe(true);
      expect(
        bridgeCommandEqual(
          a,
          getFileSyncCredentialBridgeCommand({}, { ...readRequest, authorization: 'x' }),
        ),
      ).toBe(false);
      expect(bridgeCommandEqual(a, cmd(webdavCfg()))).toBe(false);
    });
  });

  describe('command from the active provider (_toBridgeCommand)', () => {
    const readRequest = {
      url: 'https://dav.example.com/sp/sync-data.json',
      authorization: 'Basic abc',
    };

    const toCommand = (
      provider: unknown,
      cfg: CurrentProviderPrivateCfg | null,
    ): ReturnType<AndroidSyncBridgeEffects['_toBridgeCommand']> => {
      TestBed.configureTestingModule({
        providers: [
          AndroidSyncBridgeEffects,
          provideMockStore(),
          {
            provide: SyncProviderManager,
            useValue: { getProviderById: () => Promise.resolve(provider) },
          },
          { provide: GlobalConfigService, useValue: {} },
        ],
      });
      return TestBed.inject(AndroidSyncBridgeEffects)['_toBridgeCommand'](cfg);
    };

    it('asks the WebDAV provider for the sync-data.json read request', async () => {
      const getFileReadRequest = jasmine
        .createSpy('getFileReadRequest')
        .and.resolveTo(readRequest);
      const command = await toCommand({ getFileReadRequest }, webdavCfg());
      expect(getFileReadRequest).toHaveBeenCalledWith('sync-data.json');
      expect(command).toEqual(getFileSyncCredentialBridgeCommand({}, readRequest));
    });

    it('clears when the provider cannot build a read request yet', async () => {
      const getFileReadRequest = (): Promise<never> =>
        Promise.reject(new Error('WebDAV base URL is not configured'));
      expect(await toCommand({ getFileReadRequest }, webdavCfg())).toEqual(
        cmd(webdavCfg()),
      );
    });

    it('clears for a provider without a read request', async () => {
      expect(await toCommand(undefined, webdavCfg())).toEqual(cmd(webdavCfg()));
    });

    it('keeps the SuperSync path for SuperSync', async () => {
      expect(await toCommand(undefined, superSyncCfg('tok', 'https://s'))).toEqual(
        cmd(superSyncCfg('tok', 'https://s')),
      );
    });
  });

  describe('command stream (sync on/off)', () => {
    const setup = (): {
      cfg$: BehaviorSubject<CurrentProviderPrivateCfg | null>;
      sync$: BehaviorSubject<{ isEnabled: boolean }>;
      emissions: (BackgroundSyncBridgeCommand | null)[];
      markDataLoaded: () => void;
    } => {
      const cfg$ = new BehaviorSubject<CurrentProviderPrivateCfg | null>(null);
      const sync$ = new BehaviorSubject({ isEnabled: false });
      TestBed.configureTestingModule({
        providers: [
          AndroidSyncBridgeEffects,
          provideMockStore(),
          {
            provide: SyncProviderManager,
            useValue: {
              currentProviderPrivateCfg$: cfg$,
              getProviderById: () => Promise.resolve(undefined),
            },
          },
          { provide: GlobalConfigService, useValue: { sync$ } },
        ],
      });
      const effects = TestBed.inject(AndroidSyncBridgeEffects);
      const emissions: (BackgroundSyncBridgeCommand | null)[] = [];
      effects['_bridgeCommand$'].subscribe((c) => emissions.push(c));
      const dataInit = TestBed.inject(DataInitStateService);
      return {
        cfg$,
        sync$,
        emissions,
        markDataLoaded: () => dataInit._neverUpdateOutsideDataInitService$.next(true),
      };
    };
    const flush = (): Promise<void> => new Promise((r) => setTimeout(r));

    it('clears the stored credentials when sync is turned off', async () => {
      const { cfg$, sync$, emissions, markDataLoaded } = setup();
      sync$.next({ isEnabled: true });
      markDataLoaded();
      cfg$.next(superSyncCfg('tok'));
      await flush();
      expect(emissions.at(-1)?.type).toBe('set');

      // disabling sync: the provider manager only emits a null cfg
      sync$.next({ isEnabled: false });
      cfg$.next(null);
      await flush();
      expect(emissions.at(-1)).toEqual({ type: 'clear', reason: 'sync-disabled' });
    });

    it('clears leftover credentials on startup with sync off', async () => {
      const { emissions, markDataLoaded } = setup();
      markDataLoaded();
      await flush();
      expect(emissions).toEqual([{ type: 'clear', reason: 'sync-disabled' }]);
    });

    it('does not clear from the pre-hydration default config', async () => {
      const { emissions } = setup();
      await flush();
      expect(emissions).toEqual([]);
    });

    it('does not clear for the transient null while switching providers', async () => {
      const { cfg$, sync$, emissions, markDataLoaded } = setup();
      sync$.next({ isEnabled: true });
      markDataLoaded();
      cfg$.next(superSyncCfg('tok'));
      await flush();
      cfg$.next(null);
      await flush();
      expect(emissions.filter((c) => c?.type === 'clear')).toEqual([]);
    });
  });

  describe('repeat config snapshot', () => {
    const DEBOUNCE_MS = 2000;
    const setup = (
      isSyncEnabled: boolean,
      providerCfg = superSyncCfg('tok'),
    ): {
      sync$: BehaviorSubject<{ isEnabled: boolean }>;
      syncStatus$: BehaviorSubject<string>;
      isSyncOffSent: boolean[];
    } => {
      const sync$ = new BehaviorSubject({ isEnabled: isSyncEnabled });
      const syncStatus$ = new BehaviorSubject('UNKNOWN_OR_CHANGED');
      TestBed.configureTestingModule({
        providers: [
          AndroidSyncBridgeEffects,
          provideMockStore({
            selectors: [
              { selector: selectAllTaskRepeatCfgs, value: [] },
              { selector: selectArchivedProjectIds, value: new Set<string>() },
            ],
          }),
          {
            provide: SyncProviderManager,
            useValue: {
              currentProviderPrivateCfg$: new BehaviorSubject(providerCfg),
              syncStatus$,
              getProviderById: () => Promise.resolve(undefined),
            },
          },
          { provide: GlobalConfigService, useValue: { sync$ } },
          {
            provide: GlobalTrackingIntervalService,
            useValue: { todayDateStr$: new BehaviorSubject('2026-12-23') },
          },
        ],
      });
      const effects = TestBed.inject(AndroidSyncBridgeEffects);
      const isSyncOffSent: boolean[] = [];
      effects['_getRepeatCfgSnapshot$']().subscribe((json) =>
        isSyncOffSent.push(JSON.parse(json).isSyncOff),
      );
      TestBed.inject(DataInitStateService)._neverUpdateOutsideDataInitService$.next(true);
      return { sync$, syncStatus$, isSyncOffSent };
    };

    it('is sent without any sync when sync is off', fakeAsync(() => {
      const { isSyncOffSent } = setup(false);
      tick(DEBOUNCE_MS);
      expect(isSyncOffSent).toEqual([true]);
    }));

    it('waits for the first successful sync when sync is on', fakeAsync(() => {
      const { syncStatus$, isSyncOffSent } = setup(true);
      tick(DEBOUNCE_MS);
      expect(isSyncOffSent).toEqual([]);

      syncStatus$.next('IN_SYNC');
      tick(DEBOUNCE_MS);
      expect(isSyncOffSent).toEqual([false]);
    }));

    it('reports a provider native cannot read without waiting for a sync', fakeAsync(() => {
      const { sync$, isSyncOffSent } = setup(false, dropboxCfg());
      tick(DEBOUNCE_MS);
      sync$.next({ isEnabled: true });
      tick(DEBOUNCE_MS);
      expect(isSyncOffSent).toEqual([true, false]);
    }));

    it('drops a pending local snapshot when sync is turned on', fakeAsync(() => {
      const { sync$, isSyncOffSent } = setup(false);
      tick(DEBOUNCE_MS / 2);
      sync$.next({ isEnabled: true });
      tick(DEBOUNCE_MS * 2);
      expect(isSyncOffSent).toEqual([]);
    }));
  });

  describe('integration: observable filtering', () => {
    it('should only emit on meaningful changes through map + distinctUntilChanged + filter', () => {
      const source$ = new BehaviorSubject<CurrentProviderPrivateCfg | null>(null);
      const emissions: SuperSyncCredentialBridgeCommand[] = [];

      const sub = source$
        .pipe(
          map(cmd),
          distinctUntilChanged(bridgeCommandEqual),
          filter((val): val is SuperSyncCredentialBridgeCommand => val !== null),
        )
        .subscribe((val) => {
          emissions.push(val);
        });

      // Initial null — filtered out
      expect(emissions.length).toBe(0);

      // Set SuperSync
      source$.next(superSyncCfg('token1'));
      expect(emissions.length).toBe(1);
      expect(emissions[0].type).toBe('set');

      // Same SuperSync credentials — deduplicated
      source$.next(superSyncCfg('token1'));
      expect(emissions.length).toBe(1);

      // Token refresh — emits
      source$.next(superSyncCfg('token2'));
      expect(emissions.length).toBe(2);

      // Switch to Dropbox — emits one clear
      source$.next(dropboxCfg());
      expect(emissions.length).toBe(3);
      expect(emissions[2]).toEqual({ type: 'clear', reason: 'not-supersync' });

      // Switching among non-SuperSync providers — deduplicated (same clear command)
      source$.next(dropboxCfg());
      source$.next(webdavCfg());
      expect(emissions.length).toBe(3);

      // Switch back to SuperSync — emits
      source$.next(superSyncCfg('token3'));
      expect(emissions.length).toBe(4);

      // Clear to null — filtered out
      source$.next(null);
      expect(emissions.length).toBe(4);

      sub.unsubscribe();
    });
  });
});

describe('AndroidSyncBridgeEffects - reminder settings mirroring logic', () => {
  const reminderCfg = (overrides: Partial<ReminderConfig>): ReminderConfig => ({
    isCountdownBannerEnabled: true,
    countdownDuration: 60000,
    ...overrides,
  });

  it('defaults to enabled, non-alarm-style when the config is missing', () => {
    expect(getBackgroundReminderSettings(undefined)).toEqual({
      isDisabled: false,
      useAlarmStyle: false,
    });
  });

  it('mirrors disabled reminders', () => {
    expect(
      getBackgroundReminderSettings(reminderCfg({ disableReminders: true })).isDisabled,
    ).toBe(true);
  });

  it('mirrors alarm-style reminders', () => {
    expect(getBackgroundReminderSettings(reminderCfg({}), true).useAlarmStyle).toBe(true);
  });

  it('includes a zero start-of-next-day offset when misc is missing', () => {
    expect(getBackgroundReminderBridgeSettings(undefined)).toEqual({
      isDisabled: false,
      useAlarmStyle: false,
      startOfNextDayDiffMs: 0,
    });
  });

  it('mirrors a start-of-next-day time as milliseconds', () => {
    expect(
      getBackgroundReminderBridgeSettings({
        reminder: reminderCfg({}),
        misc: { startOfNextDayTime: '04:00' } as never,
      }).startOfNextDayDiffMs,
    ).toBe(4 * 60 * 60 * 1000);
  });

  it('uses the device-local alarm style setting alongside synced reminder config', () => {
    expect(
      getBackgroundReminderBridgeSettings(
        { reminder: reminderCfg({ disableReminders: true }) } as never,
        true,
      ),
    ).toEqual({
      isDisabled: true,
      useAlarmStyle: true,
      startOfNextDayDiffMs: 0,
    });
  });
});

describe('getCapturePublicKeyForNative', () => {
  const key = { v: 1, privateKeyPkcs8: 'priv', publicKeySpki: 'pub' };

  it('mirrors the public key while capture is on and SuperSync is logged in', () => {
    expect(getCapturePublicKeyForNative(key, true)).toBe('pub');
  });

  it('clears it when capture is off', () => {
    expect(getCapturePublicKeyForNative(null, true)).toBe('');
    expect(getCapturePublicKeyForNative(undefined, true)).toBe('');
  });

  it('clears it without SuperSync credentials, so shares stay local', () => {
    expect(getCapturePublicKeyForNative(key, false)).toBe('');
  });

  it('never mirrors a key from a newer client: its format may differ', () => {
    expect(getCapturePublicKeyForNative({ ...key, v: 2 }, true)).toBe('');
  });
});
