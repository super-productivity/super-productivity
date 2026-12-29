import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';

/**
 * The server's whole part in field sync: one row per entry with a version, and a write
 * that is based on an older version is refused. Contents are ciphertext.
 */

/** Rows per answer. The device asks again while there is more. */
export const FIELD_PAGE_SIZE = 1000;
/** A page also ends here, so that a few thousand long notes do not make one huge answer. */
export const FIELD_PAGE_BYTES = 4 * 1024 * 1024;
/** A device that has missed more writes than this compares everything once. */
export const FIELD_MARKS_KEPT = 1000;
/** What a row costs beside its content: owner, version, headers and two index entries. */
const ROW_OVERHEAD = 120;

export interface FieldSyncRequest {
  /** Absent on a device that has never met this account. */
  life?: string;
  since: number;
  /** `<version>:<mark>`, from the last answer. */
  mark?: string;
  /** Id, the version the change is based on, and the new content as base64. */
  rows: [id: string, base: number, blob: string][];
  /**
   * A part of what replaces all rows of the account, with `from` rows sent before. Nothing
   * changes until the last part is there; then the account begins the life named here.
   */
  replaces?: { life: string; from: number; isLast: boolean; isOnlyAsSeen?: boolean };
}

export interface FieldSyncResponse {
  life: string;
  /** What the device noted about this account is void: the news begin at the start. */
  isFromStart: boolean;
  /**
   * The versions of the rows sent. Null: refused, somebody else was faster. The last part
   * of a replacement gets those of all parts, the others none.
   */
  landed: number[] | null;
  news: [id: string, version: number, blob: string][];
  cursor: number;
  mark: string;
  more: boolean;
  /** So that a device whose clock is wrong can tell. */
  time: number;
}

export class FieldQuotaError extends Error {
  constructor(
    readonly used: number,
    readonly quota: number,
  ) {
    super('Storage quota exceeded');
  }
}

/** A replacement came with fewer rows than it says, so another one has taken its place. */
export class FieldIncompleteError extends Error {
  constructor() {
    super('Some of the rows are missing');
  }
}

/** Somebody else has written since the device that wants to replace everything last asked. */
export class FieldChangedError extends Error {
  constructor() {
    super('Another device has written meanwhile. Sync, then try again');
  }
}

const token = (): string => randomBytes(9).toString('base64url');

interface Account {
  head: bigint;
  life: string;
  bytes: bigint;
  quota: bigint;
}

