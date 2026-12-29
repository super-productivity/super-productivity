import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { PGlite } from '@electric-sql/pglite';
import * as jwt from 'jsonwebtoken';
import { fieldSyncRoutes } from '../src/field-sync/field-sync.routes';
import { canMove, refuseOldWay } from '../src/field-sync/field-move';
import { authenticate } from '../src/middleware';
import { createCapturePrisma } from './capture-pglite.helper';

const mocked = vi.hoisted(() => {
  process.env.JWT_SECRET = 'field-move-spec-secret-0123456789-abcd';
  return { prisma: {} as Record<string, unknown> };
});
vi.mock('../src/db', () => ({ prisma: mocked.prisma }));
vi.mock('../src/auth', async (importOriginal) => importOriginal());

const NEW = '20.9.0';
const OLD = '20.4.0';
const DAY = 86_400_000;
const migration = (name: string): string =>
  readFileSync(join(__dirname, `../prisma/migrations/${name}/migration.sql`), 'utf8');

describe('which accounts move to field sync (PGlite)', () => {
  let db: PGlite;
  let app: FastifyInstance;
  let userId: number;

  const call = (
    method: 'GET' | 'POST',
    path: string,
    version: string,
    payload?: object,
  ): Promise<LightMyRequestResponse> =>
    app.inject({
      method,
      url: `${path}${path.includes('?') ? '&' : '?'}appVersion=${version}`,
      headers: {
        authorization: `Bearer ${jwt.sign(
          { userId, email: 'x', tokenVersion: 0 },
          process.env.JWT_SECRET!,
        )}`,
      },
      ...(payload ? { payload } : {}),
    });
  const state = async (version = NEW, clientId = 'A'): Promise<string> =>
    (await call('GET', `/api/field-sync/move?clientId=${clientId}`, version)).json()
      .state;
  const seen = (
    clientId: string,
    version: string | null,
    daysAgo = 0,
  ): Promise<unknown> =>
    db.query(
      'INSERT INTO sync_devices (client_id, user_id, app_version, last_seen_at) VALUES ($1, $2, $3, $4)',
      [clientId, userId, version, Date.now() - daysAgo * DAY],
    );
  const blob = Buffer.from('x'.repeat(60)).toString('base64');
  const bring = (endsLogAt: number, life = 'a'.repeat(20)): Promise<number> =>
    call('POST', '/api/field-sync', NEW, {
      clientId: 'A',
      since: 0,
      rows: [['task:1', 0, blob]],
      replaces: { life, from: 0, isLast: true },
      endsLogAt,
    }).then((r) => r.statusCode);

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL UNIQUE,
        is_verified integer NOT NULL DEFAULT 1, token_version integer NOT NULL DEFAULT 0,
        storage_quota_bytes bigint NOT NULL DEFAULT 104857600,
        created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE user_sync_state (user_id integer PRIMARY KEY, last_seq integer NOT NULL DEFAULT 0);
      CREATE TABLE sync_devices (client_id text, user_id integer, app_version text,
        last_seen_at bigint, last_acked_seq integer, created_at bigint,
        PRIMARY KEY (user_id, client_id));`);
    await db.exec(migration('20261226000000_field_sync_trial'));
    await db.exec(migration('20261229000000_field_sync_move'));
    Object.assign(mocked.prisma, createCapturePrisma(db));
    app = Fastify();
    await app.register(fieldSyncRoutes, { prefix: '/api/field-sync' });
    await app.register(
      async (old) => {
        old.addHook('preHandler', authenticate);
        old.addHook('preHandler', refuseOldWay);
        old.get('/ops', async () => ({}));
        old.post('/ops', async () => ({}));
        old.post('/snapshot', async () => ({}));
      },
      { prefix: '/api/sync' },
    );
    await app.ready();
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await db.close();
  });
  beforeEach(async () => {
    vi.stubEnv('FIELD_SYNC_ENABLED', 'true');
    vi.stubEnv('FIELD_SYNC_MOVE_FROM', NEW);
    vi.stubEnv('FIELD_SYNC_MOVE_ACCOUNTS', '100%');
    vi.stubEnv('FIELD_SYNC_MOVE_ALL', '');
    const { rows } = await db.query<{ id: number }>(
      'INSERT INTO users (email) VALUES ($1) RETURNING id',
      [`u${Math.random()}`],
    );
    userId = rows[0].id;
    await db.query('INSERT INTO user_sync_state (user_id, last_seq) VALUES ($1, 7)', [
      userId,
    ]);
  });

  it('compares versions by number', () => {
    expect(canMove('20.10.0', '20.9.0')).toBe(true);
    expect(canMove('20.9.0', '20.9.0')).toBe(true);
    expect(canMove('20.8.9', '20.9.0')).toBe(false);
    expect(canMove('21.0.0-beta.1', '20.9.0')).toBe(true);
    expect(canMove('nonsense', '20.9.0')).toBe(false);
    expect(canMove(undefined, '20.9.0')).toBe(false);
  });

  it('waits for every device of the last weeks, and only for those', async () => {
    await seen('B', OLD);
    expect(await state()).toBe('wait');
    await db.query('UPDATE sync_devices SET last_seen_at = $1 WHERE user_id = $2', [
      Date.now() - 46 * DAY,
      userId,
    ]);
    expect(await state()).toBe('ready');
    await seen('C', null);
    expect(await state()).toBe('wait');
    vi.stubEnv('FIELD_SYNC_MOVE_ALL', 'true');
    expect(await state()).toBe('ready');
  });

  it('moves nobody with an old version, a share of 0, or without the switch', async () => {
    expect(await state(OLD)).toBe('wait');
    vi.stubEnv('FIELD_SYNC_MOVE_ACCOUNTS', '');
    expect(await state()).toBe('wait');
    vi.stubEnv('FIELD_SYNC_MOVE_ACCOUNTS', '100%');
    vi.stubEnv('FIELD_SYNC_MOVE_FROM', '');
    expect(await state()).toBe('wait');
  });

  it('moves one account, a share of them, or only new ones', async () => {
    const who = (names: string): Promise<string> => {
      vi.stubEnv('FIELD_SYNC_MOVE_ACCOUNTS', names);
      return state();
    };
    expect(await who(`${userId + 1}`)).toBe('wait');
    expect(await who(`${userId + 1},${userId}`)).toBe('ready');
    expect(await who(`${userId % 100}%`)).toBe('wait');
    expect(await who(`${(userId % 100) + 1}%`)).toBe('ready');
    expect(await who('nonsense')).toBe('wait');
    expect(await who('since:2020-01-01')).toBe('ready');
    expect(await who('since:2999-01-01')).toBe('wait');
  });

  it('knows which version a device has, also after the move', async () => {
    await bring(7);
    await state('20.11.0', 'B');
    await vi.waitFor(async () => {
      const { rows } = await db.query(
        'SELECT client_id, app_version FROM sync_devices WHERE user_id = $1',
        [userId],
      );
      expect(rows).toContainEqual({ client_id: 'B', app_version: '20.11.0' });
    });
  });

  it('takes the rows only from a device that has all of the old log, and only once', async () => {
    expect(await bring(6)).toBe(409);
    expect(await state()).toBe('ready');
    expect(await bring(7)).toBe(200);
    expect(await state()).toBe('moved');
    expect(await bring(7, 'b'.repeat(20))).toBe(409);
  });

  it('refuses the old way after the move, but lets a new version read', async () => {
    expect((await call('GET', '/api/sync/ops', OLD)).statusCode).toBe(200);
    await bring(7);
    const refused = await call('GET', '/api/sync/ops', OLD);
    expect(refused.statusCode).toBe(503);
    expect(refused.json().errorCode).toBe('CLIENT_UPDATE_REQUIRED');
    expect((await call('GET', '/api/sync/ops', NEW)).statusCode).toBe(200);
    expect((await call('POST', '/api/sync/ops', NEW, {})).statusCode).toBe(503);
  });

  it('refuses the old way also when no more accounts move', async () => {
    await bring(7);
    vi.stubEnv('FIELD_SYNC_MOVE_ACCOUNTS', '');
    expect((await call('POST', '/api/sync/ops', OLD, {})).statusCode).toBe(503);
    vi.stubEnv('FIELD_SYNC_MOVE_FROM', '');
    expect((await call('POST', '/api/sync/ops', OLD, {})).statusCode).toBe(503);
  });

  it('goes back: the rows stay as they are, and the old log opens again', async () => {
    await bring(7);
    await db.query('UPDATE user_sync_state SET is_going_back = true WHERE user_id = $1', [
      userId,
    ]);
    expect(await state()).toBe('back');
    const { life, mark } = (
      await call('POST', '/api/field-sync', NEW, { clientId: 'B', since: 0, rows: [] })
    ).json();
    const write = await call('POST', '/api/field-sync', NEW, {
      clientId: 'B',
      since: 1,
      life,
      mark,
      rows: [['task:2', 0, blob]],
    });
    expect(write.statusCode).toBe(409);
    // Nobody but a device that has the rows opens the log again.
    for (const version of [OLD, NEW])
      expect((await call('POST', '/api/sync/ops', version, {})).statusCode).toBe(503);
    expect((await call('POST', '/api/sync/snapshot', OLD, {})).statusCode).toBe(503);
    expect((await call('POST', '/api/sync/snapshot', NEW, {})).statusCode).toBe(200);
    await db.query('UPDATE user_sync_state SET last_seq = 8 WHERE user_id = $1', [
      userId,
    ]);
    expect(await state()).toBe('wasBrought');
    expect((await call('POST', '/api/sync/ops', OLD, {})).statusCode).toBe(200);
  });
});
