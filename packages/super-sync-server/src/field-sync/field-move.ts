import { FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { getAuthUser } from '../middleware';
import { SYNC_ERROR_CODES } from '../sync/sync.types';

/**
 * Which accounts move from the log of operations to the rows of field sync, and what the
 * old way answers once one has. Nobody moves unless FIELD_SYNC_MOVE_FROM is set.
 */

/** A device that was not seen for longer does not hold its account back. */
const DEVICE_WINDOW_MS = 45 * 24 * 60 * 60 * 1000;

/**
 * `back`: this account goes back to the old log, which has nothing newer yet. The first
 * device brings what the rows say. `wasBrought`: one has, and the others take it.
 */
export type MoveState = 'wait' | 'ready' | 'moved' | 'back' | 'wasBrought';

/** The first app version that can move, such as `20.9.0`. Unset: nobody moves. */
const moveFrom = (): string | undefined => process.env.FIELD_SYNC_MOVE_FROM || undefined;
/**
 * Who may move: any of numbers of accounts, a share of them, and those that were created on
 * a day or later, such as `12,57,10%,since:2027-02-01`. Unset: nobody. Who has moved, stays.
 */
const mayMove = async (userId: number): Promise<boolean> => {
  const names = (process.env.FIELD_SYNC_MOVE_ACCOUNTS ?? '').split(',').filter(Boolean);
  if (
    names.some((x) => x === `${userId}` || userId % 100 < Number(/^(\d+)%$/.exec(x)?.[1]))
  )
    return true;
  const day = names.find((x) => x.startsWith('since:'))?.slice(6);
  if (!day) return false;
  const [user] = await prisma.$queryRaw<{ isNew: boolean }[]>`
    SELECT created_at >= ${new Date(day)} AS "isNew" FROM users WHERE id = ${userId}`;
  return !!user?.isNew;
};
/** The end date has come: devices with an old version do not hold an account back. */
const isForAll = (): boolean => process.env.FIELD_SYNC_MOVE_ALL === 'true';

const numbersOf = (version: string): number[] =>
  (/^(\d+)\.(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);

export const canMove = (version: unknown, from = moveFrom()): boolean => {
  if (!from || typeof version !== 'string') return false;
  const [a, b] = [numbersOf(version), numbersOf(from)];
  if (a.length < 3) return false;
  const i = a.findIndex((n, at) => n !== b[at]);
  return i < 0 || a[i] > b[i];
};

interface Moved {
  movedSeq: number | null;
  lastSeq: number;
  isGoingBack: boolean;
}

const readMoved = async (userId: number): Promise<Moved> =>
  (
    await prisma.$queryRaw<Moved[]>`
      SELECT moved_seq AS "movedSeq", last_seq AS "lastSeq",
        is_going_back AS "isGoingBack"
      FROM user_sync_state WHERE user_id = ${userId}`
  )[0] ?? { movedSeq: null, lastSeq: 0, isGoingBack: false };

export const moveStateOf = async (
  userId: number,
  { clientId = '', appVersion }: { clientId?: string; appVersion?: string },
): Promise<MoveState> => {
  const { movedSeq, lastSeq, isGoingBack } = await readMoved(userId);
  if (movedSeq !== null)
    return !isGoingBack ? 'moved' : lastSeq > movedSeq ? 'wasBrought' : 'back';
  if (!canMove(appVersion) || !(await mayMove(userId))) return 'wait';
  if (isForAll()) return 'ready';
  const devices = await prisma.$queryRaw<{ version: string | null }[]>`
    SELECT app_version AS version FROM sync_devices
    WHERE user_id = ${userId} AND client_id <> ${clientId}
      AND last_seen_at > ${BigInt(Date.now() - DEVICE_WINDOW_MS)}`;
  return devices.every(({ version }) => canMove(version)) ? 'ready' : 'wait';
};

export class MoveRefusedError extends Error {}

/**
 * The old log ends here, in the transaction that puts the rows in place. An upload adds to
 * `last_seq` in its own transaction, so it is either in the state that moves, or refused.
 */
export const endOldLog = async (
  tx: Prisma.TransactionClient,
  userId: number,
  lastSeq: number,
): Promise<void> => {
  await tx.$executeRaw`
    INSERT INTO user_sync_state (user_id) VALUES (${userId}) ON CONFLICT DO NOTHING`;
  const count = await tx.$executeRaw`
    UPDATE user_sync_state SET moved_seq = last_seq
    WHERE user_id = ${userId} AND last_seq = ${lastSeq} AND moved_seq IS NULL`;
  if (!count) throw new MoveRefusedError('The account has changed or moved meanwhile');
};

/**
 * Nothing new in the rows of an account that goes back: nobody would take it along. Locked
 * for a change from the start: two devices that move at once would wait for each other.
 */
export const refuseWhileGoingBack = async (
  tx: Prisma.TransactionClient,
  userId: number,
): Promise<void> => {
  const [state] = await tx.$queryRaw<{ isGoingBack: boolean }[]>`
    SELECT is_going_back AS "isGoingBack" FROM user_sync_state
    WHERE user_id = ${userId} FOR UPDATE`;
  if (state?.isGoingBack) throw new MoveRefusedError('The account goes back');
};

/**
 * What an old version gets on a moved account: all tested ones stop, keep what they have
 * not sent, and stay signed in. One that can move may still read the old log to its end.
 */
export const refuseOldWay = async (
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | void> => {
  // Also while no more accounts move: who has moved must not be split in two.
  if (process.env.FIELD_SYNC_ENABLED !== 'true') return;
  const { movedSeq, lastSeq, isGoingBack } = await readMoved(getAuthUser(req).userId);
  if (movedSeq === null || (isGoingBack && lastSeq > movedSeq)) return;
  const { appVersion } = req.query as { appVersion?: string };
  // On the way back, the log opens with a full copy from a device that has the rows. What
  // others still have to send would otherwise pass for it.
  const isCopy = isGoingBack && /\/snapshot$/.test(req.routeOptions.url ?? '');
  if (canMove(appVersion) && (req.method !== 'POST' || isCopy)) return;
  return reply.status(503).send({
    error: 'Please update Super Productivity on this device to go on syncing.',
    errorCode: SYNC_ERROR_CODES.CLIENT_UPDATE_REQUIRED,
  });
};
