import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

const DIR = process.env['MCP_DIR'] ?? '.tmp/mcp-on-log/data';
/** Only for the tests: every key this server ever had open, to try it on all there is. */
const LEDGER = process.env['MCP_DEBUG'] && process.env['MCP_KEY_LEDGER'];
const MAX_UNPACKED = 200 * 1024 * 1024;

/** What the server knows of a connection without the assistant's token. No text, and no key. */
export interface Open {
  userId: number;
  secretHash: string;
  /** The salt for what the server writes itself. */
  taskSalt?: string;
  startSeq?: number;
  /** The state from the app can't be used any more, so it has to leave another one. */
  isStartUsedUp?: boolean;
}

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const file = (link: string, name: string): string => {
  if (!/^[\w-]{10,40}$/.test(link)) throw new Error('Unknown connection');
  return path.join(DIR, `${link}.${name}`);
};
const put = async (link: string, name: string, data: Buffer | string): Promise<void> => {
  await mkdir(DIR, { recursive: true });
  const temporary = `${file(link, name)}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, file(link, name));
};

export const readOpen = async (link: string): Promise<Open | undefined> =>
  readFile(file(link, 'open'), 'utf8').then(
    (text) => JSON.parse(text) as Open,
    () => undefined,
  );
export const writeOpen = (link: string, open: Open): Promise<void> =>
  put(link, 'open', JSON.stringify(open));
export const hashOf = hash;

const nameOfSalt = (salt: string): string => Buffer.from(salt, 'base64').toString('hex');
/** Locked by the app; the server passes it on to the next call. */
export const putKey = (link: string, salt: string, locked: string): Promise<void> =>
  put(link, `key-${nameOfSalt(salt)}`, locked);
export const dropKey = (link: string, salt: string): Promise<void> =>
  rm(file(link, `key-${nameOfSalt(salt)}`), { force: true });
export const putStart = (link: string, locked: string): Promise<void> =>
  put(link, 'start', locked);

export const removeAll = async (
  link: string,
  isGone: (name: string) => boolean = () => true,
): Promise<void> => {
  file(link, '');
  for (const name of await readdir(DIR).catch(() => []))
    if (name.startsWith(`${link}.`) && isGone(name.slice(link.length + 1)))
      await rm(path.join(DIR, name), { force: true });
};

/**
 * What the server keeps of one connection, for one call. Everything is locked with a key made from
 * the secret in the assistant's token, and the server stores only the hash of that. So a copy of
 * the disk or the database opens nothing.
 */
export class Vault {
  private constructor(
    readonly link: string,
    private readonly _secret: Buffer,
  ) {}

  static async open(token: string): Promise<Vault | undefined> {
    const [, link, secret] = /^sp_mcp_([\w-]{10,40})\.([\w-]{43})$/.exec(token) ?? [];
    const open = link ? await readOpen(link) : undefined;
    if (!open) return undefined;
    const isRight = timingSafeEqual(
      Buffer.from(hash(secret), 'hex'),
      Buffer.from(open.secretHash, 'hex'),
    );
    return isRight ? new Vault(link, Buffer.from(secret, 'base64url')) : undefined;
  }

  async read<T>(name: string): Promise<T | undefined> {
    const blob = await readFile(file(this.link, name)).catch(() => undefined);
    if (!blob) return undefined;
    const packed = this._unlock(this._key(`vault ${name}`), blob);
    return JSON.parse(
      (await promisify(gunzip)(packed, { maxOutputLength: MAX_UNPACKED })).toString(),
    ) as T;
  }

  async write(name: string, value: unknown): Promise<void> {
    const iv = randomBytes(12);
    const lock = createCipheriv('aes-256-gcm', this._key(`vault ${name}`), iv);
    const packed = await promisify(gzip)(JSON.stringify(value), { level: 1 });
    // Somebody may have cut this assistant off meanwhile: then nothing is left behind.
    if (!(await readOpen(this.link))) return;
    await put(
      this.link,
      name,
      Buffer.concat([iv, lock.update(packed), lock.final(), lock.getAuthTag()]),
    );
  }

  /** The finished key for a salt, if an app has handed it over. */
  async key(salt: string): Promise<Buffer | undefined> {
    const locked = await readFile(
      file(this.link, `key-${nameOfSalt(salt)}`),
      'utf8',
    ).catch(() => undefined);
    if (!locked) return undefined;
    const text = this._unlock(this._key(`key ${salt}`), Buffer.from(locked, 'base64'));
    if (LEDGER) appendFileSync(LEDGER, `${salt} ${text.toString()}\n`);
    return Buffer.from(text.toString(), 'base64');
  }

  /** The state that an app has left at this point of the log. */
  async start<T>(seq: number): Promise<T> {
    const locked = await readFile(file(this.link, 'start'), 'utf8');
    const packed = this._unlock(
      this._key(`start ${seq}`),
      Buffer.from(locked, 'base64'),
    ).toString();
    const text = await promisify(gunzip)(Buffer.from(packed, 'base64'), {
      maxOutputLength: MAX_UNPACKED,
    });
    return JSON.parse(text.toString()) as T;
  }

  forget(): void {
    this._secret.fill(0);
  }

  /** The same as `lockForLink` of @sp/sync-core. */
  private _key(name: string): Buffer {
    const info = JSON.stringify(['sp-assistant-link-1', this.link, name]);
    return Buffer.from(hkdfSync('sha256', this._secret, '', info, 32));
  }

  private _unlock(key: Buffer, blob: Buffer): Buffer {
    const open = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
    open.setAuthTag(blob.subarray(-16));
    return Buffer.concat([open.update(blob.subarray(12, -16)), open.final()]);
  }
}
