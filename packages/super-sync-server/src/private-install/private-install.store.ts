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
 * The owner is the oldest verified account. Derived, not stored: an install that
 * already has accounts needs no migration, and deleting the owner hands invites
 * to the next account rather than leaving nobody able to create them.
 */

type Tx = Prisma.TransactionClient;

/**
 * Lowercase letters, digits, '.', '_' and '-'; 2 to 32 characters; at least one
 * letter, so a name is never read as a user id; never an '@'.
 */
export const ACCOUNT_NAME_PATTERN = /^(?=[^a-z]*[a-z])[a-z0-9][a-z0-9._-]{1,31}$/;

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ACTIVE_INVITES = 20;
/** 32 random bytes, base64url. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** 16 random bytes, base64url. */
export const INVITE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

// pg_advisory_xact_lock key that serializes owner setups; any constant works.
const OWNER_SETUP_LOCK_KEY = 10591;

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export const getOwnerId = async (tx: Tx = prisma): Promise<number | null> => {
  const rows = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT id FROM users WHERE is_verified = 1 ORDER BY id LIMIT 1`;
  return rows[0]?.id ?? null;
};

/** Setup is open until the first account exists. */
export const isOwnerSetupOpen = async (): Promise<boolean> =>
  (await getOwnerId()) === null;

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

/** A concurrent sign-up took the name between the check and the insert. */
const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError &&
  (err.code === 'P2002' ||
    (err.code === 'P2010' &&
      (err.meta as { code?: string } | undefined)?.code === '23505'));

const withNameConflictMapped = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    throw isUniqueViolation(err) ? new AccountNameTakenError() : err;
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
  withNameConflictMapped(() =>
    prisma.$transaction(async (tx) => {
      // Two setups racing must not both see an empty server.
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(CAST(${OWNER_SETUP_LOCK_KEY} AS bigint))`;
      if ((await getOwnerId(tx)) !== null) return null;
      // The operator runs the server, so there is no policy for them to accept.
      return insertAccount(tx, name, passkey, null);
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
    WHERE token_hash = ${sha256Hex(token)} AND expires_at > ${BigInt(now)}`;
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
  withNameConflictMapped(() =>
    prisma.$transaction(async (tx) => {
      const used = await tx.$executeRaw`
      DELETE FROM invites
      WHERE token_hash = ${sha256Hex(token)} AND expires_at > ${BigInt(now)}`;
      if (used !== 1) return null;
      return insertAccount(tx, name, passkey, termsAcceptedAt);
    }),
  );
