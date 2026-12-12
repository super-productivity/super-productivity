/**
 * WebSocket ticket auth end to end over a real socket (#10660, #8343):
 * `POST /api/sync/ws-ticket` with the bearer JWT, then `/api/sync/ws?ticket=`.
 * The released-client path (`?token=`) must keep working.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';

const GOOD_JWT = 'good-jwt';
const accountCheck = vi.fn();

vi.mock('../../src/auth', () => ({
  getJwtSecret: () => 's'.repeat(40),
  verifyToken: async (token: string) =>
    token === GOOD_JWT
      ? { valid: true, userId: 7, email: 'u@example.com', tokenVersion: 2 }
      : { valid: false, reason: 'Invalid token' },
  verifyAccountTokenVersion: (userId: number, tokenVersion: number) =>
    accountCheck(userId, tokenVersion),
}));

vi.mock('../../src/logger', () => ({
  Logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

const { wsRoutes, resetWsTicketService } =
  await import('../../src/sync/websocket.routes');
const { resetWsConnectionService } =
  await import('../../src/sync/services/websocket-connection.service');

type Outcome = { open: true; firstMessage: string } | { open: false; code: number };

const connect = (port: number, query: string): Promise<Outcome> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/sync/ws?${query}`);
    ws.once('message', (data) => {
      resolve({ open: true, firstMessage: data.toString() });
      ws.close();
    });
    ws.once('close', (code) => resolve({ open: false, code }));
    ws.once('error', reject);
  });

describe('WebSocket ticket auth (real socket)', () => {
  let app: FastifyInstance;
  let port: number;

  beforeEach(async () => {
    resetWsTicketService();
    accountCheck.mockReset().mockResolvedValue({ valid: true });
    app = Fastify();
    await app.register(websocket);
    await app.register(wsRoutes, { prefix: '/api/sync' });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as { port: number }).port;
  });

  afterEach(async () => {
    resetWsConnectionService();
    await app.close();
  });

  const getTicket = async (clientId = 'client-a', jwt = GOOD_JWT): Promise<Response> =>
    fetch(`http://127.0.0.1:${port}/api/sync/ws-ticket?clientId=${clientId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
      body: '{}',
    });

  it('connects with a ticket from the bearer-authenticated POST', async () => {
    const res = await getTicket();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { ticket, expiresInMs } = (await res.json()) as {
      ticket: string;
      expiresInMs: number;
    };
    expect(expiresInMs).toBe(30_000);
    expect(ticket).not.toContain(GOOD_JWT);

    const outcome = await connect(port, `ticket=${ticket}&clientId=client-a`);
    expect(outcome).toMatchObject({ open: true });
    expect(JSON.parse((outcome as { firstMessage: string }).firstMessage).type).toBe(
      'connected',
    );
    expect(accountCheck).toHaveBeenCalledWith(7, 2);
  });

  it('refuses a replayed ticket with the retryable 4001', async () => {
    const { ticket } = (await (await getTicket()).json()) as { ticket: string };
    expect(await connect(port, `ticket=${ticket}&clientId=client-a`)).toMatchObject({
      open: true,
    });
    expect(await connect(port, `ticket=${ticket}&clientId=client-a`)).toEqual({
      open: false,
      code: 4001,
    });
  });

  it('refuses a ticket used by another clientId', async () => {
    const { ticket } = (await (await getTicket('client-a')).json()) as { ticket: string };
    expect(await connect(port, `ticket=${ticket}&clientId=client-b`)).toEqual({
      open: false,
      code: 4001,
    });
  });

  it('closes with 4003 when the token was revoked after the ticket was issued', async () => {
    const { ticket } = (await (await getTicket()).json()) as { ticket: string };
    accountCheck.mockResolvedValue({ valid: false, reason: 'Token was revoked.' });
    expect(await connect(port, `ticket=${ticket}&clientId=client-a`)).toEqual({
      open: false,
      code: 4003,
    });
  });

  it('refuses the ticket request without a valid bearer token or clientId', async () => {
    expect((await getTicket('client-a', 'bad-jwt')).status).toBe(401);
    expect((await getTicket('bad!id')).status).toBe(400);
  });

  it('still accepts the released clients’ ?token= handshake', async () => {
    expect(await connect(port, `token=${GOOD_JWT}&clientId=client-a`)).toMatchObject({
      open: true,
    });
    expect(await connect(port, `token=bad-jwt&clientId=client-a`)).toEqual({
      open: false,
      code: 4003,
    });
  });
});
