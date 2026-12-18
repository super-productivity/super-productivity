import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { of } from 'rxjs';
import { SyncLog } from '../../core/log';
import { SyncProviderId } from '../../op-log/sync-exports';
import { SuperSyncConnectService } from '../../imex/sync/super-sync-connect/super-sync-connect.service';
import { PlainspaceDefaultHostService } from './plainspace-default-host.service';

const OWN_SYNC = 'https://sync.example.com';

describe('PlainspaceDefaultHostService', () => {
  let service: PlainspaceDefaultHostService;
  let store: jasmine.SpyObj<Store>;
  let connect: jasmine.SpyObj<SuperSyncConnectService>;
  let fetchSpy: jasmine.Spy;

  // The SuperSync address is saved with the provider's private config, not in
  // the global config the store holds (that keeps only the default).
  const setSync = (sync: { isEnabled: boolean; syncProvider: SyncProviderId }): void => {
    store.select.and.returnValue(
      of({ ...sync, superSync: { baseUrl: 'https://sync.super-productivity.com' } }),
    );
  };

  beforeEach(() => {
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
      ],
    });
    service = TestBed.inject(PlainspaceDefaultHostService);
  });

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
});