/** The next device to ask starts a new life of the account. */
export const clearFieldAccount = (userId: number): Promise<void> =>
  prisma.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM field_accounts WHERE user_id = ${userId}`;
    await tx.$executeRaw`DELETE FROM field_rows WHERE user_id = ${userId}`;
    await tx.$executeRaw`DELETE FROM field_marks WHERE user_id = ${userId}`;
    await tx.$executeRaw`DELETE FROM field_next_rows WHERE user_id = ${userId}`;
  });

export const exchangeFieldRows = (
  userId: number,
  request: FieldSyncRequest,
): Promise<FieldSyncResponse> =>
  prisma.$transaction(
    async (tx) => {
      const lock = (): Promise<Account[]> => tx.$queryRaw<Account[]>`
        SELECT a.head, a.life, a.bytes, u.storage_quota_bytes AS quota
        FROM field_accounts a JOIN users u ON u.id = a.user_id
        WHERE a.user_id = ${userId} FOR UPDATE OF a`;
      let [account] = await lock();
      if (!account) {
        await tx.$executeRaw`
          INSERT INTO field_accounts (user_id, life) VALUES (${userId}, ${token()})
          ON CONFLICT (user_id) DO NOTHING`;
        [account] = await lock();
      }
      const head = Number(account.head);
      let { life } = account;
      let bytes = Number(account.bytes);
      let next = head;
      let landed: number[] | null = null;

      // A server restored from a backup reuses versions, but it cannot know the mark.
      const [markVersion, mark] = request.mark?.split(':') ?? [];
      const isKnown =
        request.life === life &&
        request.since <= head &&
        (!mark ||
          (
            await tx.$queryRaw<unknown[]>`
              SELECT 1 FROM field_marks WHERE user_id = ${userId}
              AND version = ${BigInt(markVersion)} AND mark = ${mark}`
          ).length > 0);
      const since = isKnown ? request.since : 0;

      const ids = request.rows.map(([id]) => id);
      const write = async (): Promise<void> => {
        const old = ids.length
          ? await tx.$queryRaw<{ id: string; size: number }[]>`
              SELECT id, octet_length(blob) AS size FROM field_rows
              WHERE user_id = ${userId} AND id = ANY(${ids})`
          : [];
        const blobs = request.rows.map(([, , blob]) => blob);
        const added = request.rows.reduce(
          (sum, [, , blob]) => sum + Math.floor((blob.length * 3) / 4) + ROW_OVERHEAD,
          0,
        );
        const freed = old.reduce((sum, { size }) => sum + size + ROW_OVERHEAD, 0);
        const quota = Number(account.quota);
        if (added > freed && bytes + added - freed > quota)
          throw new FieldQuotaError(bytes, quota);
        bytes += added - freed;
        landed = ids.map(() => ++next);
        if (!ids.length) return;
        await tx.$executeRaw`
          INSERT INTO field_rows (user_id, id, version, blob)
          SELECT ${userId}, r.id, r.version, decode(r.blob, 'base64')
          FROM unnest(${ids}::text[], ${landed}::bigint[], ${blobs}::text[])
            AS r(id, version, blob)
          ON CONFLICT (user_id, id)
          DO UPDATE SET version = EXCLUDED.version, blob = EXCLUDED.blob`;
      };

      const { replaces } = request;
      // The same again after a lost answer: then it is one who starts from the beginning.
      if (replaces && replaces.life !== life) {
        const blobs = request.rows.map(([, , blob]) => blob);
        const places = ids.map((_, i) => replaces.from + i);
        await tx.$executeRaw`
          DELETE FROM field_next_rows WHERE user_id = ${userId} AND life <> ${replaces.life}`;
        await tx.$executeRaw`
          INSERT INTO field_next_rows (user_id, id, life, place, blob)
          SELECT ${userId}, r.id, ${replaces.life}, r.place, decode(r.blob, 'base64')
          FROM unnest(${ids}::text[], ${places}::int[], ${blobs}::text[])
            AS r(id, place, blob)
          ON CONFLICT (user_id, id)
          DO UPDATE SET place = EXCLUDED.place, blob = EXCLUDED.blob`;
        const [{ count, size }] = await tx.$queryRaw<{ count: bigint; size: bigint }[]>`
          SELECT count(*) AS count, coalesce(sum(octet_length(blob)), 0)::bigint AS size
          FROM field_next_rows WHERE user_id = ${userId}`;
        const total = Number(count);
        const nextBytes = Number(size) + total * ROW_OVERHEAD;
        if (nextBytes > Number(account.quota))
          throw new FieldQuotaError(bytes, Number(account.quota));
        landed = [];
        if (!replaces.isLast)
          return {
            life,
            isFromStart: false,
            landed,
            news: [],
            cursor: request.since,
            mark: request.mark ?? '',
            more: false,
            time: Date.now(),
          };
        if (total !== replaces.from + ids.length) throw new FieldIncompleteError();
        if (replaces.isOnlyAsSeen && !(isKnown && request.since === head))
          throw new FieldChangedError();
        await tx.$executeRaw`DELETE FROM field_rows WHERE user_id = ${userId}`;
        await tx.$executeRaw`DELETE FROM field_marks WHERE user_id = ${userId}`;
        await tx.$executeRaw`
          INSERT INTO field_rows (user_id, id, version, blob)
          SELECT user_id, id, ${BigInt(head)} + 1 + place, blob
          FROM field_next_rows WHERE user_id = ${userId}`;
        await tx.$executeRaw`DELETE FROM field_next_rows WHERE user_id = ${userId}`;
        ({ life } = replaces);
        bytes = nextBytes;
        landed = Array.from({ length: total }, () => ++next);
      } else if (ids.length && isKnown && !replaces) {
        const current = new Map(
          (
            await tx.$queryRaw<{ id: string; version: bigint }[]>`
              SELECT id, version FROM field_rows
              WHERE user_id = ${userId} AND id = ANY(${ids})`
          ).map((row) => [row.id, Number(row.version)]),
        );
        if (request.rows.every(([id, base]) => (current.get(id) ?? 0) === base))
          await write();
      }

      // The device has what it just sent, so the news end where the account was before.
      const found =
        replaces && landed
          ? []
          : await tx.$queryRaw<{ id: string; version: bigint; blob: string }[]>`
            SELECT id, version, translate(encode(blob, 'base64'), E'\n', '') AS blob
            FROM field_rows
            WHERE user_id = ${userId} AND version > ${BigInt(since)}
              AND version <= ${BigInt(head)}
            ORDER BY version LIMIT ${FIELD_PAGE_SIZE + 1}`;
      let size = 0;
      let count = 0;
      while (
        count < found.length &&
        count < FIELD_PAGE_SIZE &&
        (count === 0 || size + found[count].blob.length <= FIELD_PAGE_BYTES)
      )
        size += found[count++].blob.length;
      const more = count < found.length;
      const news = found.slice(0, count);

      let markNow: string;
      if (landed) {
        const fresh = token();
        await tx.$executeRaw`
          UPDATE field_accounts SET head = ${BigInt(next)}, life = ${life},
            bytes = ${BigInt(bytes)} WHERE user_id = ${userId}`;
        await tx.$executeRaw`
          INSERT INTO field_marks (user_id, version, mark)
          VALUES (${userId}, ${BigInt(next)}, ${fresh})
          ON CONFLICT (user_id, version) DO UPDATE SET mark = EXCLUDED.mark`;
        if (Math.random() < 0.02) {
          // Left by a replacement that never got to its end.
          await tx.$executeRaw`
            DELETE FROM field_next_rows
            WHERE user_id = ${userId} AND created_at < now() - interval '1 day'`;
          await tx.$executeRaw`
            DELETE FROM field_marks WHERE user_id = ${userId} AND version < (
              SELECT min(version) FROM (
                SELECT version FROM field_marks WHERE user_id = ${userId}
                ORDER BY version DESC LIMIT ${FIELD_MARKS_KEPT}
              ) AS newest)`;
        }
        markNow = `${next}:${fresh}`;
      } else {
        const [row] = await tx.$queryRaw<{ version: bigint; mark: string }[]>`
          SELECT version, mark FROM field_marks WHERE user_id = ${userId}
          ORDER BY version DESC LIMIT 1`;
        markNow = row ? `${row.version}:${row.mark}` : '';
      }
      return {
        life,
        isFromStart: !isKnown,
        landed,
        news: news.map(({ id, version, blob }) => [id, Number(version), blob]),
        cursor: more ? Number(news[news.length - 1].version) : next,
        mark: markNow,
        more,
        time: Date.now(),
      };
    },
    { timeout: 30_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
