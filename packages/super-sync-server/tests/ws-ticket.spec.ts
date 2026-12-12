import { describe, it, expect } from 'vitest';
import { createWsTicketService, WS_TICKET_TTL_MS } from '../src/sync/ws-ticket';

const SECRET = 'a'.repeat(40);

describe('ws-ticket (#10660)', () => {
  const make = (
    start = 1_000_000,
  ): { svc: ReturnType<typeof createWsTicketService>; clock: { t: number } } => {
    const clock = { t: start };
    return { svc: createWsTicketService(SECRET, () => clock.t), clock };
  };

  it('round-trips user, token version and is bound to the client', () => {
    const { svc } = make();
    const ticket = svc.issue(7, 3, 'client-a');
    expect(svc.consume(ticket, 'client-a')).toEqual({
      valid: true,
      userId: 7,
      tokenVersion: 3,
    });
  });

  it('is single-use', () => {
    const { svc } = make();
    const ticket = svc.issue(7, 3, 'client-a');
    expect(svc.consume(ticket, 'client-a').valid).toBe(true);
    expect(svc.consume(ticket, 'client-a')).toEqual({
      valid: false,
      reason: 'Ticket already used',
    });
  });

  it('expires after the TTL', () => {
    const { svc, clock } = make();
    const ticket = svc.issue(7, 3, 'client-a');
    clock.t += WS_TICKET_TTL_MS;
    expect(svc.consume(ticket, 'client-a')).toEqual({
      valid: false,
      reason: 'Ticket expired',
    });
  });

  it('refuses another clientId without burning the ticket', () => {
    const { svc } = make();
    const ticket = svc.issue(7, 3, 'client-a');
    expect(svc.consume(ticket, 'client-b').valid).toBe(false);
    expect(svc.consume(ticket, 'client-a').valid).toBe(true);
  });

  it('refuses tampered claims and foreign keys', () => {
    const { svc } = make();
    const ticket = svc.issue(7, 3, 'client-a');
    const [payload, sig] = ticket.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, u: 8 })).toString('base64url');
    expect(svc.consume(`${forged}.${sig}`, 'client-a').valid).toBe(false);

    const other = createWsTicketService('b'.repeat(40));
    expect(other.consume(ticket, 'client-a').valid).toBe(false);
  });

  it('verifies on another instance with the same secret (multi-replica)', () => {
    const { svc } = make(Date.now());
    const ticket = svc.issue(7, 3, 'client-a');
    expect(createWsTicketService(SECRET).consume(ticket, 'client-a').valid).toBe(true);
  });

  it('refuses a JWT and other malformed input', () => {
    const { svc } = make();
    for (const bad of ['', 'abc', 'a.b.c', 'eyJhbGciOiJIUzI1NiJ9.e30.sig', 42, ['x']]) {
      expect(svc.consume(bad, 'client-a').valid).toBe(false);
    }
  });

  it('forgets used nonces once their tickets expired', () => {
    const { svc, clock } = make();
    // Fill past the sweep threshold, then let all expire.
    for (let i = 0; i < 1100; i++) {
      expect(svc.consume(svc.issue(i, 0, 'c'), 'c').valid).toBe(true);
    }
    clock.t += WS_TICKET_TTL_MS + 1;
    const fresh = svc.issue(1, 0, 'c');
    expect(svc.consume(fresh, 'c').valid).toBe(true);
  });
});
