import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

/**
 * What the server keeps of one connection, on disk. Everything is locked with a key made from the
 * assistant's own token, and the server stores only that token's hash as the file name. So a copy
 * of the disk or the database opens nothing.
 */
export class Vault {
  readonly id: string;
  private readonly _key: Buffer;

  constructor(
    private readonly _dir: string,
    token: string,
  ) {
    this.id = createHash('sha256').update(token).digest('hex');
    this._key = Buffer.from(hkdfSync('sha256', token, '', 'sp-mcp-vault-1', 32));
  }

  async read<T>(name: string): Promise<T | undefined> {
    const blob = await readFile(this._file(name)).catch(() => undefined);
    if (!blob) return undefined;
    const open = createDecipheriv('aes-256-gcm', this._key, blob.subarray(0, 12));
    open.setAAD(Buffer.from(`${this.id}/${name}`));
    open.setAuthTag(blob.subarray(-16));
    const packed = Buffer.concat([open.update(blob.subarray(12, -16)), open.final()]);
    return JSON.parse((await promisify(gunzip)(packed)).toString()) as T;
  }

  async write(name: string, value: unknown): Promise<void> {
    const iv = randomBytes(12);
    const lock = createCipheriv('aes-256-gcm', this._key, iv);
    lock.setAAD(Buffer.from(`${this.id}/${name}`));
    const packed = await promisify(gzip)(JSON.stringify(value), { level: 1 });
    const blob = Buffer.concat([
      iv,
      lock.update(packed),
      lock.final(),
      lock.getAuthTag(),
    ]);
    await mkdir(this._dir, { recursive: true });
    const temporary = `${this._file(name)}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temporary, blob);
    await rename(temporary, this._file(name));
  }

  async remove(isGone: (name: string) => boolean = () => true): Promise<void> {
    for (const file of await readdir(this._dir).catch(() => []))
      if (file.startsWith(`${this.id}.`) && isGone(file.slice(this.id.length + 1)))
        await rm(path.join(this._dir, file), { force: true });
  }

  private _file(name: string): string {
    return path.join(this._dir, `${this.id}.${name}`);
  }
}
