import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/**
 * One-time owner setup code of a server without SMTP (#10591). Held in memory
 * only, as a hash: the server log line is the one place the code appears. A
 * restart issues a new code while the server still has no account.
 */

export const SETUP_CODE_TTL_MS = 60 * 60 * 1000;

// No 0/O, 1/I/L: the operator copies it from a terminal.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
// 31^12 ≈ 2^59: out of reach of guessing at the route's rate limit.
const CODE_LENGTH = 12;
// Largest multiple of the alphabet size below 256, so every symbol is equally likely.
const UNBIASED_LIMIT = Math.floor(256 / ALPHABET.length) * ALPHABET.length;

let current: { hash: Buffer; expiresAt: number } | null = null;

const normalize = (input: string): string =>
  input.toUpperCase().replace(/[^0-9A-Z]/g, '');

const digest = (value: string): Buffer =>
  createHash('sha256').update(value, 'utf8').digest();

const randomCode = (): string => {
  let code = '';
  while (code.length < CODE_LENGTH) {
    for (const byte of randomBytes(32)) {
      if (byte < UNBIASED_LIMIT && code.length < CODE_LENGTH) {
        code += ALPHABET[byte % ALPHABET.length];
      }
    }
  }
  return code;
};

/** Replaces any earlier code. Returns it formatted as XXXX-XXXX-XXXX. */
export const issueSetupCode = (now = Date.now()): string => {
  const code = randomCode();
  current = { hash: digest(code), expiresAt: now + SETUP_CODE_TTL_MS };
  return code.match(/.{4}/g)!.join('-');
};

/** Constant-time check; dashes, spaces and case don't matter. */
export const isSetupCodeValid = (input: string, now = Date.now()): boolean => {
  if (!current || current.expiresAt <= now) return false;
  return timingSafeEqual(digest(normalize(input)), current.hash);
};

export const clearSetupCode = (): void => {
  current = null;
};
