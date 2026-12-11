import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { prisma } from '../db';
import type { VerifiedNewPasskey } from '../passkey';
import { getDefaultStorageQuotaBytes } from '../sync/services/storage-quota.service';

/**
 * Accounts on a server without SMTP (#10591): the owner signs up with the setup
 * code, everyone else with an invite link the owner creates. Accounts are
 * identified by a name instead of an email; it is stored in `users.email`, and
 * can never be mistaken for an address because it has no '@'. So email login
 * and recovery cannot reach these accounts, even if SMTP is configured later.
 *
 * The owner is stored (the one-row `install_owner` table), set at owner setup. Deleting the
 * owner promotes nobody: the server is then ownerless until the operator runs
 * scripts/set-owner.ts.
 */

type Tx = Prisma.TransactionClient;

/**
 * Starts with a letter, then lowercase letters, digits, '.', '_' and '-'; 2 to
 * 32 characters; never an '@'. The leading letter keeps a name from ever
 * parsing as a number (`1e0`, `0x1f`), so operator tools can't read it as an id.
 */
export const ACCOUNT_NAME_PATTERN = /^[a-z][a-z0-9._-]{1,31}$/;

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ACTIVE_INVITES = 20;
/** 32 random bytes, base64url. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** 16 random bytes, base64url. */
export const INVITE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

// pg_advisory_xact_lock key that serializes owner setup and owner changes.
const OWNER_LOCK_KEY = 10591;

const lockOwnerChanges = async (tx: Tx): Promise<void> => {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(CAST(${OWNER_LOCK_KEY} AS bigint))`;
};

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export const getOwnerId = async (): Promise<number | null> => {
  const rows = await prisma.$queryRaw<Array<{ id: number }>>`
    SELECT o.user_id AS id FROM install_owner o
    JOIN users u ON u.id = o.user_id WHERE u.is_verified = 1`;
  return rows[0]?.id ?? null;
};

const hasVerifiedAccount = async (tx: Tx = prisma): Promise<boolean> =>
  (await tx.$queryRaw<unknown[]>`SELECT 1 FROM users WHERE is_verified = 1 LIMIT 1`)
    .length > 0;

/** Setup is open until the first account exists. */
export const isOwnerSetupOpen = async (): Promise<boolean> =>
  !(await hasVerifiedAccount());

/**
 * Whether any active account signs in by email. Such a server stays in email
 * mode even without SMTP: a lost SMTP_HOST must not close its users' sign-in
 * routes or hand anyone invite rights.
 */
export const hasEmailAccounts = async (): Promise<boolean> =>
  (
    await prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM users WHERE is_verified = 1 AND email LIKE '%@%' LIMIT 1`
  ).length > 0;

/**
 * Makes `userId` the owner. False when it is not a verified account. Invites of
 * an earlier owner die with the change: the new owner could not see or revoke
 * them. Serialized with owner setup by the same advisory lock.
 */
export const setOwner = async (userId: number): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    await lockOwnerChanges(tx);
    const target = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM users WHERE id = ${userId} AND is_verified = 1 FOR SHARE`;
    if (target.length === 0) return false;
    await tx.$executeRaw`
      INSERT INTO install_owner (singleton, user_id) VALUES (true, ${userId})
      ON CONFLICT (singleton) DO UPDATE SET user_id = EXCLUDED.user_id`;
    await tx.$executeRaw`DELETE FROM invites WHERE created_by <> ${userId}`;
    return true;
  });

export const isAccountNameTaken = async (name: string): Promise<boolean> => {
  const rows = await prisma.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM users WHERE email = ${name}`;
  return rows.length > 0;
};

export interface CreatedAccount {
  userId: number;
  name: string;
  tokenVersion: number;
}

export class AccountNameTakenError extends Error {
  constructor() {
    super('That name is already taken.');
  }
}

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError &&
  (err.code === 'P2002' ||
    (err.code === 'P2010' &&
      (err.meta as { code?: string } | undefined)?.code === '23505'));

/**
 * A concurrent sign-up took the name between the check and the insert. Only a
 * unique violation after which the name really exists counts: a clash on any
 * other constraint (say, a credential id) stays an error.
 */
const withNameConflictMapped = async <T>(
  name: string,
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err) && (await isAccountNameTaken(name))) {
      throw new AccountNameTakenError();
    }
    throw err;
  }
};

