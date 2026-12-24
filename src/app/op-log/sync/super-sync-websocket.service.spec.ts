import { TestBed } from '@angular/core/testing';
import { getAppSemver } from '../../util/get-app-version-str';
import { CLIENT_ID_PROVIDER } from '../util/client-id.provider';
import {
  AuthFailSPError,
  ClientUpdateRequiredSPError,
  MissingCredentialsSPError,
} from '../core/errors/sync-errors';
import { SuperSyncWebSocketService } from './super-sync-websocket.service';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  send = jasmine.createSpy('send');
  close = jasmine.createSpy('close').and.callFake((_code?: number, _reason?: string) => {
    this.readyState = MockWebSocket.CLOSED;
  });

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }

  emitOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(data: unknown): void {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    this.onmessage?.({ data: payload } as MessageEvent);
  }

  emitClose(code = 1006, reason = ''): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

describe('SuperSyncWebSocketService', () => {
  let service: SuperSyncWebSocketService;
  let mockClientIdProvider: { loadClientId: jasmine.Spy };
  let originalWebSocket: typeof WebSocket;

  beforeEach(() => {
    jasmine.clock().install();
    MockWebSocket.instances = [];
    originalWebSocket = globalThis.WebSocket;
    (globalThis as typeof globalThis & { WebSocket: typeof WebSocket }).WebSocket =
      MockWebSocket as unknown as typeof WebSocket;

    mockClientIdProvider = {
      loadClientId: jasmine
        .createSpy('loadClientId')
        .and.returnValue(Promise.resolve('client_1')),
    };

    TestBed.configureTestingModule({
      providers: [
        SuperSyncWebSocketService,
        { provide: CLIENT_ID_PROVIDER, useValue: mockClientIdProvider },
      ],
    });

    service = TestBed.inject(SuperSyncWebSocketService);
  });

  afterEach(() => {
    service.disconnect();
    jasmine.clock().uninstall();
    (globalThis as typeof globalThis & { WebSocket: typeof WebSocket }).WebSocket =
      originalWebSocket;
  });

  it('should create a websocket with the encoded sync URL', async () => {
    await service.connect('https://sync.example.com', 'token with +/?');

    expect(MockWebSocket.instances).toHaveSize(1);
    expect(MockWebSocket.instances[0].url).toBe(
      'wss://sync.example.com/api/sync/ws?token=token%20with%20%2B%2F%3F&clientId=client_1' +
        `&appVersion=${getAppSemver()}`,
    );
  });

  it('should send the app version on the handshake', async () => {
    await service.connect('https://sync.example.com', 'token');

    const appVersion = getAppSemver();
    expect(appVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(new URL(MockWebSocket.instances[0].url).searchParams.get('appVersion')).toBe(
      appVersion as string,
    );
  });

  it('should emit notifications for new_ops messages', async () => {
    const received: number[] = [];
    service.newOpsNotification$.subscribe((notification) =>
      received.push(notification.latestSeq),
    );

    await service.connect('http://localhost:1901', 'token');
    MockWebSocket.instances[0].emitMessage({ type: 'new_ops', latestSeq: 7 });

    expect(received).toEqual([7]);
  });

  it('should respond to ping messages with pong', async () => {
    await service.connect('http://localhost:1901', 'token');
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    ws.emitMessage({ type: 'ping' });

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'pong' }));
  });

  it('should reconnect after an unexpected close', async () => {
    spyOn(Math, 'random').and.returnValue(0.5);

    await service.connect('http://localhost:1901', 'token');
    MockWebSocket.instances[0].emitClose(1006, 'network error');

    jasmine.clock().tick(1000);
    await Promise.resolve();

    expect(MockWebSocket.instances).toHaveSize(2);
    expect(MockWebSocket.instances[1].url).toContain('/api/sync/ws?token=token');
  });

  it('should not reconnect after auth failure', async () => {
    await service.connect('http://localhost:1901', 'token');
    MockWebSocket.instances[0].emitClose(4003, 'Invalid token');

    jasmine.clock().tick(60000);
    await Promise.resolve();

    expect(MockWebSocket.instances).toHaveSize(1);
  });

  it('should not reconnect after server connection limit rejection', async () => {
    await service.connect('http://localhost:1901', 'token');
    MockWebSocket.instances[0].emitClose(4008, 'Too many connections');

    jasmine.clock().tick(60000);
    await Promise.resolve();

    expect(MockWebSocket.instances).toHaveSize(1);
  });

  // Regression: two tabs share one clientId (per-origin IndexedDB). When the
  // server kicks the older socket with 4009 ("Replaced by newer connection"),
  // auto-reconnecting would kick the other tab and trigger a 1Hz ping-pong
  // reconnect loop. Periodic sync handles re-establishing the connection.
  it('should not reconnect after being replaced by a newer connection from same clientId', async () => {
    await service.connect('http://localhost:1901', 'token');
    MockWebSocket.instances[0].emitClose(4009, 'Replaced by newer connection');

    jasmine.clock().tick(60000);
    await Promise.resolve();

    expect(MockWebSocket.instances).toHaveSize(1);
  });

  it('should not create a duplicate socket while the same connection is pending', async () => {
    await service.connect('http://localhost:1901', 'token');
    await service.connect('http://localhost:1901', 'token');

    expect(MockWebSocket.instances).toHaveSize(1);
  });

  it('should not open duplicate sockets when connect() is called concurrently', async () => {
    // Both calls suspend on the loadClientId await before either assigns _ws.
    // Without the in-flight guard, both would create a WebSocket and the first
    // would leak as an orphan visible to the server's per-user connection limit.
    const p1 = service.connect('http://localhost:1901', 'token');
    const p2 = service.connect('http://localhost:1901', 'token');
    await Promise.all([p1, p2]);

    expect(MockWebSocket.instances).toHaveSize(1);
  });

  it('should not leak an orphan socket when connect() params change mid-flight', async () => {
    const p1 = service.connect('http://localhost:1901', 'token-a');
    const p2 = service.connect('http://localhost:1901', 'token-b');
    await Promise.all([p1, p2]);

    expect(MockWebSocket.instances).toHaveSize(1);
    expect(MockWebSocket.instances[0].url).toContain('token=token-b');
  });

  it('should not leak an orphan socket when concurrent connects bounce through other params', async () => {
    // A → B → A all in flight at once. The first A would otherwise resume after
    // loadClientId, see params still match (because the third call restored them),
    // and create a duplicate socket alongside the final one.
    const p1 = service.connect('http://localhost:1901', 'token-a');
    const p2 = service.connect('http://localhost:1901', 'token-b');
    const p3 = service.connect('http://localhost:1901', 'token-a');
    await Promise.all([p1, p2, p3]);

    expect(MockWebSocket.instances).toHaveSize(1);
    expect(MockWebSocket.instances[0].url).toContain('token=token-a');
  });

  it('should ignore stale close events from a replaced socket', async () => {
    spyOn(Math, 'random').and.returnValue(0.5);

    await service.connect('http://localhost:1901', 'token-a');
    const staleWs = MockWebSocket.instances[0];
    await service.connect('http://localhost:1901', 'token-b');

    staleWs.emitClose(1006, 'stale close');
    jasmine.clock().tick(1000);
    await Promise.resolve();

    expect(MockWebSocket.instances).toHaveSize(2);
    expect(MockWebSocket.instances[1].url).toContain('token=token-b');
  });

  it('should close the connection after heartbeat timeout', async () => {
    await service.connect('http://localhost:1901', 'token');
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();

    jasmine.clock().tick(45000);

    expect(ws.close).toHaveBeenCalledWith(4000, 'Heartbeat timeout');
  });

  it('should skip connecting when no client id is available', async () => {
    mockClientIdProvider.loadClientId.and.returnValue(Promise.resolve(null));

    await service.connect('http://localhost:1901', 'token');

    expect(MockWebSocket.instances).toHaveSize(0);
  });

  it('should clear state on disconnect and be safe to call twice', async () => {
    await service.connect('http://localhost:1901', 'token');
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();

    expect(service.isConnected()).toBe(true);

    service.disconnect();

    expect(service.isConnected()).toBe(false);
    expect(ws.close).toHaveBeenCalled();

    // Calling disconnect a second time should not throw
    expect(() => service.disconnect()).not.toThrow();
  });

  it('should stop reconnecting after 50 attempts', async () => {
    spyOn(Math, 'random').and.returnValue(0.5);

    await service.connect('http://localhost:1901', 'token');

    for (let i = 0; i < 50; i++) {
      MockWebSocket.instances[MockWebSocket.instances.length - 1].emitClose(1006, 'drop');
      jasmine.clock().tick(60001);
      await Promise.resolve();
    }

    // After the 50th close, schedule reconnect should be a no-op (max reached)
    MockWebSocket.instances[MockWebSocket.instances.length - 1].emitClose(1006, 'drop');
    jasmine.clock().tick(60001);
    await Promise.resolve();

    // Original + 50 reconnects = 51, NOT 52
    expect(MockWebSocket.instances).toHaveSize(51);
  });

  it('should use exponential backoff capped at 60 seconds', async () => {
    spyOn(Math, 'random').and.returnValue(0.5);

    await service.connect('http://localhost:1901', 'token');

    // Close #1: baseDelay = 1000 * 2^0 = 1000ms
    MockWebSocket.instances[0].emitClose(1006, 'drop');
    jasmine.clock().tick(1000);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(2);

    // Close #2: baseDelay = 1000 * 2^1 = 2000ms
    MockWebSocket.instances[1].emitClose(1006, 'drop');
    jasmine.clock().tick(2000);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(3);

    // Close #3: baseDelay = 1000 * 2^2 = 4000ms
    MockWebSocket.instances[2].emitClose(1006, 'drop');
    jasmine.clock().tick(4000);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(4);

    // Close #4: baseDelay = 1000 * 2^3 = 8000ms
    MockWebSocket.instances[3].emitClose(1006, 'drop');
    jasmine.clock().tick(8000);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(5);

    // Fast-forward to attempt 7+: cap at 60000ms
    // Close #5 and #6 quickly
    MockWebSocket.instances[4].emitClose(1006, 'drop');
    jasmine.clock().tick(60001);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(6);

    MockWebSocket.instances[5].emitClose(1006, 'drop');
    jasmine.clock().tick(60001);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(7);

    // At attempt 7 (index 6), baseDelay = min(1000 * 2^6, 60000) = 60000
    // Verify that 59999ms is NOT enough
    MockWebSocket.instances[6].emitClose(1006, 'drop');
    jasmine.clock().tick(59999);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(7); // still 7

    // But 2ms more (total 60001ms) triggers it
    jasmine.clock().tick(2);
    await Promise.resolve();
    expect(MockWebSocket.instances).toHaveSize(8);
  });

  it('should handle connected message type without error', async () => {
    const received: number[] = [];
    service.newOpsNotification$.subscribe((notification) =>
      received.push(notification.latestSeq),
    );

    await service.connect('http://localhost:1901', 'token');
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    ws.emitMessage({ type: 'connected' });

    expect(received).toEqual([]);
    expect(service.isConnected()).toBe(true);
  });

  it('should convert http:// URL to ws://', async () => {
    await service.connect('http://localhost:1901', 'token');

    expect(MockWebSocket.instances[0].url).toMatch(/^ws:\/\//);
    expect(MockWebSocket.instances[0].url).not.toMatch(/^wss:\/\//);
  });

  it('should reset heartbeat timer on incoming message', async () => {
    await service.connect('http://localhost:1901', 'token');
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();

    // Advance 40s (close to 45s heartbeat timeout but not past it)
    jasmine.clock().tick(40000);
    ws.emitMessage({ type: 'ping' }); // resets heartbeat timer

    // Advance another 40s — only 40s since last message, heartbeat should NOT fire
    jasmine.clock().tick(40000);
    expect(ws.close).not.toHaveBeenCalled();

    // Advance 5001ms more — now 45001ms since last message
    jasmine.clock().tick(5001);
    expect(ws.close).toHaveBeenCalledWith(4000, 'Heartbeat timeout');
  });

  describe('ticket auth (#10660)', () => {
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    };

    it('should put a ticket, never the token, in the socket URL', async () => {
      const fetchTicket = jasmine
        .createSpy('fetchTicket')
        .and.returnValue(Promise.resolve('tkt.sig'));

      await service.connect('https://sync.example.com', 'secret-token', {
        getWebSocketTicket: fetchTicket,
      });

      expect(fetchTicket).toHaveBeenCalledOnceWith('client_1');
      const url = new URL(MockWebSocket.instances[0].url);
      expect(url.searchParams.get('ticket')).toBe('tkt.sig');
      expect(url.searchParams.has('token')).toBe(false);
      expect(MockWebSocket.instances[0].url).not.toContain('secret-token');
    });

    it('should fetch a fresh ticket for every reconnect', async () => {
      spyOn(Math, 'random').and.returnValue(0.5);
      let n = 0;
      const fetchTicket = jasmine
        .createSpy('fetchTicket')
        .and.callFake(() => Promise.resolve(`tkt-${++n}`));

      await service.connect('http://localhost:1901', 'token', {
        getWebSocketTicket: fetchTicket,
      });
      MockWebSocket.instances[0].emitClose(4001, 'Invalid ticket');
      jasmine.clock().tick(1000);
      await flush();

      expect(MockWebSocket.instances).toHaveSize(2);
      expect(new URL(MockWebSocket.instances[1].url).searchParams.get('ticket')).toBe(
        'tkt-2',
      );
    });

    it('should use the token on a server without tickets, asking only once', async () => {
      spyOn(Math, 'random').and.returnValue(0.5);
      const fetchTicket = jasmine
        .createSpy('fetchTicket')
        .and.returnValue(Promise.resolve(null));

      await service.connect('http://localhost:1901', 'token', {
        getWebSocketTicket: fetchTicket,
      });
      expect(MockWebSocket.instances[0].url).toContain('/api/sync/ws?token=token&');

      MockWebSocket.instances[0].emitClose(1006, 'network error');
      jasmine.clock().tick(1000);
      await flush();

      expect(MockWebSocket.instances).toHaveSize(2);
      expect(MockWebSocket.instances[1].url).toContain('?token=token&');
      expect(fetchTicket).toHaveBeenCalledTimes(1);
    });

    it('should not open a socket or reconnect when the ticket is refused for auth', async () => {
      const fetchTicket = jasmine
        .createSpy('fetchTicket')
        .and.returnValue(Promise.reject(new AuthFailSPError('revoked')));

      await service.connect('http://localhost:1901', 'token', {
        getWebSocketTicket: fetchTicket,
      });
      jasmine.clock().tick(60000);
      await flush();

      expect(MockWebSocket.instances).toHaveSize(0);
      expect(fetchTicket).toHaveBeenCalledTimes(1);
    });

    for (const [name, makeErr] of [
      ['ClientUpdateRequiredSPError', () => new ClientUpdateRequiredSPError()],
      ['MissingCredentialsSPError', () => new MissingCredentialsSPError()],
    ] as const) {
      it(`should not reconnect when the ticket request fails with ${name}`, async () => {
        spyOn(Math, 'random').and.returnValue(0.5);
        const fetchTicket = jasmine
          .createSpy('fetchTicket')
          .and.callFake(() => Promise.reject(makeErr()));

        await service.connect('http://localhost:1901', 'token', {
          getWebSocketTicket: fetchTicket,
        });
        for (let i = 0; i < 5; i++) {
          jasmine.clock().tick(60001);
          await flush();
        }

        expect(MockWebSocket.instances).toHaveSize(0);
        expect(fetchTicket).toHaveBeenCalledTimes(1);
      });
    }

    it('should retry with backoff when the ticket request fails transiently', async () => {
      spyOn(Math, 'random').and.returnValue(0.5);
      const fetchTicket = jasmine
        .createSpy('fetchTicket')
        .and.returnValues(
          Promise.reject(new Error('offline')),
          Promise.resolve('tkt-after-retry'),
        );

      await service.connect('http://localhost:1901', 'token', {
        getWebSocketTicket: fetchTicket,
      });
      expect(MockWebSocket.instances).toHaveSize(0);

      jasmine.clock().tick(1000);
      await flush();

      expect(MockWebSocket.instances).toHaveSize(1);
      expect(new URL(MockWebSocket.instances[0].url).searchParams.get('ticket')).toBe(
        'tkt-after-retry',
      );
    });

    it('should not open a socket when disconnected while the ticket is pending', async () => {
      let resolveTicket!: (t: string) => void;
      const fetchTicket = jasmine
        .createSpy('fetchTicket')
        .and.returnValue(new Promise<string>((r) => (resolveTicket = r)));

      const connecting = service.connect('http://localhost:1901', 'token', {
        getWebSocketTicket: fetchTicket,
      });
      await flush();
      service.disconnect();
      resolveTicket('late');
      await connecting;

      expect(MockWebSocket.instances).toHaveSize(0);
    });
  });
});
