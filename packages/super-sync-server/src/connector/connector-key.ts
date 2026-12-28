import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

/**
 * The key of an account's copy. The database only ever has it locked with a secret that the
 * assistant holds: its access token, its refresh token, or for a minute the one-time code of the
 * sign-in. Of all three the database has nothing but hashes.
 */

/** What a connection may do beyond adding tasks. Null: nothing, as before. */
export const ASSISTANT_ACCESS = ['read', 'change'] as const;
export type AssistantAccess = (typeof ASSISTANT_ACCESS)[number] | null;
export const toAccess = (value: string | null | undefined): AssistantAccess =>
  value === 'read' || value === 'change' ? value : null;

/** 32 bytes, base64. */
export const COPY_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
export const KEY_ID_PATTERN = /^[A-Za-z0-9+/]{22}$/;

// Not the stored hash of the secret: that one is SHA-256 without a label.
const wrapKey = (secret: string, purpose: string): Buffer =>
  Buffer.from(
    hkdfSync('sha256', secret, Buffer.alloc(0), `sp-assistant-key-v1:${purpose}`, 32),
  );

export const lockKey = (secret: string, purpose: string, key: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrapKey(secret, purpose), iv);
  const locked = Buffer.concat([cipher.update(key, 'base64'), cipher.final()]);
  return Buffer.concat([iv, locked, cipher.getAuthTag()]).toString('base64');
};

/** Null when the secret is not the one it was locked with. */
export const unlockKey = (
  secret: string,
  purpose: string,
  locked: string | null,
): string | null => {
  if (!locked) return null;
  const bytes = Buffer.from(locked, 'base64');
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      wrapKey(secret, purpose),
      bytes.subarray(0, 12),
    );
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([
      decipher.update(bytes.subarray(12, -16)),
      decipher.final(),
    ]).toString('base64');
  } catch {
    return null;
  }
};

/**
 * Keys whose connection code hasn't been typed in yet. A code is short enough to be guessed
 * offline, so it must not lock a key in the database. After a restart the person makes a new one.
 */
const waiting = new Map<string, { key: string; until: number }>();

export const holdKeyForCode = (codeHash: string, key: string, until: number): void => {
  for (const [hash, entry] of waiting)
    if (entry.until <= Date.now()) waiting.delete(hash);
  waiting.set(codeHash, { key, until });
};
export const peekKeyForCode = (codeHash: string, now: number): string | null => {
  const entry = waiting.get(codeHash);
  return entry && entry.until > now ? entry.key : null;
};
export const dropKeyForCode = (codeHash: string): void => void waiting.delete(codeHash);
