import { TestBed } from '@angular/core/testing';
import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { BehaviorSubject } from 'rxjs';
import { UpdateCheckService } from './update-check.service';
import { DesktopUpdateShutdownService } from './desktop-update-shutdown.service';
import { createOneShotApiConsumer } from '../../../../electron/shared-with-frontend/one-shot-api-consumer';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { BannerService } from '../banner/banner.service';
import { BannerId } from '../banner/banner.model';
import { SnackService } from '../snack/snack.service';
import { LS } from '../persistence/storage-keys.const';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { T } from '../../t.const';
import { DesktopUpdateCoordinator } from '../../../../electron/desktop-update-coordinator';
import {
  DesktopUpdateCapability,
  DesktopUpdateState,
} from '../../../../electron/shared-with-frontend/desktop-update.model';

/** Real renderer facade + real main coordinator; only IPC/HTTP/time are substituted. */
describe('desktop update ownership and legacy-checker coexistence', () => {
  let service: UpdateCheckService;
  let coordinator: DesktopUpdateCoordinator;
  let http: HttpTestingController;
  let banner: jasmine.SpyObj<BannerService>;
  let snack: jasmine.SpyObj<SnackService>;
  let fetchLatest: jasmine.Spy;
  let download: jasmine.Spy;
  let listener: ((state: DesktopUpdateState) => void) | undefined;
  let originalEa: unknown;
  let legacy: BehaviorSubject<{ isCheckForUpdates?: boolean } | undefined>;
  let preferences: unknown;
  let capability: DesktopUpdateCapability;
  let now: number;
  let timers: Set<{ callback: () => void; at: number }>;

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const advance = async (ms: number): Promise<void> => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at <= now) {
        timers.delete(timer);
        timer.callback();
      }
    }
    await settle();
  };
  const start = async (): Promise<void> => {
    coordinator = new DesktopUpdateCoordinator({
      capability,
      currentVersion: '20.2.0',
      loadPreferences: async () => preferences,
      savePreferences: async (value) => {
        preferences = value;
      },
      fetchLatest: (signal) => fetchLatest(signal),
      download: (signal) => download(signal),
      onState: (state) => listener?.(state),
      now: () => now,
      random: () => 0,
      schedule: (callback, delay) => {
        const timer = { callback, at: now + delay };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    });
    (window as unknown as { ea: unknown }).ea = {
      getDesktopUpdateState: async () => {
        await coordinator.init();
        return coordinator.getState();
      },
      onDesktopUpdateState: (fn: (state: DesktopUpdateState) => void) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
      consumeDesktopUpdateApi: createOneShotApiConsumer(() => ({
        checkDesktopUpdates: () => coordinator.check(true),
        setDesktopAutomaticUpdates: (
          isEnabled: boolean,
          scope?: 'checks-and-downloads',
        ) => coordinator.setAutomaticChecks(isEnabled, scope === 'checks-and-downloads'),
        downloadDesktopUpdate: () => coordinator.download(),
        cancelDesktopUpdate: async () => {
          coordinator.setInstallStatus('ready');
          return coordinator.cancelDownload();
        },
        installDesktopUpdate: async () => {
          coordinator.beginInstall();
          return coordinator.getState();
        },
      })),
      openExternalUrl: jasmine.createSpy('openExternalUrl'),
    };
    service.init();
    await settle();
  };

  beforeEach(() => {
    originalEa = (window as unknown as { ea?: unknown }).ea;
    now = Date.UTC(2026, 10, 30);
    timers = new Set();
    capability = 'manual-download';
    preferences = undefined;
    listener = undefined;
    legacy = new BehaviorSubject<{ isCheckForUpdates?: boolean } | undefined>(undefined);
    fetchLatest = jasmine
      .createSpy('mainFetchLatest')
      .and.resolveTo({ tag_name: 'v20.3.0' });
    download = jasmine.createSpy('mainDownload').and.resolveTo();
    banner = jasmine.createSpyObj('BannerService', ['open', 'dismiss']);
    snack = jasmine.createSpyObj('SnackService', ['open']);
    TestBed.configureTestingModule({
      providers: [
        UpdateCheckService,
        {
          provide: DesktopUpdateShutdownService,
          useValue: { init: () => {}, cancelPreparation: () => {} },
        },
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: BannerService, useValue: banner },
        { provide: SnackService, useValue: snack },
        // Deliberately present: old default-on, hydration and remote changes
        // must never start the legacy timer alongside the main coordinator.
        { provide: GlobalConfigService, useValue: { misc$: legacy } },
      ],
    });
    service = TestBed.inject(UpdateCheckService);
    http = TestBed.inject(HttpTestingController);
    localStorage.removeItem(LS.UPDATE_CHECK_DISMISSED_VERSION);
  });

  afterEach(() => {
    coordinator?.dispose();
    http.expectNone(() => true, 'renderer must never contact a release endpoint');
    http.verify();
    localStorage.removeItem(LS.UPDATE_CHECK_DISMISSED_VERSION);
    (window as unknown as { ea?: unknown }).ea = originalEa;
  });

  it('does not broaden checks-only consent when a build gains self-install capability', async () => {
    capability = 'self-install';
    preferences = { isAutomaticCheckEnabled: true };
    await start();
    expect(service.state().isAutomaticCheckEnabled).toBeFalse();
    expect(download).not.toHaveBeenCalled();
    await service.setAutomaticChecks(true);
    expect(preferences).toEqual(
      jasmine.objectContaining({ isAutomaticDownloadEnabled: true }),
    );
  });

  it('offers download and explicit restart using the existing banner, with no renderer HTTP', async () => {
    capability = 'self-install';
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    banner.open.calls.mostRecent().args[0].action!.fn();
    await settle();
    expect(download).toHaveBeenCalledTimes(1);
    expect(service.state().status).toBe('ready');
    const ready = banner.open.calls.mostRecent().args[0];
    expect(ready.action!.label).toBe(T.APP.UPDATE_CHECK.RESTART);
    expect(service.state().isAutomaticCheckEnabled).toBeFalse();
    ready.action!.fn();
    await settle();
    expect(service.state().status).toBe('preparingInstall');
    expect(banner.open.calls.mostRecent().args[0].action!.label).toBe(T.G.CANCEL);
    await service.cancel();
    expect(service.state().status).toBe('ready');
  });

  it('offers the manual download page when verification fails instead of installing', async () => {
    capability = 'self-install';
    download.and.rejectWith(new Error('synthetic signature failure'));
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    await service.download();
    expect(service.state().status).toBe('error');
    banner.open.calls.mostRecent().args[0].action!.fn();
    expect(window.ea.openExternalUrl).toHaveBeenCalledWith(
      'https://super-productivity.com/download/',
    );
    expect(coordinator.beginInstall()).toBeFalse();
  });

  for (const initial of [
    undefined,
    {},
    { isCheckForUpdates: true },
    { isCheckForUpdates: false },
  ]) {
    it(`makes zero background requests with legacy value ${JSON.stringify(initial)} and both services present`, async () => {
      legacy.next(initial);
      await start();
      service.init();
      service.init();
      for (const value of [true, false, true]) {
        legacy.next({ isCheckForUpdates: value });
        await advance(86400000);
      }
      await service.checkForUpdate(); // Old automatic entry point cannot do HTTP.
      expect(legacy.observed).toBeFalse();
      expect(service.state().isAutomaticCheckEnabled).toBeFalse();
      expect(fetchLatest).not.toHaveBeenCalled();
      expect(banner.open).not.toHaveBeenCalled();
      expect(timers.size).toBe(0);
    });
  }

  for (const stored of [null, {}, { isAutomaticCheckEnabled: 'true' }]) {
    it(`does not infer consent from malformed local state ${JSON.stringify(stored)}`, async () => {
      preferences = stored;
      await start();
      await advance(3 * 86400000);
      expect(fetchLatest).not.toHaveBeenCalled();
      expect(banner.open).not.toHaveBeenCalled();
    });
  }

  it('opt-in owns exactly one schedule and banner; opt-out and remote settings cannot restart it', async () => {
    await start();
    await service.setAutomaticChecks(true);
    service.init();
    expect(timers.size).toBe(1);
    await advance(60000);
    expect(fetchLatest).toHaveBeenCalledTimes(1);
    expect(banner.open).toHaveBeenCalledTimes(1);
    expect(banner.open.calls.mostRecent().args[0].id).toBe(BannerId.UpdateAvailable);
    await service.setAutomaticChecks(false);
    legacy.next({ isCheckForUpdates: true });
    await advance(3 * 86400000);
    expect(fetchLatest).toHaveBeenCalledTimes(1);
    expect(banner.open).toHaveBeenCalledTimes(1);
  });

  it('routes a manual check once without opting in or duplicating its event/response banner', async () => {
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    expect(fetchLatest).toHaveBeenCalledTimes(1);
    expect(banner.open).toHaveBeenCalledTimes(1);
    expect(service.state().isAutomaticCheckEnabled).toBeFalse();
    banner.open.calls.mostRecent().args[0].action?.fn();
    expect(window.ea.openExternalUrl).toHaveBeenCalledWith(
      'https://super-productivity.com/download/',
    );
    expect(localStorage.getItem(LS.UPDATE_CHECK_DISMISSED_VERSION)).toBe('v20.3.0');
  });

  it('honors background dismissal but lets a manual check return the same version', async () => {
    preferences = { isAutomaticCheckEnabled: true };
    localStorage.setItem(LS.UPDATE_CHECK_DISMISSED_VERSION, 'v20.3.0');
    await start();
    await advance(60000);
    expect(banner.open).not.toHaveBeenCalled();
    await service.checkForUpdate({ isUserTriggered: true });
    expect(banner.open).toHaveBeenCalledTimes(1);
  });

  it('uses package-manager instructions instead of an off-channel installer link', async () => {
    capability = 'package-manager';
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    banner.open.calls.mostRecent().args[0].action?.fn();
    expect(window.ea.openExternalUrl).not.toHaveBeenCalled();
    expect(snack.open).toHaveBeenCalledWith(jasmine.objectContaining({ type: 'CUSTOM' }));
  });

  for (const excluded of ['externally-managed', 'disabled', 'unavailable'] as const) {
    it(`${excluded} ignores old and local consent and never requests metadata`, async () => {
      capability = excluded;
      preferences = { isAutomaticCheckEnabled: true };
      legacy.next({ isCheckForUpdates: true });
      await start();
      await advance(3 * 86400000);
      await service.checkForUpdate({ isUserTriggered: true });
      expect(service.canCheck()).toBeFalse();
      expect(fetchLatest).not.toHaveBeenCalled();
      expect(banner.open).not.toHaveBeenCalled();
    });
  }

  it('removes a previous candidate banner when the engine no longer admits an update', async () => {
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    expect(banner.open).toHaveBeenCalled();
    banner.dismiss.calls.reset();
    fetchLatest.and.resolveTo({ tag_name: '20.2.0' });
    await service.checkForUpdate({ isUserTriggered: true });
    expect(service.state().status).toBe('upToDate');
    expect(banner.dismiss).toHaveBeenCalledWith(BannerId.UpdateAvailable);
  });

  it('shows foreground up-to-date and error results once', async () => {
    fetchLatest.and.resolveTo({ tag_name: 'v20.2.0' });
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    expect(snack.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ type: 'SUCCESS' }),
    );
    snack.open.calls.reset();
    fetchLatest.and.rejectWith(new Error('offline'));
    await service.checkForUpdate({ isUserTriggered: true });
    expect(snack.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ type: 'ERROR' }),
    );
  });

  it('keeps scheduled download failures quiet and removes the progress banner', async () => {
    capability = 'self-install';
    preferences = { isAutomaticCheckEnabled: true, isAutomaticDownloadEnabled: true };
    download.and.rejectWith(new Error('offline'));
    await start();
    await advance(60000);
    await settle();
    expect(download).toHaveBeenCalledTimes(1);
    expect(service.state().status).toBe('error');
    expect(service.state().isUserTriggered).toBeFalse();
    expect(snack.open).not.toHaveBeenCalled();
    expect(banner.dismiss).toHaveBeenCalledWith(BannerId.UpdateAvailable);
  });

  it('still reports a foreground check followed by automatic download failure', async () => {
    capability = 'self-install';
    preferences = { isAutomaticCheckEnabled: true, isAutomaticDownloadEnabled: true };
    download.and.rejectWith(new Error('offline'));
    await start();
    await service.checkForUpdate({ isUserTriggered: true });
    await settle();
    expect(service.state().status).toBe('error');
    expect(service.state().isUserTriggered).toBeTrue();
    expect(snack.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.APP.UPDATE_CHECK.DOWNLOAD_ERROR }),
    );
  });

  it('reports failure when a foreground request joins an automatic download', async () => {
    capability = 'self-install';
    preferences = { isAutomaticCheckEnabled: true, isAutomaticDownloadEnabled: true };
    let rejectDownload!: (error: Error) => void;
    download.and.returnValue(
      new Promise<void>((_resolve, reject) => {
        rejectDownload = reject;
      }),
    );
    await start();
    await advance(60000);
    expect(service.state().status).toBe('downloading');
    await service.checkForUpdate({ isUserTriggered: true });
    rejectDownload(new Error('offline'));
    await settle();
    expect(service.state().isUserTriggered).toBeTrue();
    expect(snack.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ msg: T.APP.UPDATE_CHECK.DOWNLOAD_ERROR }),
    );
  });

  it('keeps background failures quiet', async () => {
    preferences = { isAutomaticCheckEnabled: true };
    fetchLatest.and.rejectWith(new Error('offline'));
    await start();
    await advance(60000);
    expect(snack.open).not.toHaveBeenCalled();
    expect(banner.open).not.toHaveBeenCalled();
  });

  it('a missing bridge never falls back to legacy HTTP', async () => {
    (window as unknown as { ea?: unknown }).ea = undefined;
    service.init();
    legacy.next({ isCheckForUpdates: true });
    await advance(3 * 86400000);
    await service.checkForUpdate({ isUserTriggered: true });
    expect(fetchLatest).not.toHaveBeenCalled();
    expect(service.canCheck()).toBeFalse();
  });

  it('ignores stale snapshots and releases its IPC listener on destruction', async () => {
    let resolveSnapshot!: (state: DesktopUpdateState) => void;
    (window as unknown as { ea: unknown }).ea = {
      consumeDesktopUpdateApi: () => ({}),
      getDesktopUpdateState: () =>
        new Promise<DesktopUpdateState>((resolve) => {
          resolveSnapshot = resolve;
        }),
      onDesktopUpdateState: (fn: (state: DesktopUpdateState) => void) => {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
    };
    const injector = createEnvironmentInjector(
      [UpdateCheckService],
      TestBed.inject(EnvironmentInjector),
    );
    const scopedService = injector.get(UpdateCheckService);
    scopedService.init();
    const newer: DesktopUpdateState = {
      revision: 3,
      resultId: 0,
      capability: 'manual-download',
      isAutomaticCheckEnabled: false,
      isAutomaticDownloadEnabled: false,
      status: 'idle',
    };
    listener?.(newer);
    resolveSnapshot({ ...newer, revision: 1, isAutomaticCheckEnabled: true });
    await settle();
    expect(scopedService.state()).toEqual(newer);
    injector.destroy();
    expect(listener).toBeUndefined();
  });
});
