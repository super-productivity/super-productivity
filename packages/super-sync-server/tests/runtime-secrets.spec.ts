import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ensureDatabasePassword,
  ensureJwtSecret,
  JWT_SECRET_FILE_NAME,
  publishJwtSecretFile,
  resolveDataDir,
} from '../src/runtime-secrets';

describe('runtime secrets', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersync-secrets-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('resolveDataDir', () => {
    it('prefers DATA_DIR and falls back to <cwd>/data', () => {
      expect(resolveDataDir({ DATA_DIR: '/srv/sync' }, '/app')).toBe('/srv/sync');
      expect(resolveDataDir({}, '/app')).toBe('/app/data');
    });
  });

  describe('ensureJwtSecret', () => {
    const secretFile = (): string => path.join(tmpDir, JWT_SECRET_FILE_NAME);

    it('keeps an explicitly set JWT_SECRET and writes no file', () => {
      const env = { JWT_SECRET: 'x'.repeat(40), JWT_SECRET_AUTOGENERATE: 'true' };
      expect(ensureJwtSecret(env, tmpDir).source).toBe('env');
      expect(env.JWT_SECRET).toBe('x'.repeat(40));
      expect(fs.existsSync(secretFile())).toBe(false);
    });

    it('does nothing without the opt-in, so auth keeps rejecting a missing secret', () => {
      const env: Record<string, string | undefined> = {};
      expect(ensureJwtSecret(env, tmpDir).source).toBe('not-configured');
      expect(env.JWT_SECRET).toBeUndefined();
      expect(fs.existsSync(secretFile())).toBe(false);
    });

    it('generates a 0600 secret once and reuses it on later starts', () => {
      const first: Record<string, string | undefined> = {
        JWT_SECRET_AUTOGENERATE: 'true',
      };
      expect(ensureJwtSecret(first, tmpDir)).toEqual({
        source: 'generated',
        filePath: secretFile(),
      });
      expect(first.JWT_SECRET).toMatch(/^[0-9a-f]{64}$/);
      expect(fs.statSync(secretFile()).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(secretFile(), 'utf8')).toBe(first.JWT_SECRET);

      const second: Record<string, string | undefined> = {
        JWT_SECRET_AUTOGENERATE: 'true',
      };
      expect(ensureJwtSecret(second, tmpDir).source).toBe('file');
      expect(second.JWT_SECRET).toBe(first.JWT_SECRET);
      // No temp files left behind.
      expect(fs.readdirSync(tmpDir)).toEqual([JWT_SECRET_FILE_NAME]);
    });

    it('adopts the secret of a process that published first, and reports it as stored', () => {
      // Losing the race: another process linked its secret after our existence check.
      const winner = 'w'.repeat(64);
      fs.writeFileSync(secretFile(), winner, { mode: 0o600 });
      expect(publishJwtSecretFile(secretFile(), 'l'.repeat(64))).toEqual({
        secret: winner,
        source: 'file',
      });
      expect(fs.readFileSync(secretFile(), 'utf8')).toBe(winner);
      // Our candidate secret is not left behind in a temp file.
      expect(fs.readdirSync(tmpDir)).toEqual([JWT_SECRET_FILE_NAME]);
    });

    it('creates a missing data directory', () => {
      const dataDir = path.join(tmpDir, 'nested', 'data');
      const env: Record<string, string | undefined> = { JWT_SECRET_AUTOGENERATE: 'true' };
      expect(ensureJwtSecret(env, dataDir).source).toBe('generated');
      expect(fs.existsSync(path.join(dataDir, JWT_SECRET_FILE_NAME))).toBe(true);
    });

    it('lets an env var override a stored secret without touching the file', () => {
      ensureJwtSecret({ JWT_SECRET_AUTOGENERATE: 'true' }, tmpDir);
      const stored = fs.readFileSync(secretFile(), 'utf8');
      const env = { JWT_SECRET_AUTOGENERATE: 'true', JWT_SECRET: 'y'.repeat(32) };
      expect(ensureJwtSecret(env, tmpDir).source).toBe('env');
      expect(env.JWT_SECRET).toBe('y'.repeat(32));
      expect(fs.readFileSync(secretFile(), 'utf8')).toBe(stored);
    });

    it('rejects a stored secret that is too short instead of replacing it', () => {
      fs.writeFileSync(secretFile(), 'short\n');
      expect(() => ensureJwtSecret({ JWT_SECRET_AUTOGENERATE: 'true' }, tmpDir)).toThrow(
        /shorter than 32 characters/,
      );
      expect(fs.readFileSync(secretFile(), 'utf8')).toBe('short\n');
    });

    it('accepts a stored secret with a trailing newline', () => {
      fs.writeFileSync(secretFile(), `${'z'.repeat(40)}\n`);
      const env: Record<string, string | undefined> = { JWT_SECRET_AUTOGENERATE: 'true' };
      expect(ensureJwtSecret(env, tmpDir).source).toBe('file');
      expect(env.JWT_SECRET).toBe('z'.repeat(40));
    });
  });

  describe('ensureDatabasePassword', () => {
    const writePassword = (value: string): string => {
      const file = path.join(tmpDir, 'db-password');
      fs.writeFileSync(file, value);
      return file;
    };

    it('does nothing without DATABASE_PASSWORD_FILE', () => {
      const env = { DATABASE_URL: 'postgresql://u@db:5432/x' };
      expect(ensureDatabasePassword(env).source).toBe('not-configured');
      expect(env.DATABASE_URL).toBe('postgresql://u@db:5432/x');
    });

    it('inserts the file password and keeps host, database and query', () => {
      const env = {
        DATABASE_URL:
          'postgresql://supersync@postgres:5432/supersync?connection_limit=10&pool_timeout=10',
        DATABASE_PASSWORD_FILE: writePassword('abc123\n'),
      };
      expect(ensureDatabasePassword(env).source).toBe('file');
      expect(env.DATABASE_URL).toBe(
        'postgresql://supersync:abc123@postgres:5432/supersync?connection_limit=10&pool_timeout=10',
      );
    });

    it('encodes reserved characters so the URL still parses to the same password', () => {
      const password = 'p@ss:w/rd%?#&';
      const env = {
        DATABASE_URL: 'postgresql://supersync@postgres:5432/supersync',
        DATABASE_PASSWORD_FILE: writePassword(password),
      };
      ensureDatabasePassword(env);
      const url = new URL(env.DATABASE_URL);
      expect(decodeURIComponent(url.password)).toBe(password);
      expect(url.hostname).toBe('postgres');
      expect(url.pathname).toBe('/supersync');
    });

    it('keeps spaces that are part of the password, dropping only line breaks', () => {
      const env = {
        DATABASE_URL: 'postgresql://supersync@postgres:5432/supersync',
        DATABASE_PASSWORD_FILE: writePassword(' pw \r\n'),
      };
      ensureDatabasePassword(env);
      expect(decodeURIComponent(new URL(env.DATABASE_URL).password)).toBe(' pw ');
    });

    it('leaves a URL that already carries a password alone', () => {
      const env = {
        DATABASE_URL: 'postgresql://u:explicit@db:5432/x',
        DATABASE_PASSWORD_FILE: writePassword('fromfile'),
      };
      expect(ensureDatabasePassword(env).source).toBe('url');
      expect(env.DATABASE_URL).toBe('postgresql://u:explicit@db:5432/x');
    });

    it('fails without DATABASE_URL, a user, or a password', () => {
      const file = writePassword('pw');
      expect(() => ensureDatabasePassword({ DATABASE_PASSWORD_FILE: file })).toThrow(
        /DATABASE_URL is not/,
      );
      expect(() =>
        ensureDatabasePassword({
          DATABASE_URL: 'postgresql://db:5432/x',
          DATABASE_PASSWORD_FILE: file,
        }),
      ).toThrow(/names no user/);
      expect(() =>
        ensureDatabasePassword({
          DATABASE_URL: 'postgresql://u@db:5432/x',
          DATABASE_PASSWORD_FILE: writePassword('\n'),
        }),
      ).toThrow(/is empty/);
    });

    it('never echoes an invalid URL, which may hold credentials', () => {
      expect(() =>
        ensureDatabasePassword({
          DATABASE_URL: 'not a url secret-value',
          DATABASE_PASSWORD_FILE: writePassword('pw'),
        }),
      ).toThrow(/^DATABASE_URL is not a valid URL\.$/);
    });
  });
});
