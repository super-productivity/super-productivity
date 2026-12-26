import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Secrets a self-hosted server can provide for itself, so the self-host Compose
 * stack (self-host/compose.yaml) starts with no settings at all.
 *
 * Both mechanisms are opt-in and only fill gaps: an explicitly set JWT_SECRET or a
 * DATABASE_URL that already carries a password always wins. The hosted stack and
 * Helm set neither opt-in, so they keep failing loudly on a missing JWT_SECRET.
 *
 * Pure functions over an env object and a data directory, so they are testable and
 * never log: callers decide what to log, and must never log the values.
 */

/** Name of the generated JWT secret file inside DATA_DIR. */
export const JWT_SECRET_FILE_NAME = 'jwt-secret';

const MIN_JWT_SECRET_LENGTH = 32;

type Env = Record<string, string | undefined>;

export type JwtSecretSource = 'env' | 'file' | 'generated' | 'not-configured';

/** DATA_DIR as `loadConfigFromEnv` resolves it, with index.ts's `<cwd>/data` default. */
export const resolveDataDir = (env: Env, cwd: string): string =>
  env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.resolve(cwd, 'data');

const isErrnoException = (err: unknown, code: string): boolean =>
  err instanceof Error && (err as NodeJS.ErrnoException).code === code;

const readJwtSecretFile = (filePath: string): string | undefined => {
  let secret: string;
  try {
    secret = fs.readFileSync(filePath, 'utf8').trim();
  } catch (err) {
    if (isErrnoException(err, 'ENOENT')) {
      return undefined;
    }
    throw err;
  }
  if (secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `${filePath} holds a JWT secret shorter than ${MIN_JWT_SECRET_LENGTH} characters. ` +
        'Set JWT_SECRET, or delete the file to have a new one generated ' +
        '(this signs every user out).',
    );
  }
  return secret;
};

/**
 * Publishes `secret` at `filePath` only if no file exists there yet.
 *
 * Written to a private temp file first and then hard-linked into place, so a crash
 * never leaves a partial secret behind, and two processes starting at once on the
 * same volume agree on whichever secret was linked first (the loser reads it back).
 * Returns which secret is now in effect and whether it is the one passed in.
 */
export const publishJwtSecretFile = (
  filePath: string,
  secret: string,
): { secret: string; source: 'generated' | 'file' } => {
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  try {
    fs.writeSync(fd, secret);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.linkSync(tmpPath, filePath);
    return { secret, source: 'generated' };
  } catch (err) {
    if (isErrnoException(err, 'EEXIST')) {
      const existing = readJwtSecretFile(filePath);
      if (existing) {
        return { secret: existing, source: 'file' };
      }
    }
    throw err;
  } finally {
    fs.unlinkSync(tmpPath);
  }
};

/**
 * Makes sure `env.JWT_SECRET` is set when JWT_SECRET_AUTOGENERATE=true.
 *
 * Reuses `<dataDir>/jwt-secret` when it exists; otherwise generates 256 random bits
 * and stores them there with mode 0600. Without the opt-in this does nothing and
 * auth.ts rejects the missing secret as before: a replica or a pod without a
 * persistent DATA_DIR would otherwise silently sign tokens with its own key.
 */
export const ensureJwtSecret = (
  env: Env,
  dataDir: string,
): { source: JwtSecretSource; filePath?: string } => {
  if (env.JWT_SECRET) {
    return { source: 'env' };
  }
  if (env.JWT_SECRET_AUTOGENERATE !== 'true') {
    return { source: 'not-configured' };
  }

  const filePath = path.join(dataDir, JWT_SECRET_FILE_NAME);
  const existing = readJwtSecretFile(filePath);
  if (existing) {
    env.JWT_SECRET = existing;
    return { source: 'file', filePath };
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const published = publishJwtSecretFile(filePath, randomBytes(32).toString('hex'));
  env.JWT_SECRET = published.secret;
  return { source: published.source, filePath };
};

export type DatabasePasswordSource = 'url' | 'file' | 'not-configured';

/**
 * Inserts the password stored in DATABASE_PASSWORD_FILE into DATABASE_URL.
 *
 * Lets Compose keep the generated Postgres password out of every environment
 * variable and `.env` file. A DATABASE_URL that already has a password is left as is.
 * Error messages never include the URL, which may hold credentials.
 */
export const ensureDatabasePassword = (env: Env): { source: DatabasePasswordSource } => {
  const passwordFile = env.DATABASE_PASSWORD_FILE;
  if (!passwordFile) {
    return { source: 'not-configured' };
  }
  if (!env.DATABASE_URL) {
    throw new Error(
      'DATABASE_PASSWORD_FILE is set, but DATABASE_URL is not. Set DATABASE_URL ' +
        'without a password, e.g. postgresql://user@host:5432/db',
    );
  }

  let url: URL;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL.');
  }
  if (url.password) {
    return { source: 'url' };
  }
  if (!url.username) {
    throw new Error(
      'DATABASE_PASSWORD_FILE is set, but DATABASE_URL names no user to attach it to.',
    );
  }

  // Only trailing line breaks are dropped, like the Postgres image's *_FILE handling:
  // other whitespace may be part of a password set by hand.
  const password = fs.readFileSync(passwordFile, 'utf8').replace(/[\r\n]+$/, '');
  if (!password) {
    throw new Error(`DATABASE_PASSWORD_FILE ${passwordFile} is empty.`);
  }
  // The setter leaves '%' alone, so pre-encoding keeps any password unambiguous.
  url.password = encodeURIComponent(password);
  env.DATABASE_URL = url.toString();
  return { source: 'file' };
};
