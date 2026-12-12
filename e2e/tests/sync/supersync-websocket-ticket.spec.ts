import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

const WS_PATH = '/api/sync/ws';

/**
 * The app must open the SuperSync WebSocket with a short-lived ticket, never
 * with the account token: browsers can't set headers on a WebSocket, so the
 * credential is in the URL, and reverse proxies log URLs. The account token
 * is valid for a year; a ticket expires in seconds and works once (#10660,
 * #8343). The server still accepts `?token=` from released clients, so only
 * this client-side check catches a regression back to it.
 */
test.describe('@supersync WebSocket ticket', () => {
  test('opens the socket with a ticket, not the account token', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(120000);

    let client: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);
      client = await createSimulatedClient(
        browser,
        baseURL || 'http://localhost:4242',
        'A',
        testRunId,
        { serviceWorkers: 'block' },
      );

      const socketUrls: URL[] = [];
      let connectedFrames = 0;
      client.page.on('websocket', (socket) => {
        const url = new URL(socket.url());
        if (url.pathname !== WS_PATH) return;
        socketUrls.push(url);
        socket.on('framereceived', ({ payload }) => {
          const message = JSON.parse(payload.toString()) as { type: string };
          if (message.type === 'connected') connectedFrames++;
        });
      });

      await client.sync.setupSuperSync({ ...syncConfig, enableWebSocket: true });
      await client.sync.syncAndWait();

      // Precondition: the server accepted a socket, so the URL below is one
      // that works, not a rejected attempt.
      await expect.poll(() => connectedFrames, { timeout: 15000 }).toBeGreaterThan(0);

      expect(socketUrls.length).toBeGreaterThan(0);
      for (const url of socketUrls) {
        expect(url.searchParams.get('ticket')).toBeTruthy();
        expect(url.searchParams.has('token')).toBe(false);
        expect(url.href).not.toContain(syncConfig.accessToken);
      }
    } finally {
      if (client) await closeClient(client);
    }
  });
});
