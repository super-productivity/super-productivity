import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signAccountToken, verifyToken } from '../src/auth';
import { authCache } from '../src/auth-cache';
import { apiRoutes } from '../src/api';
import {
  announceOwnerSetup,
  FAILED_SETUP_LOG_WINDOW_MS,
  privateInstallRoutes,
} from '../src/private-install/private-install.routes';
import {
  clearSetupCode,
  isSetupCodeValid,
  issueSetupCode,
} from '../src/private-install/setup-code';
import {
  INVITE_TTL_MS,
  ACCOUNT_NAME_PATTERN,
  MAX_ACTIVE_INVITES,
  setOwner,
} from '../src/private-install/private-install.store';
import { resolvePrivateInstall } from '../src/private-install/private-install-mode';
import type { ServerConfig } from '../src/config';
import { Logger } from '../src/logger';
import { createCapturePrisma } from './capture-pglite.helper';

const mocked = vi.hoisted(() => {
  process.env.JWT_SECRET = 'private-install-test-secret-longer-than-32-chars';
  return { prisma: {} as Record<string, unknown>, credentialSeq: 0 };
});
vi.mock('../src/db', () => ({ prisma: mocked.prisma }));
// The shared test setup mocks auth; these tests need the real signing and checks.
vi.mock('../src/auth', async (original) => original());
// No real WebAuthn ceremony here: every verified passkey gets a fresh credential id.
vi.mock('../src/passkey', async (original) => ({
  ...(await original<typeof import('../src/passkey')>()),
  generateEnrollmentOptions: vi.fn(async (_flow: string, name: string) => ({
    challenge: 'challenge',
    user: { name },
  })),
  verifyEnrollment: vi.fn(async () => ({
    credentialId: Buffer.from(`credential-${++mocked.credentialSeq}`),
    publicKey: Buffer.from('public-key'),
    counter: BigInt(0),
    transports: '["internal"]',
  })),
}));

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../prisma/migrations');
const PUBLIC_URL = 'https://sync.example.test';
const CREDENTIAL = { id: 'x', response: {} };

interface Account {
  token: string;
  user: { id: number; email: string };
}

