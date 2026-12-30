import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { of, ReplaySubject } from 'rxjs';
import { SUPER_SYNC_DEFAULT_BASE_URL } from '@sp/sync-providers/super-sync';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { SyncLog } from '../../core/log';
import { LS } from '../../core/persistence/storage-keys.const';
import { SyncProviderId } from '../../op-log/sync-exports';
import { SuperSyncConnectService } from '../../imex/sync/super-sync-connect/super-sync-connect.service';
import {
  PlainspaceDefaultHostService,
  refreshPlainspaceHostOnceDataLoaded,
} from './plainspace-default-host.service';

const OWN_SYNC = 'https://sync.example.com';
const TEAM = 'https://team.example.com';
const answer = (plainspaceUrl: string | null): Response =>
  new Response(JSON.stringify({ plainspaceUrl }));

describe('PlainspaceDefaultHostService', () => {
  let service: PlainspaceDefaultHostService;
  let store: jasmine.SpyObj<Store>;
  let connect: jasmine.SpyObj<SuperSyncConnectService>;
  let fetchSpy: jasmine.Spy;
  let dataLoaded: ReplaySubject<boolean>;

  // The SuperSync address is saved with the provider's private config, not in
  // the global config the store holds (that keeps only the default).
  const setSync = (sync: { isEnabled: boolean; syncProvider: SyncProviderId }): void => {
    store.select.and.returnValue(
      of({ ...sync, superSync: { baseUrl: 'https://sync.super-productivity.com' } }),
    );
  };

  const syncWithSuperSync = (): void =>
    setSync({ isEnabled: true, syncProvider: SyncProviderId.SuperSync });

  beforeEach(() => {
    dataLoaded = new ReplaySubject<boolean>(1);
    localStorage.removeItem(LS.PLAINSPACE_ADVERTISED_HOST);
    store = jasmine.createSpyObj('Store', ['select']);
    connect = jasmine.createSpyObj('SuperSyncConnectService', ['savedBaseUrl']);
    connect.savedBaseUrl.and.resolveTo(OWN_SYNC);
    fetchSpy = spyOn(window, 'fetch');
    spyOn(SyncLog, 'warn');
    TestBed.configureTestingModule({
      providers: [
        PlainspaceDefaultHostService,
        { provide: Store, useValue: store },
        { provide: SuperSyncConnectService, useValue: connect },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: dataLoaded },
        },
      ],
    });
    service = TestBed.inject(PlainspaceDefaultHostService);
  });

  afterEach(() => localStorage.removeItem(LS.PLAINSPACE_ADVERTISED_HOST));

  it('uses the Plainspace server that the own SuperSync server advertises', async () => {
    setSync({
      isEnabled: true,
      syncProvider: SyncProviderId.SuperSync,
    });
    connect.savedBaseUrl.and.resolveTo(`${OWN_SYNC}/`);
    fetchSpy.and.resolveTo(
      new Response(JSON.stringify({ plainspaceUrl: 'https://team.example.com' })),
    );

    expect(await service.getDefaultHost()).toBe('https://team.example.com');
    expect(fetchSpy.calls.mostRecent().args[0]).toBe(`${OWN_SYNC}/api/server-info`);
  });

  it('falls back to plainspace.org when the server advertises none', async () => {
    setSync({
      isEnabled: true,
      syncProvider: SyncProviderId.SuperSync,
    });
    fetchSpy.and.resolveTo(new Response(JSON.stringify({ plainspaceUrl: null })));

    expect(await service.getDefaultHost()).toBe('https://plainspace.org');
  });

  it('asks no server when sync is off', async () => {
    setSync({
      isEnabled: false,
      syncProvider: SyncProviderId.SuperSync,
    });

    expect(await service.getDefaultHost()).toBe('https://plainspace.org');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('asks no server when syncing with another provider', async () => {
    setSync({
      isEnabled: true,
      syncProvider: SyncProviderId.WebDAV,
    });

    expect(await service.getDefaultHost()).toBe('https://plainspace.org');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to plainspace.org when the server does not answer in time', fakeAsync(() => {
    setSync({
      isEnabled: true,
      syncProvider: SyncProviderId.SuperSync,
    });
    fetchSpy.and.returnValue(new Promise<Response>(() => undefined));

    let host: string | undefined;
    service.getDefaultHost().then((h) => (host = h));
    tick(4999);
    expect(host).toBeUndefined();
    tick(1);
    expect(host).toBe('https://plainspace.org');
  }));

  // The hosted server runs no Plainspace; asking it on every start is waste.
  it('does not ask the hosted SuperSync server', async () => {
    syncWithSuperSync();
    connect.savedBaseUrl.and.resolveTo(SUPER_SYNC_DEFAULT_BASE_URL);
    expect(await service.getDefaultHost()).toBe('https://plainspace.org');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  describe('when the own server cannot be reached', () => {
    // Sending the user's email to plainspace.org instead of their own
    // Plainspace, only because their server was briefly down, is the failure
    // these guard against.
    it('uses the Plainspace address the server advertised before', async () => {
      syncWithSuperSync();
      fetchSpy.and.resolveTo(answer(TEAM));
      await service.getDefaultHost();

      fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
      expect(await service.getDefaultHost()).toBe(TEAM);
    });

    it('uses it on a proxy error too', async () => {
      syncWithSuperSync();
      fetchSpy.and.resolveTo(answer(TEAM));
      await service.getDefaultHost();

      fetchSpy.and.resolveTo(new Response('', { status: 502 }));
      expect(await service.getDefaultHost()).toBe(TEAM);
    });

    it('uses it when the server does not answer in time', fakeAsync(() => {
      syncWithSuperSync();
      // A real Response reads its body outside fakeAsync's queue, so tick()
      // could not finish this first lookup.
      fetchSpy.and.resolveTo({
        status: 200,
        headers: new Headers(),
        text: () => Promise.resolve(JSON.stringify({ plainspaceUrl: TEAM })),
      } as Response);
      service.getDefaultHost();
      tick();

      fetchSpy.and.returnValue(new Promise<Response>(() => undefined));
      let host: string | undefined;
      service.getDefaultHost().then((h) => (host = h));
      tick(5000);
      expect(host).toBe(TEAM);
    }));

    // A first sign-in on this device needs the address learned at startup.
    it('uses the address learned at startup before any sign-in', async () => {
      syncWithSuperSync();
      fetchSpy.and.resolveTo(answer(TEAM));
      const lookup = spyOn(service, 'getDefaultHost').and.callThrough();
      TestBed.runInInjectionContext(refreshPlainspaceHostOnceDataLoaded);
      expect(lookup).not.toHaveBeenCalled();
      dataLoaded.next(true);
      await lookup.calls.mostRecent().returnValue;

      fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
      expect(await service.getDefaultHost()).toBe(TEAM);
    });

    it('ignores a stored address that is no public https origin', async () => {
      syncWithSuperSync();
      localStorage.setItem(
        LS.PLAINSPACE_ADVERTISED_HOST,
        JSON.stringify({ baseUrl: OWN_SYNC, host: 'http://evil.example' }),
      );
      fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
      expect(await service.getDefaultHost()).toBe('https://plainspace.org');
    });

    it('forgets the address once the server stops advertising it', async () => {
      syncWithSuperSync();
      fetchSpy.and.resolveTo(answer(TEAM));
      await service.getDefaultHost();
      fetchSpy.and.resolveTo(answer(null));
      await service.getDefaultHost();

      fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
      expect(await service.getDefaultHost()).toBe('https://plainspace.org');
    });

    it('does not use an address another SuperSync server advertised', async () => {
      syncWithSuperSync();
      fetchSpy.and.resolveTo(answer(TEAM));
      await service.getDefaultHost();

      connect.savedBaseUrl.and.resolveTo('https://other-sync.example.com');
      fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
      expect(await service.getDefaultHost()).toBe('https://plainspace.org');
    });
  });
});
