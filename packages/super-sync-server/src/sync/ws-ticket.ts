import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * Short-lived, single-use WebSocket tickets (#10660, #8343).
 *
 * Browsers can't set headers on a WebSocket handshake, so the credential goes
 * in the URL — and every reverse proxy logs URLs by default. Released clients
 * put their 365-day account JWT there (`?token=`), which only the bundled
 * Caddy's log filter keeps out of access logs. Current clients instead ask
 * `POST /api/sync/ws-ticket` (bearer-authenticated, so the JWT stays in a
 * header) for a ticket and open the socket with `?ticket=`. A ticket found in
 * a proxy log afterwards is worthless: it expired seconds after issue and it
 * was consumed by the connection it was minted for. (The clientId binding only
 * stops one client's ticket opening another client's socket; a log has both.)
 *
 * Stateless on purpose: the ticket is an HMAC over its claims, so a ticket
 * minted by one replica verifies on any other with the same `JWT_SECRET` —
 * no shared store, and a multi-instance deployment doesn't regress compared to
 * the JWT it replaces. Single use is enforced per process (see README §
 * Multi-Instance Deployment Considerations).
 *
 * Retiring `?token=`: the upgrade route still accepts it so released clients
 * keep their live notifications. Dropping it costs those clients only the
 * notifications (HTTP sync is unaffected; they treat the 4001 refusal as a
 * transient drop and back off), so it can go once the client version floor
 * (`docs/sync-and-op-log/client-version-floor.md`) is enforced at or above the
 * first release that requests tickets, or once that loss is judged acceptable.
 * Until then, a self-hoster's own proxy must keep redacting query strings for
 * released clients.
 *
 * The HMAC key is derived from `JWT_SECRET` under a fixed label, so a ticket
 * never verifies as a JWT (different key, different format) and a JWT never
 * verifies as a ticket.
 */

/** Long enough for a slow mobile handshake, short enough that a logged ticket is dead. */
export const WS_TICKET_TTL_MS = 30_000;

const KEY_LABEL = 'supersync:ws-ticket:v1';
/** Bound on remembered nonces; entries die with their ticket's TTL. */
const USED_NONCE_SWEEP_THRESHOLD = 1024;

interface WsTicketClaims {
  /** userId */
  u: number;
  /** tokenVersion of the JWT that requested the ticket */
  v: number;
  /** clientId the ticket is bound to */
  c: string;
  /** expiry, epoch ms */
  e: number;
  /** nonce, for single use */
  n: string;
}

export type WsTicketVerifyResult =
  | { valid: true; userId: number; tokenVersion: number }
  | { valid: false; reason: string };

export interface WsTicketService {
  issue(userId: number, tokenVersion: number, clientId: string): string;
  /** Verifies and consumes: a second call with the same ticket fails. */
  consume(ticket: unknown, clientId: string): WsTicketVerifyResult;
}

export const createWsTicketService = (
  secret: string,
  now: () => number = Date.now,
): WsTicketService => {
  const key = createHmac('sha256', secret).update(KEY_LABEL).digest();
  const usedNonces = new Map<string, number>();

  const sign = (payloadPart: string): Buffer =>
    createHmac('sha256', key).update(payloadPart).digest();

  const sweep = (t: number): void => {
    if (usedNonces.size < USED_NONCE_SWEEP_THRESHOLD) return;
    for (const [nonce, expiresAt] of usedNonces) {
      if (expiresAt <= t) usedNonces.delete(nonce);
    }
  };

  return {
    issue(userId, tokenVersion, clientId) {
      const claims: WsTicketClaims = {
        u: userId,
        v: tokenVersion,
        c: clientId,
        e: now() + WS_TICKET_TTL_MS,
        n: randomBytes(16).toString('base64url'),
      };
      const payloadPart = Buffer.from(JSON.stringify(claims)).toString('base64url');
      return `${payloadPart}.${sign(payloadPart).toString('base64url')}`;
    },

    consume(ticket, clientId) {
      if (typeof ticket !== 'string') return { valid: false, reason: 'Malformed ticket' };
      const parts = ticket.split('.');
      if (parts.length !== 2) return { valid: false, reason: 'Malformed ticket' };
      const [payloadPart, sigPart] = parts;
      const expected = sign(payloadPart);
      const given = Buffer.from(sigPart, 'base64url');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        return { valid: false, reason: 'Bad ticket signature' };
      }

      let claims: WsTicketClaims;
      try {
        claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
      } catch {
        return { valid: false, reason: 'Malformed ticket' };
      }
      if (
        typeof claims?.u !== 'number' ||
        typeof claims.v !== 'number' ||
        typeof claims.c !== 'string' ||
        typeof claims.e !== 'number' ||
        typeof claims.n !== 'string'
      ) {
        return { valid: false, reason: 'Malformed ticket' };
      }

      const t = now();
      if (claims.e <= t) return { valid: false, reason: 'Ticket expired' };
      if (claims.c !== clientId)
        return { valid: false, reason: 'Ticket clientId mismatch' };
      sweep(t);
      if (usedNonces.has(claims.n))
        return { valid: false, reason: 'Ticket already used' };
      usedNonces.set(claims.n, claims.e);

      return { valid: true, userId: claims.u, tokenVersion: claims.v };
    },
  };
};
