import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import {
  SUPER_SYNC_CLIENT_ID_REGEX as CLIENT_ID_REGEX,
  SUPER_SYNC_MAX_CLIENT_ID_LENGTH as MAX_CLIENT_ID_LENGTH,
} from '@sp/shared-schema';
import { isValidClientId } from '../src/sync/client-id';
import {
  WS_CONNECTION_RATE_LIMIT_MAX,
  WS_CONNECTION_RATE_LIMIT_WINDOW,
  WS_IP_CONNECTION_RATE_LIMIT_MAX,
  wsRateLimitKeyGenerator,
  wsRoutes,
} from '../src/sync/websocket.routes';
import type { FastifyRequest } from 'fastify';

/**
 * Tests the WebSocket route validation logic from websocket.routes.ts.
 *
 * The route handler performs three sequential validations before accepting a connection:
 * 1. Token must be present
 * 2. ClientId must match CLIENT_ID_REGEX and be within MAX_CLIENT_ID_LENGTH
 * 3. Token must pass verifyToken() check
 *
 * Since Fastify's inject() does not support WebSocket upgrades, we test the
 * validation logic directly — the regex, length check, and handler flow —
 * rather than spinning up a real server.
 */

vi.mock('../src/logger', () => ({
  Logger: {
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

const mockAddConnection = vi.fn();

vi.mock('../src/sync/services/websocket-connection.service', () => ({
  getWsConnectionService: () => ({
    addConnection: mockAddConnection,
  }),
  resetWsConnectionService: vi.fn(),
}));

// Import the already-mocked verifyToken (from tests/setup.ts)
const { verifyToken } = await import('../src/auth');

/**
 * Simulates the WebSocket route handler logic from websocket.routes.ts.
 * This mirrors the exact validation flow without needing @fastify/websocket.
 */
async function simulateWsHandler(
  query: { token?: string; clientId?: string },
  socket: { close: ReturnType<typeof vi.fn> },
): Promise<'accepted' | 'rejected'> {
  // Dynamic import to pick up the vi.mock above
  const { getWsConnectionService } =
    await import('../src/sync/services/websocket-connection.service');

  try {
    const { token, clientId } = query;

    if (!token) {
      socket.close(4001, 'Missing token');
      return 'rejected';
    }

    if (!isValidClientId(clientId)) {
      socket.close(4001, 'Invalid clientId');
      return 'rejected';
    }

    const result = await verifyToken(token);
    if (!result.valid) {
      socket.close(4003, 'Invalid token');
      return 'rejected';
    }

    const wsService = getWsConnectionService();
    wsService.addConnection(result.userId, clientId, socket as any);
    return 'accepted';
  } catch {
    try {
      socket.close(1011, 'Internal error');
    } catch {
      // ignore close error
    }
    return 'rejected';
  }
}

describe('WebSocket Route Validation', () => {
  let mockSocket: { close: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockSocket = { close: vi.fn() };
    mockAddConnection.mockReset();
    vi.mocked(verifyToken).mockResolvedValue({
      valid: true,
      userId: 1,
      email: 'test@test.com',
    });
  });

  describe('route rate limit', () => {
    it('should tolerate reconnect bursts after deploys and restarts', () => {
      expect(WS_CONNECTION_RATE_LIMIT_MAX).toBe(120);
      expect(WS_CONNECTION_RATE_LIMIT_WINDOW).toBe('1 minute');
    });

    it('allows 35 clients behind one IP to exhaust their normal reconnect backoff', async () => {
      const app = Fastify();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        await app.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
        await app.register(websocket);
        await app.register(wsRoutes, { prefix: '/api/sync' });
        let now = Date.now();
        for (let attempt = 0; attempt < 50; attempt++) {
          if (attempt > 0) {
            // The browser uses 1s exponential backoff, capped at 60s.
            now += Math.min(1000 * 2 ** (attempt - 1), 60_000);
            vi.setSystemTime(now);
          }
          for (let client = 0; client < 35; client++) {
            const response = await app.inject({
              url: `/api/sync/ws?clientId=office-${client}`,
              remoteAddress: '192.0.2.35',
            });
            expect(response.statusCode).toBe(404);
          }
        }
      } finally {
        await app.close();
        vi.useRealTimers();
      }
    });

    it('bounds rotating client IDs from one IP independently of the per-client limit', async () => {
      const app = Fastify();
      try {
        await app.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
        await app.register(websocket);
        await app.register(wsRoutes, { prefix: '/api/sync' });
        // Non-upgrade requests traverse the real pre-auth route limiter too.
        for (let i = 0; i < WS_IP_CONNECTION_RATE_LIMIT_MAX; i++) {
          const response = await app.inject({
            url: `/api/sync/ws?clientId=rotating-${i}`,
            remoteAddress: '192.0.2.1',
          });
          expect(response.statusCode).toBe(404);
        }
        const blocked = await app.inject({
          url: '/api/sync/ws?clientId=another-client',
          remoteAddress: '192.0.2.1',
        });
        expect(blocked.statusCode).toBe(429);
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

        const otherIp = await app.inject({
          url: '/api/sync/ws?clientId=another-client',
          remoteAddress: '192.0.2.2',
        });
        expect(otherIp.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });

    it('does not let ticket requests spend the upgrade route per-IP budget', async () => {
      const app = Fastify();
      try {
        await app.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
        await app.register(websocket);
        await app.register(wsRoutes, { prefix: '/api/sync' });
        // A current client makes one ticket request per upgrade attempt.
        for (let i = 0; i < WS_IP_CONNECTION_RATE_LIMIT_MAX; i++) {
          const ticket = await app.inject({
            method: 'POST',
            url: `/api/sync/ws-ticket?clientId=nat-${i}`,
            remoteAddress: '192.0.2.9',
          });
          expect(ticket.statusCode).toBe(401);
        }
        const upgrade = await app.inject({
          url: '/api/sync/ws?clientId=nat-0',
          remoteAddress: '192.0.2.9',
        });
        expect(upgrade.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });

    it('keeps the per-client limit without immediately blocking a shared NAT', async () => {
      const app = Fastify();
      try {
        await app.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
        await app.register(websocket);
        await app.register(wsRoutes, { prefix: '/api/sync' });
        for (let i = 0; i < WS_CONNECTION_RATE_LIMIT_MAX; i++) {
          const response = await app.inject('/api/sync/ws?clientId=storm');
          expect(response.statusCode).toBe(404);
        }
        const blocked = await app.inject('/api/sync/ws?clientId=storm');
        expect(blocked.statusCode).toBe(429);
        const neighbour = await app.inject('/api/sync/ws?clientId=neighbour');
        expect(neighbour.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  describe('wsRateLimitKeyGenerator', () => {
    const buildReq = (ip: string, query: Record<string, unknown>): FastifyRequest =>
      ({ ip, query }) as unknown as FastifyRequest;

    it('should compose (ip, clientId) for a valid clientId so one hammering client does not poison shared-NAT quota', () => {
      const key = wsRateLimitKeyGenerator(
        buildReq('192.0.2.1', { clientId: 'valid_client-1' }),
      );
      expect(key).toBe('192.0.2.1:valid_client-1');
    });

    it('should return distinct keys for two clientIds on the same IP', () => {
      const a = wsRateLimitKeyGenerator(buildReq('192.0.2.1', { clientId: 'A' }));
      const b = wsRateLimitKeyGenerator(buildReq('192.0.2.1', { clientId: 'B' }));
      expect(a).not.toBe(b);
    });

    it('should fall back to ip when clientId is missing', () => {
      const key = wsRateLimitKeyGenerator(buildReq('192.0.2.1', {}));
      expect(key).toBe('192.0.2.1');
    });

    it('should fall back to ip when clientId fails regex validation', () => {
      const key = wsRateLimitKeyGenerator(
        buildReq('192.0.2.1', { clientId: 'bad!!!id' }),
      );
      expect(key).toBe('192.0.2.1');
    });

    it('should fall back to ip when clientId exceeds the max length (DoS hardening)', () => {
      const key = wsRateLimitKeyGenerator(
        buildReq('192.0.2.1', { clientId: 'a'.repeat(MAX_CLIENT_ID_LENGTH + 1) }),
      );
      expect(key).toBe('192.0.2.1');
    });

    it('should fall back to ip when clientId is an array (Fastify ?cid=a&cid=b parse)', () => {
      const key = wsRateLimitKeyGenerator(
        buildReq('192.0.2.1', { clientId: ['a', 'b'] }),
      );
      expect(key).toBe('192.0.2.1');
    });

    it('should fall back to ip when query is undefined', () => {
      const req = { ip: '192.0.2.1' } as unknown as FastifyRequest;
      expect(wsRateLimitKeyGenerator(req)).toBe('192.0.2.1');
    });
  });

  describe('CLIENT_ID_REGEX', () => {
    it('should accept alphanumeric characters', () => {
      expect(CLIENT_ID_REGEX.test('abc123')).toBe(true);
    });

    it('should accept underscores and hyphens', () => {
      expect(CLIENT_ID_REGEX.test('client_ID-123')).toBe(true);
    });

    it('should reject special characters', () => {
      expect(CLIENT_ID_REGEX.test('invalid!@#')).toBe(false);
    });

    it('should reject spaces', () => {
      expect(CLIENT_ID_REGEX.test('has space')).toBe(false);
    });

    it('should reject empty string', () => {
      expect(CLIENT_ID_REGEX.test('')).toBe(false);
    });

    it('should reject dots', () => {
      expect(CLIENT_ID_REGEX.test('client.id')).toBe(false);
    });
  });

  describe('MAX_CLIENT_ID_LENGTH', () => {
    it('should be 255', () => {
      expect(MAX_CLIENT_ID_LENGTH).toBe(255);
    });
  });

  describe('handler validation flow', () => {
    it('should reject when token is missing', async () => {
      const result = await simulateWsHandler({ clientId: 'valid_client' }, mockSocket);

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4001, 'Missing token');
    });

    it('should reject when token is empty string', async () => {
      const result = await simulateWsHandler(
        { token: '', clientId: 'valid_client' },
        mockSocket,
      );

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4001, 'Missing token');
    });

    it('should reject when clientId is missing', async () => {
      const result = await simulateWsHandler({ token: 'some-token' }, mockSocket);

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4001, 'Invalid clientId');
    });

    it('should reject when clientId has invalid characters', async () => {
      const result = await simulateWsHandler(
        { token: 'some-token', clientId: 'bad!!!id' },
        mockSocket,
      );

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4001, 'Invalid clientId');
    });

    it('should reject when clientId exceeds max length', async () => {
      const result = await simulateWsHandler(
        { token: 'some-token', clientId: 'a'.repeat(256) },
        mockSocket,
      );

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4001, 'Invalid clientId');
    });

    it('should accept clientId at exactly max length', async () => {
      const result = await simulateWsHandler(
        { token: 'good-token', clientId: 'a'.repeat(255) },
        mockSocket,
      );

      expect(result).toBe('accepted');
      expect(mockSocket.close).not.toHaveBeenCalled();
      expect(mockAddConnection).toHaveBeenCalledWith(1, 'a'.repeat(255), mockSocket);
    });

    it('should reject when verifyToken returns invalid', async () => {
      vi.mocked(verifyToken).mockResolvedValue({
        valid: false,
        reason: 'token expired',
      });

      const result = await simulateWsHandler(
        { token: 'expired-token', clientId: 'client_1' },
        mockSocket,
      );

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4003, 'Invalid token');
      expect(verifyToken).toHaveBeenCalledWith('expired-token');
    });

    it('should accept valid connection and call addConnection', async () => {
      const result = await simulateWsHandler(
        { token: 'good-token', clientId: 'client_1' },
        mockSocket,
      );

      expect(result).toBe('accepted');
      expect(verifyToken).toHaveBeenCalledWith('good-token');
      expect(mockAddConnection).toHaveBeenCalledWith(1, 'client_1', mockSocket);
      expect(mockSocket.close).not.toHaveBeenCalled();
    });

    it('should close with 1011 when verifyToken throws', async () => {
      vi.mocked(verifyToken).mockRejectedValue(new Error('database down'));

      const result = await simulateWsHandler(
        { token: 'some-token', clientId: 'client_1' },
        mockSocket,
      );

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(1011, 'Internal error');
    });

    it('should validate token before clientId format', async () => {
      const result = await simulateWsHandler({ clientId: 'bad!!!id' }, mockSocket);

      expect(result).toBe('rejected');
      expect(mockSocket.close).toHaveBeenCalledWith(4001, 'Missing token');
      expect(verifyToken).not.toHaveBeenCalled();
    });

    it('should validate clientId before calling verifyToken', async () => {
      const result = await simulateWsHandler(
        { token: 'some-token', clientId: 'bad!!!id' },
        mockSocket,
      );

      expect(result).toBe('rejected');
      expect(verifyToken).not.toHaveBeenCalled();
    });
  });
});