/** Inserts a verified account with its passkey. */
const insertAccount = async (
  tx: Tx,
  name: string,
  passkey: VerifiedNewPasskey,
  termsAcceptedAt: number | null,
): Promise<CreatedAccount> => {
  const taken = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM users WHERE email = ${name} FOR UPDATE`;
  if (taken.length > 0) throw new AccountNameTakenError();
  const users = await tx.$queryRaw<Array<{ id: number; token_version: number }>>`
    INSERT INTO users (email, is_verified, terms_accepted_at, storage_quota_bytes)
    VALUES (${name}, 1, ${termsAcceptedAt === null ? null : BigInt(termsAcceptedAt)},
      ${BigInt(getDefaultStorageQuotaBytes())})
    RETURNING id, token_version`;
  const user = users[0];
  await tx.$executeRaw`
    INSERT INTO passkeys (id, credential_id, public_key, counter, transports, user_id)
    VALUES (${randomBytes(16).toString('hex')}, ${passkey.credentialId},
      ${passkey.publicKey}, ${passkey.counter}, ${passkey.transports}, ${user.id})`;
  return { userId: user.id, name, tokenVersion: user.token_version };
};

/** The owner account, or null when an account exists already. */
export const createOwnerAccount = async (
  name: string,
  passkey: VerifiedNewPasskey,
): Promise<CreatedAccount | null> =>
  withNameConflictMapped(name, () =>
    prisma.$transaction(async (tx) => {
      // Two setups racing must not both see an empty server.
      await lockOwnerChanges(tx);
      if (await hasVerifiedAccount(tx)) return null;
      // The operator runs the server, so there is no policy for them to accept.
      const owner = await insertAccount(tx, name, passkey, null);
      await tx.$executeRaw`INSERT INTO install_owner (user_id) VALUES (${owner.userId})`;
      return owner;
    }),
  );

export interface CreatedInvite {
  id: string;
  token: string;
  expiresAt: number;
}

export const deleteExpiredInvites = async (now = Date.now()): Promise<number> =>
  prisma.$executeRaw`DELETE FROM invites WHERE expires_at <= ${BigInt(now)}`;

/** A new invite, or null at MAX_ACTIVE_INVITES. Only the token's hash is stored. */
export const createInvite = async (
  ownerId: number,
  now = Date.now(),
): Promise<CreatedInvite | null> => {
  await deleteExpiredInvites(now);
  const id = randomBytes(16).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  const expiresAt = now + INVITE_TTL_MS;
  const inserted = await prisma.$executeRaw`
    INSERT INTO invites (id, token_hash, created_by, created_at, expires_at)
    SELECT ${id}, ${sha256Hex(token)}, ${ownerId}, ${BigInt(now)}, ${BigInt(expiresAt)}
    WHERE (SELECT count(*) FROM invites WHERE created_by = ${ownerId}) < ${MAX_ACTIVE_INVITES}`;
  return inserted === 1 ? { id, token, expiresAt } : null;
};

export const listInvites = async (
  ownerId: number,
  now = Date.now(),
): Promise<Array<{ id: string; createdAt: number; expiresAt: number }>> => {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; created_at: bigint; expires_at: bigint }>
  >`
    SELECT id, created_at, expires_at FROM invites
    WHERE created_by = ${ownerId} AND expires_at > ${BigInt(now)}
    ORDER BY created_at`;
  return rows.map((row) => ({
    id: row.id,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
  }));
};

export const revokeInvite = async (ownerId: number, id: string): Promise<boolean> =>
  (await prisma.$executeRaw`
    DELETE FROM invites WHERE id = ${id} AND created_by = ${ownerId}`) === 1;

/** Whether the link still works; does not use it up. */
export const isInviteValid = async (
  token: string,
  now = Date.now(),
): Promise<boolean> => {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM invites
    WHERE token_hash = ${sha256Hex(token)} AND expires_at > ${BigInt(now)}
      AND created_by = (SELECT user_id FROM install_owner)`;
  return rows.length > 0;
};

/**
 * Uses up the invite and creates the account in one transaction, so a link
 * redeems at most once and a failed sign-up leaves it usable.
 */
export const redeemInvite = async (
  token: string,
  name: string,
  passkey: VerifiedNewPasskey,
  termsAcceptedAt: number | null,
  now = Date.now(),
): Promise<CreatedAccount | null> =>
  withNameConflictMapped(name, () =>
    prisma.$transaction(async (tx) => {
      // Only an invite of the current owner counts (setOwner also deletes the
      // others; this holds even if one survived).
      const used = await tx.$executeRaw`
      DELETE FROM invites
      WHERE token_hash = ${sha256Hex(token)} AND expires_at > ${BigInt(now)}
        AND created_by = (SELECT user_id FROM install_owner)`;
      if (used !== 1) return null;
      return insertAccount(tx, name, passkey, termsAcceptedAt);
    }),
  );
