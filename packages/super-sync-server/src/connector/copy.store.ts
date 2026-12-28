import { Prisma } from '@prisma/client';
import { prisma } from '../db';

/**
 * Raw SQL for the locked copy, the requests and their results. Everything of one account runs
 * behind the lock on its row in `assistant_copies`, so a call always sees one state: the requests
 * that an app has carried out disappear in the moment in which the copy has them in it.
 */

export type Tx = Prisma.TransactionClient;

export const MAX_LATER_PARTS = 100;
export const MAX_COPY_CHARS = 12 * 1024 * 1024;
export const MAX_WAITING = 500;
export const MAX_WAITING_CHARS = 5 * 1024 * 1024;
const LEASE_MS = 2 * 60 * 1000;
const CLAIM_SIZE = 50;
/** How long the same call counts as sent again, and its request is kept for that. */
export const REPEAT_MS = 2 * 60 * 1000;
const MAX_IDS = 1000;

export interface CopyRow {
  key_id: string;
  base: string | null;
  parts: number;
  seq: number;
  included: string[];
  awaited: string[];
  copied_at: bigint | null;
  prints: string;
  lease_device_id: string | null;
  lease_until: bigint | null;
}

export interface RequestRow {
  id: string;
  grant_id: string;
  locked: string;
  call_print: string;
  created_at: bigint;
  taken: number;
  device_id: string | null;
  result: string | null;
  is_heard: boolean;
}

/** Runs behind the account's lock. `null`: the account has no copy. */
export const withCopy = <T>(
  userId: number,
  work: (tx: Tx, row: CopyRow) => Promise<T>,
): Promise<T | null> =>
  prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<CopyRow[]>`
        SELECT * FROM assistant_copies WHERE user_id = ${userId} FOR UPDATE`;
      return rows[0] ? work(tx, rows[0]) : null;
    },
    { maxWait: 10_000, timeout: 20_000 },
  );

const latestSeqOf = async (tx: Tx, userId: number): Promise<number> => {
  const rows = await tx.$queryRaw<{ last_seq: number }[]>`
    SELECT last_seq FROM user_sync_state WHERE user_id = ${userId}`;
  return rows[0]?.last_seq ?? 0;
};

/** Which of these operations the account hasn't got yet. */
const missingOps = async (tx: Tx, userId: number, ids: string[]): Promise<string[]> => {
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM operations WHERE user_id = ${userId} AND id = ANY(${ids})`;
  const there = new Set(rows.map((r) => r.id));
  return ids.filter((id) => !there.has(id));
};

/** Has somebody changed something that the copy doesn't have? */
export const isCopyBehind = async (
  tx: Tx,
  userId: number,
  row: CopyRow,
): Promise<boolean> => {
  if ((await latestSeqOf(tx, userId)) < row.seq) return true;
  const newer = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM operations WHERE user_id = ${userId} AND server_seq > ${row.seq}
      AND NOT (id = ANY(${row.included})) LIMIT 1`;
  return newer.length > 0 || (await missingOps(tx, userId, row.awaited)).length > 0;
};

/** Makes room for the copy. With another key than before, what is there can't be opened any more. */
export const prepareCopy = async (
  tx: Tx,
  userId: number,
  keyId: string,
  now: number,
): Promise<boolean> => {
  const rows = await tx.$queryRaw<{ key_id: string }[]>`
    SELECT key_id FROM assistant_copies WHERE user_id = ${userId} FOR UPDATE`;
  if (rows[0]?.key_id === keyId) return true;
  // Another device has made a key that is in use: this one has to sync first.
  if (rows[0] && (await hasReaders(tx, userId, now))) return false;
  await deleteCopy(tx, userId);
  await tx.$executeRaw`
    INSERT INTO assistant_copies (user_id, key_id) VALUES (${userId}, ${keyId})`;
  return true;
};

export const deleteCopy = async (tx: Tx, userId: number): Promise<void> => {
  await tx.$executeRaw`DELETE FROM assistant_copies WHERE user_id = ${userId}`;
  await tx.$executeRaw`DELETE FROM assistant_copy_parts WHERE user_id = ${userId}`;
  await tx.$executeRaw`DELETE FROM assistant_requests WHERE user_id = ${userId}`;
};