describe('server without SMTP: owner setup and invites (real routes and SQL)', () => {
  let db: PGlite;
  let app: FastifyInstance;
  let code: string;

  const post = (url: string, payload: object, token?: string) =>
    app.inject({
      method: 'POST',
      url: `/api${url}`,
      payload,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  const asUser = (method: 'GET' | 'POST' | 'DELETE', url: string, token: string) =>
    app.inject({
      method,
      url: `/api${url}`,
      headers: { authorization: `Bearer ${token}` },
    });
  const setUp = async (name = 'owner'): Promise<Account> => {
    expect((await post('/setup/passkey/options', { code, name })).statusCode).toBe(200);
    const res = await post('/setup/passkey/verify', {
      code,
      name,
      credential: CREDENTIAL,
    });
    expect(res.statusCode).toBe(201);
    return res.json<Account>();
  };
  const newInvite = async (owner: Account): Promise<string> => {
    const res = await asUser('POST', '/invites', owner.token);
    expect(res.statusCode).toBe(201);
    return new URL(res.json<{ url: string }>().url).hash.slice('#invite='.length);
  };
  const redeem = (invite: string, name: string) =>
    post('/invites/passkey/verify', { invite, name, credential: CREDENTIAL });

  beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    Object.assign(mocked.prisma, createCapturePrisma(db));
  });

  beforeEach(async () => {
    authCache.clear();
    await db.exec(`
      DROP TABLE IF EXISTS install_owner, invites, passkeys, users;
      CREATE TABLE users (
        id serial PRIMARY KEY,
        email text NOT NULL UNIQUE,
        is_verified integer NOT NULL DEFAULT 0,
        token_version integer NOT NULL DEFAULT 0,
        terms_accepted_at bigint,
        storage_quota_bytes bigint NOT NULL DEFAULT 104857600,
        created_at timestamp NOT NULL DEFAULT now()
      );
      CREATE TABLE passkeys (
        id text PRIMARY KEY,
        credential_id bytea NOT NULL UNIQUE,
        public_key bytea NOT NULL,
        counter bigint NOT NULL DEFAULT 0,
        transports text,
        created_at timestamp NOT NULL DEFAULT now(),
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE
      );`);
    await db.exec(
      readFileSync(join(MIGRATIONS, '20261211000000_invites/migration.sql'), 'utf8'),
    );
    code = issueSetupCode();
    // Fresh app per test: rate-limit counters must not carry over.
    app = Fastify();
    await app.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
    await app.register(apiRoutes, {
      prefix: '/api',
      requireTermsConsent: false,
      privateInstall: true,
    });
    await app.register(privateInstallRoutes, {
      prefix: '/api',
      publicUrl: PUBLIC_URL,
      requireTermsConsent: false,
    });
    await app.ready();
  });

  afterEach(async () => {
    clearSetupCode();
    await app.close();
  });

  afterAll(async () => {
    await db.close();
  });

  describe('owner setup', () => {
    it('creates the owner with the setup code and signs them in', async () => {
      expect((await app.inject('/api/setup/status')).json()).toEqual({
        setupRequired: true,
      });

      const owner = await setUp('Owner');

      expect(owner.user.email).toBe('owner');
      expect(await verifyToken(owner.token)).toMatchObject({
        valid: true,
        userId: owner.user.id,
      });
      const rows = await db.query<{ is_verified: number; passkeys: number }>(
        `SELECT is_verified, (SELECT count(*)::int FROM passkeys) AS passkeys FROM users`,
      );
      expect(rows.rows).toEqual([{ is_verified: 1, passkeys: 1 }]);
      expect((await app.inject('/api/setup/status')).json()).toEqual({
        setupRequired: false,
      });
    });

    it('refuses a wrong code and accepts the code in any case and spacing', async () => {
      const wrong = await post('/setup/passkey/options', {
        code: 'AAAA-AAAA-AAAA',
        name: 'owner',
      });
      expect(wrong.statusCode).toBe(403);
      const sloppy = code.toLowerCase().replace(/-/g, ' ');
      expect(
        (await post('/setup/passkey/options', { code: sloppy, name: 'owner' }))
          .statusCode,
      ).toBe(200);
    });

    it('works once: the code is gone after setup', async () => {
      await setUp();
      const again = await post('/setup/passkey/verify', {
        code,
        name: 'intruder',
        credential: CREDENTIAL,
      });
      expect(again.statusCode).toBe(409);
      const users = await db.query('SELECT id FROM users');
      expect(users.rows).toHaveLength(1);
    });

    it('is closed once any verified account exists, even with a valid code', async () => {
      await db.query(`INSERT INTO users (email, is_verified) VALUES ('a@b.test', 1)`);
      expect(
        (await post('/setup/passkey/options', { code, name: 'owner' })).statusCode,
      ).toBe(409);
      expect(
        (
          await post('/setup/passkey/verify', {
            code,
            name: 'owner',
            credential: CREDENTIAL,
          })
        ).statusCode,
      ).toBe(409);
    });

    it('ignores unverified leftovers of failed email sign-ups', async () => {
      await db.query(`INSERT INTO users (email, is_verified) VALUES ('a@b.test', 0)`);
      const owner = await setUp();
      expect(await verifyToken(owner.token)).toMatchObject({ valid: true });
    });

    it('rejects names that could be an email address or a number', async () => {
      // A number would read as a user id in operator tools (recover-user and
      // friends parse with Number(): '1e0' and '0x1' are id 1, the owner).
      for (const name of [
        'me@example.com',
        'a',
        'Has Space',
        '-dash',
        'x'.repeat(33),
        '1',
        '42',
        '1e0',
        '2e1',
        '0x1',
        '0x1f',
        '0b11',
        '0o7',
        '1abc',
      ]) {
        expect(ACCOUNT_NAME_PATTERN.test(name)).toBe(false);
      }
      // And through the route (it allows 10 tries per IP).
      for (const name of ['me@example.com', '1e0', '0x1f']) {
        const res = await post('/setup/passkey/options', { code, name });
        expect(res.statusCode).toBe(400);
      }
      expect(ACCOUNT_NAME_PATTERN.test('a1')).toBe(true);
    });

    it('logs the code once at start only while setup is open', async () => {
      const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
      await announceOwnerSetup(PUBLIC_URL);
      expect(warn).toHaveBeenCalledTimes(1);
      const logged =
        /\b([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\b/.exec(
          String(warn.mock.calls[0][0]),
        )![1];
      // A new code replaces the one from before the restart.
      expect(
        (await post('/setup/passkey/options', { code, name: 'owner' })).statusCode,
      ).toBe(403);
      code = logged;
      await setUp();

      warn.mockClear();
      await announceOwnerSetup(PUBLIC_URL);
      expect(warn).not.toHaveBeenCalled();
      const info = vi.spyOn(Logger, 'info').mockImplementation(() => undefined);
      await announceOwnerSetup(PUBLIC_URL);
      expect(String(info.mock.calls.at(-1)?.[0])).toMatch(/^Owner account: ID \d+$/);
      info.mockRestore();
      warn.mockRestore();
    });

    it('kills a live code as soon as setup is found closed', async () => {
      await db.query(`INSERT INTO users (email, is_verified) VALUES ('a@b.test', 1)`);
      expect((await app.inject('/api/setup/status')).json()).toEqual({
        setupRequired: false,
      });
      expect(isSetupCodeValid(code)).toBe(false);
    });

    it('logs wrong codes as one aggregated line per window, with the count', async () => {
      const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const wrong = () =>
          post('/setup/passkey/options', { code: 'AAAA-AAAA-AAAA', name: 'owner' });
        for (let i = 0; i < 5; i++) await wrong();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toContain('(1 attempt(s)');

        vi.setSystemTime(Date.now() + FAILED_SETUP_LOG_WINDOW_MS);
        await wrong();
        expect(warn).toHaveBeenCalledTimes(2);
        // The 4 held back plus this one.
        expect(String(warn.mock.calls[1][0])).toContain('(5 attempt(s)');
      } finally {
        vi.useRealTimers();
        warn.mockRestore();
      }
    });
  });

  describe('stored owner', () => {
    it('marks the setup account as owner and promotes nobody when it is deleted', async () => {
      const owner = await setUp();
      const friend = (await redeem(await newInvite(owner), 'friend')).json<Account>();
      const owners = await db.query<{ id: number }>(
        'SELECT user_id AS id FROM install_owner',
      );
      expect(owners.rows).toEqual([{ id: owner.user.id }]);

      await db.query('DELETE FROM users WHERE id = $1', [owner.user.id]);
      expect((await asUser('POST', '/invites', friend.token)).statusCode).toBe(403);
      const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
      await announceOwnerSetup(PUBLIC_URL);
      expect(String(warn.mock.calls[0][0])).toContain('no owner');
      warn.mockRestore();
      // Setup stays closed: accounts exist.
      expect((await app.inject('/api/setup/status')).json()).toEqual({
        setupRequired: false,
      });

      expect(await setOwner(friend.user.id)).toBe(true);
      expect((await asUser('POST', '/invites', friend.token)).statusCode).toBe(201);
    });

    it("ends a demoted owner's invites when the owner moves", async () => {
      const owner = await setUp();
      const friend = (await redeem(await newInvite(owner), 'friend')).json<Account>();
      const oldInvite = await newInvite(owner);
      expect(await setOwner(friend.user.id)).toBe(true);
      expect((await db.query('SELECT id FROM invites')).rows).toHaveLength(0);
      expect(
        (await post('/invites/passkey/options', { invite: oldInvite, name: 'late' }))
          .statusCode,
      ).toBe(404);
      expect((await redeem(oldInvite, 'late')).statusCode).toBe(404);
    });

    it('refuses an invite whose creator is no longer the owner', async () => {
      const owner = await setUp();
      const friend = (await redeem(await newInvite(owner), 'friend')).json<Account>();
      const invite = await newInvite(owner);
      // An invite that survived an owner change some other way.
      await db.query('UPDATE install_owner SET user_id = $1', [friend.user.id]);
      expect(
        (await post('/invites/passkey/options', { invite, name: 'late' })).statusCode,
      ).toBe(404);
      expect((await redeem(invite, 'late')).statusCode).toBe(404);
      expect((await db.query('SELECT id FROM invites')).rows).toHaveLength(1);
    });

    it('keeps exactly one owner when the operator moves it', async () => {
      const owner = await setUp();
      const friend = (await redeem(await newInvite(owner), 'friend')).json<Account>();
      expect(await setOwner(friend.user.id)).toBe(true);
      expect((await asUser('POST', '/invites', owner.token)).statusCode).toBe(403);
      const owners = await db.query<{ id: number }>(
        'SELECT user_id AS id FROM install_owner',
      );
      expect(owners.rows).toEqual([{ id: friend.user.id }]);
      expect(await setOwner(9999)).toBe(false);
    });
  });

  describe('mode', () => {
    const config = (smtp: boolean) =>
      ({ smtp: smtp ? { host: 'smtp.test' } : undefined }) as unknown as ServerConfig;

    it('is private without SMTP while no account signs in by email', async () => {
      expect(await resolvePrivateInstall(config(false))).toBe(true);
      await db.query(`INSERT INTO users (email, is_verified) VALUES ('owner', 1)`);
      // Unverified leftovers of failed email sign-ups don't count.
      await db.query(`INSERT INTO users (email, is_verified) VALUES ('x@y.test', 0)`);
      expect(await resolvePrivateInstall(config(false))).toBe(true);
    });

    it('stays in email mode when SMTP is missing but email accounts exist', async () => {
      await db.query(`INSERT INTO users (email, is_verified) VALUES ('x@y.test', 1)`);
      const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
      expect(await resolvePrivateInstall(config(false))).toBe(false);
      expect(String(warn.mock.calls[0][0])).toContain('SMTP_HOST is not set');
      warn.mockRestore();
    });

    it('is never private with SMTP', async () => {
      expect(await resolvePrivateInstall(config(true))).toBe(false);
    });
  });

  describe('invites', () => {
    it('lets an invited person create an account, once', async () => {
      const owner = await setUp();
      const invite = await newInvite(owner);

      const options = await post('/invites/passkey/options', { invite, name: 'friend' });
      expect(options.statusCode).toBe(200);
      const joined = await redeem(invite, 'friend');
      expect(joined.statusCode).toBe(201);
      const friend = joined.json<Account>();
      expect(await verifyToken(friend.token)).toMatchObject({ valid: true });

      expect((await redeem(invite, 'second')).statusCode).toBe(404);
      expect(
        (await post('/invites/passkey/options', { invite, name: 'second' })).statusCode,
      ).toBe(404);
    });

    it('stores only a hash of the invite token and puts it in the URL fragment', async () => {
      const owner = await setUp();
      const res = await asUser('POST', '/invites', owner.token);
      const { url } = res.json<{ url: string }>();
      expect(url.startsWith(`${PUBLIC_URL}/#invite=`)).toBe(true);
      const token = new URL(url).hash.slice('#invite='.length);
      const stored = await db.query<{ token_hash: string }>(
        'SELECT token_hash FROM invites',
      );
      expect(stored.rows[0].token_hash).not.toContain(token);
      expect(stored.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('lets only the owner create, list and revoke invites', async () => {
      const owner = await setUp();
      const friend = (await redeem(await newInvite(owner), 'friend')).json<Account>();

      expect((await asUser('POST', '/invites', friend.token)).statusCode).toBe(403);
      expect((await asUser('GET', '/invites', friend.token)).statusCode).toBe(403);

      const invite = await newInvite(owner);
      const list = (await asUser('GET', '/invites', owner.token)).json<{
        invites: Array<{ id: string }>;
      }>().invites;
      expect(list).toHaveLength(1);
      expect(Object.keys(list[0]).sort()).toEqual(['createdAt', 'expiresAt', 'id']);
      expect(
        (await asUser('DELETE', `/invites/${list[0].id}`, friend.token)).statusCode,
      ).toBe(403);
      expect(
        (await asUser('DELETE', `/invites/${list[0].id}`, owner.token)).statusCode,
      ).toBe(200);
      expect((await redeem(invite, 'late')).statusCode).toBe(404);
    });

    it('refuses an expired invite', async () => {
      const owner = await setUp();
      const invite = await newInvite(owner);
      await db.query('UPDATE invites SET expires_at = $1', [Date.now() - 1]);
      expect((await redeem(invite, 'late')).statusCode).toBe(404);
      expect(INVITE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    });

    it('keeps the invite usable when the chosen name is taken', async () => {
      const owner = await setUp('owner');
      const invite = await newInvite(owner);
      expect(
        (await post('/invites/passkey/options', { invite, name: 'owner' })).statusCode,
      ).toBe(409);
      expect((await redeem(invite, 'owner')).statusCode).toBe(409);
      expect((await redeem(invite, 'friend')).statusCode).toBe(201);
    });

    it('caps the open invites per owner', async () => {
      const owner = await setUp();
      for (let i = 0; i < MAX_ACTIVE_INVITES; i++) await newInvite(owner);
      expect((await asUser('POST', '/invites', owner.token)).statusCode).toBe(409);
    });

    it('accepts an account name at passkey login here, an email only with SMTP', async () => {
      const smtpApp = Fastify();
      await smtpApp.register(apiRoutes, { prefix: '/api', requireTermsConsent: false });
      await smtpApp.ready();
      for (const url of ['/api/login/passkey/options', '/api/login/passkey/verify']) {
        const res = await smtpApp.inject({
          method: 'POST',
          url,
          payload: { email: 'friend', credential: CREDENTIAL },
        });
        expect(res.statusCode).toBe(400);
      }
      await smtpApp.close();
      const options = await post('/login/passkey/options', { email: 'friend' });
      expect(options.statusCode).toBe(200);
    });

    it('needs a valid token to manage invites', async () => {
      const forged = signAccountToken(999, 'nobody', 0);
      expect((await asUser('POST', '/invites', forged)).statusCode).toBe(401);
    });

    it('requires and records consent where legal pages exist', async () => {
      const owner = await setUp();
      const invite = await newInvite(owner);
      const consentApp = Fastify();
      await consentApp.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
      await consentApp.register(privateInstallRoutes, {
        prefix: '/api',
        publicUrl: PUBLIC_URL,
        requireTermsConsent: true,
      });
      await consentApp.ready();
      const join = (payload: object) =>
        consentApp.inject({
          method: 'POST',
          url: '/api/invites/passkey/verify',
          payload: { invite, name: 'friend', credential: CREDENTIAL, ...payload },
        });
      try {
        const refused = await join({});
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toEqual({
          error: 'You must accept the linked legal documents to register',
        });
        expect((await join({ termsAccepted: true })).statusCode).toBe(201);
        const rows = await db.query<{ terms_accepted_at: string | null }>(
          `SELECT terms_accepted_at FROM users WHERE email = 'friend'`,
        );
        expect(rows.rows[0].terms_accepted_at).not.toBeNull();
      } finally {
        await consentApp.close();
      }
    });
  });

  describe('enrollment challenges', () => {
    it('keeps owner setup and invite sign-up in separate challenge slots', async () => {
      const passkey = await import('../src/passkey');
      const owner = await setUp();
      const invite = await newInvite(owner);
      await post('/invites/passkey/options', { invite, name: 'friend' });
      await redeem(invite, 'friend');
      const flows = (calls: unknown[][]) => calls.map((call) => call[0]);
      expect(flows(vi.mocked(passkey.generateEnrollmentOptions).mock.calls)).toEqual(
        expect.arrayContaining(['owner-setup', 'invite']),
      );
      const verifyCalls = vi.mocked(passkey.verifyEnrollment).mock.calls;
      expect(verifyCalls.slice(-2).map((call) => call.slice(0, 2))).toEqual([
        ['owner-setup', 'owner'],
        ['invite', 'friend'],
      ]);
    });
  });

  describe('email flows', () => {
    it.each([
      ['/register/passkey/options', { email: 'a@b.test' }],
      ['/register/passkey/verify', { email: 'a@b.test', credential: CREDENTIAL }],
      ['/register/magic-link', { email: 'a@b.test' }],
      ['/login/magic-link', { email: 'a@b.test' }],
      ['/recover/passkey', { email: 'a@b.test' }],
      // Old emailed links must not verify an email account here.
      ['/verify-email', { token: 'old-token' }],
      ['/login/magic-link/verify', { token: 'old-token' }],
    ])('closes %s', async (url, payload) => {
      const res = await post(url, payload);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({
        error: 'This server sends no email. Ask its owner for an invite link.',
      });
      expect((await db.query('SELECT id FROM users')).rows).toHaveLength(0);
    });
  });

  it('leaves email registration open and mounts no setup routes with SMTP', async () => {
    const smtpApp = Fastify();
    await smtpApp.register(rateLimit, { max: 500, timeWindow: '15 minutes' });
    await smtpApp.register(apiRoutes, { prefix: '/api', requireTermsConsent: false });
    await smtpApp.ready();
    try {
      const options = await smtpApp.inject({
        method: 'POST',
        url: '/api/register/passkey/options',
        payload: { email: 'a@b.test' },
      });
      expect(options.statusCode).toBe(200);
      expect((await smtpApp.inject('/api/setup/status')).statusCode).toBe(404);
      expect(
        (await smtpApp.inject({ method: 'POST', url: '/api/invites' })).statusCode,
      ).toBe(404);
    } finally {
      await smtpApp.close();
    }
  });
});
