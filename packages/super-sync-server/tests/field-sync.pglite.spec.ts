import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { PGlite } from '@electric-sql/pglite';
import * as jwt from 'jsonwebtoken';
import {
  clearFieldRowsWithAccount,
  FIELD_MAX_ROWS,
  fieldSyncRoutes,
} from '../src/field-sync/field-sync.routes';
import type {
  FieldSyncRequest,
  FieldSyncResponse,
} from '../src/field-sync/field-sync.store';
import { getWsConnectionService } from '../src/sync/services/websocket-connection.service';
import { createCapturePrisma } from './capture-pglite.helper';

const mocked = vi.hoisted(() => {
  process.env.JWT_SECRET = 'field-sync-spec-secret-0123456789-abc';
  return { prisma: {} as Record<string, unknown> };
});
vi.mock('../src/db', () => ({ prisma: mocked.prisma }));
vi.mock('../src/auth', async (importOriginal) => importOriginal());

const blob = (text: string): string =>
  Buffer.from(text.padEnd(60, '.')).toString('base64');

type AccountRow = { user_id: number; head: number; life: string; bytes: number };

describe('field sync (PGlite)', () => {
  let db: PGlite;
  let app: FastifyInstance;
  let userId: number;

  const post = (body: object, user = userId): Promise<LightMyRequestResponse> =>
    app.inject({
      method: 'POST',
      url: '/api/field-sync',
      headers: {
        authorization: `Bearer ${jwt.sign(
          { userId: user, email: 'x', tokenVersion: 0 },
          process.env.JWT_SECRET!,
        )}`,
      },
      payload: { clientId: 'A', ...body },
    });
  const ask = async (
    request: Partial<FieldSyncRequest>,
    user = userId,
  ): Promise<FieldSyncResponse> => {
    const res = await post({ since: 0, rows: [], ...request }, user);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  /** What a device sends next, given the last answer. */
  const after = (r: FieldSyncResponse): Partial<FieldSyncRequest> => ({
    life: r.life,
    since: r.cursor,
    ...(r.mark ? { mark: r.mark } : {}),
  });
  const addUser = async (): Promise<number> => {
    const { rows } = await db.query<{ id: number }>(
      'INSERT INTO users (email) VALUES ($1) RETURNING id',
      [`u${Math.random()}`],
    );
    return rows[0].id;
  };

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TABLE users (
      id serial PRIMARY KEY,
      email text NOT NULL UNIQUE,
      is_verified integer NOT NULL DEFAULT 1,
      token_version integer NOT NULL DEFAULT 0,
      storage_quota_bytes bigint NOT NULL DEFAULT 104857600
    );`);
    await db.exec(
      readFileSync(
        join(
          __dirname,
          '../prisma/migrations/20261226000000_field_sync_trial/migration.sql',
        ),
        'utf8',
      ),
    );
    Object.assign(mocked.prisma, createCapturePrisma(db));
    app = Fastify();
    await app.register(fieldSyncRoutes, { prefix: '/api/field-sync' });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  beforeEach(async () => {
    userId = await addUser();
  });

  it('refuses a request without a token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/field-sync',
      payload: { clientId: 'A', since: 0, rows: [] },
    });
    expect(res.statusCode).toBe(401);
  });

  it('hands the rows of one device to another and tells it by WebSocket', async () => {
    const notify = vi.spyOn(getWsConnectionService(), 'notifyNewOps');
    const a = await ask({});
    expect(a.isFromStart).toBe(true);
    const pushed = await ask({ ...after(a), rows: [['task:1', 0, blob('one')]] });
    expect(pushed.landed).toEqual([1]);
    expect(pushed.news).toEqual([]);
    expect(notify).toHaveBeenCalledWith(userId, 'A', 1);
    const b = await ask({});
    expect(b.news).toEqual([['task:1', 1, blob('one')]]);
    expect((await ask(after(b))).news).toEqual([]);
  });

  it('keeps accounts apart', async () => {
    const a = await ask({});
    await ask({ ...after(a), rows: [['task:1', 0, blob('mine')]] });
    expect((await ask({ life: a.life }, await addUser())).news).toEqual([]);
  });

  it('refuses all rows if one is based on an older version, and sends the newer', async () => {
    const start = await ask({});
    const a = await ask({ ...after(start), rows: [['task:1', 0, blob('A')]] });
    const b = await ask({
      ...after(start),
      rows: [
        ['task:1', 0, blob('B')],
        ['task:2', 0, blob('B')],
      ],
    });
    expect(b.landed).toBeNull();
    expect(b.news).toEqual([['task:1', 1, blob('A')]]);
    const again = await ask({
      ...after(b),
      rows: [
        ['task:1', 1, blob('AB')],
        ['task:2', 0, blob('B')],
      ],
    });
    expect(again.landed).toEqual([2, 3]);
    expect((await ask(after(a))).news.map(([id]) => id)).toEqual(['task:1', 'task:2']);
  });

  it('takes nothing from a device that never met the account', async () => {
    const res = await ask({ rows: [['task:1', 0, blob('x')]] });
    expect(res.landed).toBeNull();
    expect((await ask({})).news).toEqual([]);
  });

  it('starts from the beginning after the server was restored from a backup', async () => {
    const start = await ask({});
    const a1 = await ask({ ...after(start), rows: [['task:1', 0, blob('old')]] });
    // The backup: a restored server is the same as another account that is at this point.
    const restored = await addUser();
    const [account] = (
      await db.query<AccountRow>('SELECT * FROM field_accounts WHERE user_id = $1', [
        userId,
      ])
    ).rows;
    await db.query(
      'INSERT INTO field_accounts (user_id, head, life, bytes) VALUES ($1, $2, $3, $4)',
      [restored, account.head, account.life, account.bytes],
    );
    await db.query(
      `INSERT INTO field_rows (user_id, id, version, blob)
       SELECT $1, id, version, blob FROM field_rows WHERE user_id = $2`,
      [restored, userId],
    );
    await db.query(
      `INSERT INTO field_marks (user_id, version, mark)
       SELECT $1, version, mark FROM field_marks WHERE user_id = $2`,
      [restored, userId],
    );
    const a2 = await ask({ ...after(a1), rows: [['task:2', 0, blob('lost')]] });

    // Another device writes first, so that the version alone would look right.
    const b = await ask({}, restored);
    await ask({ ...after(b), rows: [['task:3', 0, blob('new')]] }, restored);
    const back = await ask(
      { ...after(a2), rows: [['task:2', 2, blob('lost')]] },
      restored,
    );
    expect(back.isFromStart).toBe(true);
    expect(back.landed).toBeNull();
    expect(back.news.map(([id]) => id)).toEqual(['task:1', 'task:3']);
    // A device that saw nothing after the backup just goes on.
    const old = await ask(after(a1), restored);
    expect(old.isFromStart).toBe(false);
    expect(old.news.map(([id]) => id)).toEqual(['task:3']);
  });

  it('replaces everything and lets nobody add to the old rows', async () => {
    const start = await ask({});
    const a = await ask({ ...after(start), rows: [['task:1', 0, blob('old key')]] });
    const replaced = await ask({
      ...after(a),
      replaces: { life: 'the-next-life-of-it', from: 0, isLast: true },
      rows: [['task:1', 0, blob('new key')]],
    });
    expect(replaced.life).not.toBe(a.life);
    const late = await ask({ ...after(a), rows: [['task:1', 1, blob('old key 2')]] });
    expect(late.landed).toBeNull();
    expect(late.isFromStart).toBe(true);
    expect(late.news).toEqual([['task:1', 2, blob('new key')]]);
  });

  it('replaces an account only as the device last saw it, if it asks for that', async () => {
    const empty = await ask({});
    const replaces = (n: number): Partial<FieldSyncRequest> => ({
      replaces: { life: `the-next-life-no-${n}-of-it`, from: 0, isLast: true },
      rows: [[`task:${n}`, 0, blob('new')]],
    });
    const seen = (n: number): Partial<FieldSyncRequest> => ({
      ...replaces(n),
      replaces: { ...replaces(n).replaces!, isOnlyAsSeen: true },
    });
    const refused = async (body: Partial<FieldSyncRequest>): Promise<boolean> =>
      (await post({ since: 0, rows: [], ...body })).statusCode === 409;
    // The other device was faster, first with a replacement of its own, then with a change.
    const a = await ask({ ...after(empty), ...seen(1) });
    expect(a.landed).toEqual([1]);
    expect(await refused({ ...after(empty), ...seen(2) })).toBe(true);
    const now = await ask({});
    expect(now.news.map(([id]) => id)).toEqual(['task:1']);
    await ask({ ...after(now), rows: [['task:x', 0, blob('x')]] });
    expect(await refused({ ...after(now), ...seen(3) })).toBe(true);
    // It has seen all of it, or somebody wants it whatever is there.
    expect((await ask({ ...after(await ask({})), ...seen(4) })).landed).toHaveLength(1);
    expect((await ask({ ...after(empty), ...replaces(5) })).landed).toHaveLength(1);
  });

  describe('a replacement in several parts', () => {
    const part = (
      from: number,
      isLast: boolean,
      life = 'the-next-life-of-it',
    ): Partial<FieldSyncRequest> => ({
      replaces: { life, from, isLast },
      rows: [[`task:new${from}`, 0, blob('new')]],
    });
    let old: FieldSyncResponse;
    beforeEach(async () => {
      old = await ask({
        ...after(await ask({})),
        rows: [['task:1', 0, blob('old')]],
      });
    });

    it('leaves the account as it was until the last part is there', async () => {
      const notify = vi.spyOn(getWsConnectionService(), 'notifyNewOps');
      notify.mockClear();
      const first = await ask({ ...after(old), ...part(0, false) });
      expect(first.landed).toEqual([]);
      expect(notify).not.toHaveBeenCalled();
      const between = await ask({
        ...after(old),
        rows: [['task:2', 0, blob('meanwhile')]],
      });
      expect(between.life).toBe(old.life);
      expect(between.landed).toEqual([2]);
      expect((await ask({})).news.map(([id]) => id)).toEqual(['task:1', 'task:2']);

      const last = await ask({ ...after(old), ...part(1, true) });
      expect(last.landed).toEqual([3, 4]);
      expect(last.life).not.toBe(old.life);
      const fresh = await ask({});
      expect(fresh.news.map(([id, v]) => [id, v])).toEqual([
        ['task:new0', 3],
        ['task:new1', 4],
      ]);
      const [{ count }] = (
        await db.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM field_next_rows WHERE user_id = $1',
          [userId],
        )
      ).rows;
      expect(count).toBe(0);
    });

    it('takes the last part twice, if the answer to it was lost', async () => {
      await ask({ ...after(old), ...part(0, false) });
      await ask({ ...after(old), ...part(1, true) });
      const again = await ask({ ...after(old), ...part(1, true) });
      expect(again.landed).toBeNull();
      expect(again.isFromStart).toBe(true);
      expect(again.news.length).toBe(2);
    });

    it('is refused if another device has begun one meanwhile', async () => {
      await ask({ ...after(old), ...part(0, false) });
      await ask({ ...after(old), ...part(0, false, 'the-life-of-another') });
      const res = await post({ since: 0, ...after(old), ...part(1, true) });
      expect(res.statusCode).toBe(409);
      expect((await ask({})).news.map(([id]) => id)).toEqual(['task:1']);
    });
  });

  it('forgets the rows when the account deletes all its data', async () => {
    const start = await ask({});
    const a = await ask({ ...after(start), rows: [['task:1', 0, blob('a')]] });
    const server = Fastify();
    server.addHook('preHandler', async (req) => {
      Object.assign(req, { user: { userId } });
    });
    server.addHook('onSend', clearFieldRowsWithAccount);
    server.delete('/api/sync/data', async () => ({ success: true }));
    server.delete('/api/sync/other', async () => ({ success: true }));
    await server.inject({ method: 'DELETE', url: '/api/sync/other' });
    expect((await ask({})).news.length).toBe(1);
    await server.inject({ method: 'DELETE', url: '/api/sync/data' });
    const next = await ask(after(a));
    expect(next.news).toEqual([]);
    expect(next.isFromStart).toBe(true);
    expect(next.life).not.toBe(a.life);
  });

  it('sends long answers in pages that lose nothing', async () => {
    let at = await ask({});
    for (let n = 0; n < 3; n++)
      at = await ask({
        ...after(at),
        rows: Array.from({ length: FIELD_MAX_ROWS }, (_, i): [string, number, string] => [
          `task:${n}-${i}`,
          0,
          blob('x'),
        ]),
      });
    const seen = new Set<string>();
    let from = await ask({});
    for (;;) {
      from.news.forEach(([id]) => seen.add(id));
      if (!from.more) break;
      from = await ask(after(from));
    }
    expect(seen.size).toBe(3 * FIELD_MAX_ROWS);
  });

  it('refuses what does not fit any more, but still lets rows get smaller', async () => {
    const start = await ask({});
    const a = await ask({
      ...after(start),
      rows: [['task:1', 0, blob('x'.repeat(900))]],
    });
    await db.query('UPDATE users SET storage_quota_bytes = 1000 WHERE id = $1', [userId]);
    const more = await post({ ...after(a), rows: [['task:2', 0, blob('y')]] });
    expect(more.statusCode).toBe(413);
    expect(more.json().errorCode).toBe('STORAGE_QUOTA_EXCEEDED');
    const less = await ask({ ...after(a), rows: [['task:1', 1, blob('x')]] });
    expect(less.landed).toEqual([2]);
  });

  it('refuses text that is not encrypted, and the same row twice', async () => {
    const start = await ask({});
    const plain = Buffer.from('{"a":1}').toString('base64');
    const isRefused = await post({ ...after(start), rows: [['task:1', 0, plain]] });
    expect(isRefused.statusCode).toBe(400);
    const twice = await post({
      ...after(start),
      rows: [
        ['task:1', 0, blob('a')],
        ['task:1', 0, blob('b')],
      ],
    });
    expect(twice.statusCode).toBe(400);
  });
});