const hasReaders = async (tx: Tx, userId: number, now: number): Promise<boolean> => {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM capture_grants WHERE user_id = ${userId} AND access IS NOT NULL
      AND revoked_at IS NULL AND COALESCE(refresh_expires_at, expires_at) > ${BigInt(now)}
    UNION ALL
    SELECT 1 FROM capture_connect_codes WHERE user_id = ${userId} AND access IS NOT NULL
      AND expires_at > ${BigInt(now)}
    UNION ALL
    SELECT 1 FROM capture_auth WHERE user_id = ${userId} AND access IS NOT NULL
      AND expires_at > ${BigInt(now)}
    LIMIT 1`;
  return rows.length > 0;
};

/** Without anybody who may read, there is no copy. What was asked for still gets done. */
export const dropUnreadCopies = async (now: number): Promise<number> =>
  prisma.$executeRaw`
    DELETE FROM assistant_copy_parts p WHERE NOT EXISTS (
      SELECT 1 FROM capture_grants g WHERE g.user_id = p.user_id AND g.access IS NOT NULL
        AND g.revoked_at IS NULL AND COALESCE(g.refresh_expires_at, g.expires_at) > ${BigInt(now)})
    AND NOT EXISTS (SELECT 1 FROM capture_connect_codes c WHERE c.user_id = p.user_id
        AND c.access IS NOT NULL AND c.expires_at > ${BigInt(now)})
    AND NOT EXISTS (SELECT 1 FROM capture_auth a WHERE a.user_id = p.user_id
        AND a.access IS NOT NULL AND a.expires_at > ${BigInt(now)})`;

export const deleteOldRequests = async (cutoff: number): Promise<number> =>
  prisma.$executeRaw`DELETE FROM assistant_requests WHERE created_at < ${BigInt(cutoff)}`;

export interface CopyUpload {
  keyId: string;
  deviceId: string;
  /** Id of the full copy, and which later part of it this is. 0: the full copy itself. */
  base: string;
  part: number;
  seq: number;
  included: string[];
  live: string;
  archives: Record<string, string>;
  prints: Record<string, string>;
  done: { id: string; locked: string }[];
}
export type CopyRefusal =
  | 'no_copy_wanted'
  | 'key_mismatch'
  | 'older'
  | 'send_full'
  | 'send_archives'
  | 'too_large'
  | 'not_leased';

/** The results and the copy that has them in it come together, or not at all. */
export const saveCopy = async (
  userId: number,
  upload: CopyUpload,
  now: number = Date.now(),
): Promise<CopyRefusal | 'saved'> =>
  (await withCopy(userId, async (tx, row): Promise<CopyRefusal | 'saved'> => {
    if (row.key_id !== upload.keyId) return 'key_mismatch';
    if (!(await hasReaders(tx, userId, now)) && !upload.done.length) {
      await tx.$executeRaw`DELETE FROM assistant_copy_parts WHERE user_id = ${userId}`;
      await tx.$executeRaw`UPDATE assistant_copies SET base = NULL WHERE user_id = ${userId}`;
      return 'no_copy_wanted';
    }
    // Somebody took over because this device was silent for too long. Its work is told by
    // the one that has it now.
    if (upload.done.length && row.lease_device_id !== upload.deviceId)
      return 'not_leased';
    const latest = await latestSeqOf(tx, userId);
    if (upload.seq > latest) return 'older';
    // A lower number than before is only right when the account's data was started anew.
    if (row.base && upload.seq < row.seq && row.seq <= latest) return 'older';
    const isFull = upload.part === 0;
    if (!isFull && (row.base !== upload.base || row.parts + 1 !== upload.part))
      return 'send_full';
    if (!isFull && upload.part > MAX_LATER_PARTS) return 'send_full';
    const prints = JSON.parse(row.prints) as Record<string, string>;
    for (const [name, print] of Object.entries(upload.prints))
      if (!upload.archives[name] && (!row.base || prints[name] !== print))
        return 'send_archives';
    const size =
      upload.live.length +
      Object.values(upload.archives).reduce((n, a) => n + a.length, 0);
    if (size > MAX_COPY_CHARS) return 'too_large';

    const awaited = await missingOps(
      tx,
      userId,
      [...row.awaited, ...row.included].filter((id) => !upload.included.includes(id)),
    );
    if (isFull)
      await tx.$executeRaw`
        DELETE FROM assistant_copy_parts WHERE user_id = ${userId} AND name LIKE 'live%'`;
    const parts = { [`live${upload.part}`]: upload.live, ...upload.archives };
    for (const [name, locked] of Object.entries(parts))
      await tx.$executeRaw`
        INSERT INTO assistant_copy_parts (user_id, name, locked)
        VALUES (${userId}, ${name}, ${locked})
        ON CONFLICT (user_id, name) DO UPDATE SET locked = EXCLUDED.locked`;
    for (const { id, locked } of upload.done)
      await tx.$executeRaw`
        UPDATE assistant_requests SET result = ${locked}, done_at = ${BigInt(now)}
        WHERE id = ${id} AND user_id = ${userId} AND result IS NULL`;
    await tx.$executeRaw`
      UPDATE assistant_copies SET base = ${upload.base}, parts = ${upload.part},
        seq = ${upload.seq}, included = ${upload.included.slice(0, MAX_IDS)},
        awaited = ${awaited.slice(-MAX_IDS)}, copied_at = ${BigInt(now)},
        prints = ${JSON.stringify(upload.prints)}
      WHERE user_id = ${userId}`;
    if (upload.done.length)
      await tx.$executeRaw`
        UPDATE assistant_copies SET lease_device_id = NULL, lease_until = NULL
        WHERE user_id = ${userId}`;
    return 'saved';
  })) ?? 'no_copy_wanted';

export interface ClaimedRequest {
  id: string;
  locked: string;
  /** A device had it before, and nobody knows how far it got. */
  isAgain: boolean;
  /** It was another one, which may still send what it did. */
  isElsewhere: boolean;
}

/** All that is waiting goes to one device, so that the order stays and nobody does it twice. */
export const claimRequests = async (
  userId: number,
  deviceId: string,
  keyId: string,
  now: number = Date.now(),
): Promise<{
  requests: ClaimedRequest[];
  leaseMs: number;
  isBehind: boolean;
  isWanted: boolean;
} | null> =>
  withCopy(userId, async (tx, row) => {
    const isWanted = await hasReaders(tx, userId, now);
    const none = {
      requests: [],
      leaseMs: 0,
      isWanted,
      isBehind: isWanted && (!row.base || (await isCopyBehind(tx, userId, row))),
    };
    if (row.key_id !== keyId) return { ...none, isWanted: false };
    const isTaken =
      row.lease_device_id !== null &&
      row.lease_device_id !== deviceId &&
      Number(row.lease_until) > now;
    if (isTaken) return none;
    const rows = await tx.$queryRaw<RequestRow[]>`
      SELECT * FROM assistant_requests WHERE user_id = ${userId} AND result IS NULL
      ORDER BY position LIMIT ${CLAIM_SIZE}`;
    if (!rows.length) return none;
    await tx.$executeRaw`
      UPDATE assistant_requests SET taken = taken + 1, device_id = ${deviceId}
      WHERE user_id = ${userId} AND id = ANY(${rows.map((r) => r.id)})`;
    await tx.$executeRaw`
      UPDATE assistant_copies SET lease_device_id = ${deviceId},
        lease_until = ${BigInt(now + LEASE_MS)} WHERE user_id = ${userId}`;
    return {
      ...none,
      leaseMs: LEASE_MS,
      requests: rows.map((r) => ({
        id: r.id,
        locked: r.locked,
        isAgain: r.taken > 0,
        isElsewhere: r.taken > 0 && r.device_id !== deviceId,
      })),
    };
  });

/** The live copy with its later parts, and the archives if they are needed. */
export const loadParts = async (
  tx: Tx,
  userId: number,
  withArchives: boolean,
): Promise<Map<string, string>> => {
  const rows = withArchives
    ? await tx.$queryRaw<{ name: string; locked: string }[]>`
        SELECT name, locked FROM assistant_copy_parts WHERE user_id = ${userId}`
    : await tx.$queryRaw<{ name: string; locked: string }[]>`
        SELECT name, locked FROM assistant_copy_parts
        WHERE user_id = ${userId} AND name LIKE 'live%'`;
  return new Map(rows.map((r) => [r.name, r.locked]));
};

export const loadRequests = (tx: Tx, userId: number): Promise<RequestRow[]> =>
  tx.$queryRaw<RequestRow[]>`
    SELECT * FROM assistant_requests WHERE user_id = ${userId} ORDER BY position`;

export const addRequest = async (
  tx: Tx,
  userId: number,
  grantId: string,
  request: { id: string; locked: string; callPrint: string },
  now: number,
): Promise<void> => {
  await tx.$executeRaw`
    INSERT INTO assistant_requests (id, user_id, grant_id, locked, call_print, created_at)
    VALUES (${request.id}, ${userId}, ${grantId}, ${request.locked}, ${request.callPrint},
      ${BigInt(now)})`;
};

/** What nobody has begun can be taken back. */
export const cancelRequests = async (
  tx: Tx,
  userId: number,
  ids: string[],
): Promise<string[]> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    DELETE FROM assistant_requests WHERE user_id = ${userId} AND id = ANY(${ids})
      AND taken = 0 AND result IS NULL RETURNING id`;
  return rows.map((r) => r.id);
};

/** Only once an answer has gone out: an outcome that never arrived has to be told again. */
export const markHeard = async (
  userId: number,
  ids: string[],
  now: number = Date.now(),
): Promise<void> => {
  if (ids.length)
    await prisma.$executeRaw`
      UPDATE assistant_requests SET is_heard = true
      WHERE user_id = ${userId} AND id = ANY(${ids})`;
  await prisma.$executeRaw`
    DELETE FROM assistant_requests WHERE user_id = ${userId} AND is_heard
      AND done_at < ${BigInt(now - REPEAT_MS)} AND created_at < ${BigInt(now - REPEAT_MS)}`;
};
