import { type WebSocket } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

const WS_PATH = '/api/sync/ws';

/**
 * Turning sync off must close the SuperSync WebSocket even while SuperSync stays
 * the selected provider. The socket is authenticated and carries realtime
 * notifications (and tracking presence when opted in), so leaving it open after
 * the user turned sync off sends data from the device without sync being on.
 *
 * The socket is observed in the browser: the server's `connected` frame opens
 * the `/api/sync/ws` connection and `close` ends it. The server's own count on
 * `/health` is not asserted, because it covers every client of the server and
 * other specs open sockets on the same server in parallel workers.
 */
test.describe('@supersync WebSocket after sync is turned off', () => {
  test('closes the WebSocket when sync is turned off with SuperSync still selected', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(120000);

    let client: SimulatedE2EClient | null = null;

    try {
      const appUrl = baseURL || 'http://localhost:4242';
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      client = await createSimulatedClient(browser, appUrl, 'A', testRunId, {
        serviceWorkers: 'block',
      });

      const openSockets = new Set<WebSocket>();
      let connectedFrames = 0;
      client.page.on('websocket', (socket) => {
        if (new URL(socket.url()).pathname !== WS_PATH) return;
        socket.on('framereceived', ({ payload }) => {
          const message = JSON.parse(payload.toString()) as { type: string };
          if (message.type === 'connected') {
            connectedFrames++;
            openSockets.add(socket);
          }
        });
        socket.on('close', () => openSockets.delete(socket));
      });

      await client.sync.setupSuperSync({ ...syncConfig, enableWebSocket: true });
      const taskName = `WsDisable-${testRunId}`;
      await client.workView.addTask(taskName);
      await client.sync.syncAndWait();
      await waitForTask(client.page, taskName);

      // Precondition: the socket is open before sync is turned off, or its
      // absence below would prove nothing.
      await expect.poll(() => openSockets.size, { timeout: 15000 }).toBe(1);

      await client.sync.disableSync();

      // Control: the app took the change (header icon is the sync-off state).
      // `disableSync()` only clears the enable toggle, so SuperSync stays selected.
      await expect(
        client.page.locator('button.sync-btn mat-icon[data-mat-icon-name="sync_off"]'),
      ).toBeVisible({ timeout: 10000 });

      const connectedFramesAtDisable = connectedFrames;
      await expect
        .poll(() => openSockets.size, {
          timeout: 15000,
          message:
            'browser WebSocket to /api/sync/ws still open after sync was turned off',
        })
        .toBe(0);

      // No reconnect while sync stays off: the client has reconnect logic, so a
      // closed socket that comes back would be the same leak.
      await client.page.waitForTimeout(8000);
      expect(openSockets.size).toBe(0);
      expect(connectedFrames).toBe(connectedFramesAtDisable);
    } finally {
      if (client) await closeClient(client);
    }
  });
});
