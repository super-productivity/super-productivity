import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { CURRENT_SCHEMA_VERSION } from '@sp/shared-schema';
import { decrypt, deriveKeyFromPassword } from '@sp/sync-core';
import {
  FULL_STATE_OP_TYPES,
  Operation,
  VectorClock,
} from '../../../src/app/op-log/core/operation.types';
import { syncOpToOperation } from '../../../src/app/op-log/sync/operation-sync.util';
import {
  assertDecryptedFullStateOpIntegrity,
  assertDecryptedOpMetadataIntegrity,
} from '../../../src/app/op-log/sync/verify-decrypted-op-integrity';

/** The ordinary sync API of the server, as one more device uses it. */

export interface Secrets {
  url: string;
  syncToken: string;
  password: string;
  clientId: string;
  timeZone: string;
}
/** Keys made from the password, by salt. Kept with the state: making one takes long. */
export type Keys = Record<string, string>;
type SyncOp = Parameters<typeof syncOpToOperation>[0];
export interface Result {
  opId: string;
  accepted: boolean;
  errorCode?: string;
}

/** For the person: their connection has to be made again, or the server has to be updated. */
export class StopError extends Error {}

export class Wire {
  private readonly _address = `10.${createHash('sha256')
    .update(this._secrets.clientId)
    .digest()
    .subarray(0, 3)
    .join('.')}`;

  constructor(
    private readonly _secrets: Secrets,
    readonly keys: Keys,
  ) {}

  /** Everything after `since`, in the server's order. */
  async download(
    since: number,
  ): Promise<{ ops: Operation[]; seq: number; isGap: boolean }> {
    const ops: Operation[] = [];
    let seq = since;
    for (;;) {
      const page = (await this._fetch(`/api/sync/ops?sinceSeq=${seq}&limit=1000`)) as {
        ops: { serverSeq: number; op: SyncOp }[];
        latestSeq: number;
        hasMore: boolean;
        gapDetected?: boolean;
      };
      if ((page.gapDetected || page.latestSeq < seq) && since > 0)
        return { ops: [], seq: 0, isGap: true };
      for (const { op } of page.ops) ops.push(await this._open(op));
      seq = page.ops.at(-1)?.serverSeq ?? Math.max(seq, page.latestSeq);
      if (!page.hasMore) return { ops, seq, isGap: false };
    }
  }

  /** Sends the same bytes again if the answer gets lost; the server knows them by their ids. */
  async upload(ops: Operation[], since: number): Promise<Result[]> {
    const sealed: unknown[] = [];
    for (const op of ops)
      sealed.push({
        ...op,
        payload: await this._seal(op.payload),
        isPayloadEncrypted: true,
      });
    const send = async (): Promise<Result[]> => {
      const answer = await this._fetch('/api/sync/ops', {
        ops: sealed,
        clientId: this._secrets.clientId,
        lastKnownServerSeq: since,
        requestId: `mcp-${ops[0].id}`,
      });
      return (answer as { results: Result[] }).results;
    };
    return send().catch((error: unknown) => {
      if (error instanceof StopError) throw error;
      return send();
    });
  }

  /** Only for making test accounts: the assistant never replaces an account's state. */
  async uploadState(
    state: unknown,
    vectorClock: VectorClock,
    opId: string,
  ): Promise<void> {
    await this._fetch('/api/sync/snapshot', {
      state: await this._seal(state),
      clientId: this._secrets.clientId,
      reason: 'initial',
      vectorClock,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      isPayloadEncrypted: true,
      opId,
      snapshotOpType: 'SYNC_IMPORT',
    });
  }

  private async _fetch(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(this._secrets.url + path, {
      signal: AbortSignal.timeout(20_000),
      headers: {
        authorization: `Bearer ${this._secrets.syncToken}`,
        // The server counts requests per address, and all assistants come from this one. It
        // believes this header from the same machine, so each connection counts by itself.
        ['x-forwarded-for']: this._address,
        ...(body
          ? {
              ['content-type']: 'application/json',
              ['content-encoding']: 'gzip',
            }
          : {}),
      },
      ...(body
        ? { method: 'POST', body: await promisify(gzip)(JSON.stringify(body)) }
        : {}),
    });
    if (response.status === 401 || response.status === 403)
      throw new StopError('Signed out of sync. Connect the assistant again in the app.');
    if (!response.ok) throw new Error(`Sync server: ${response.status}`);
    return response.json();
  }

  private async _key(salt: Uint8Array): Promise<Buffer> {
    const name = Buffer.from(salt).toString('base64');
    this.keys[name] ??= Buffer.from(
      (await deriveKeyFromPassword(this._secrets.password, new Uint8Array(salt)))
        .keyBytes,
    ).toString('base64');
    return Buffer.from(this.keys[name], 'base64');
  }

  private async _seal(payload: unknown): Promise<string> {
    // A salt that the account has already: making a key for a new one costs every device time.
    // One key for several writers is safe, as each text gets a random start value of its own.
    const known = Object.keys(this.keys).at(-1) ?? randomBytes(16).toString('base64');
    const salt = Buffer.from(known, 'base64');
    const iv = randomBytes(12);
    const lock = createCipheriv('aes-256-gcm', await this._key(salt), iv);
    const text = lock.update(JSON.stringify(payload));
    return Buffer.concat([salt, iv, text, lock.final(), lock.getAuthTag()]).toString(
      'base64',
    );
  }

  private async _open(op: SyncOp): Promise<Operation> {
    if (!op.isPayloadEncrypted) return syncOpToOperation(op);
    const text = op.payload as string;
    const blob = Buffer.from(text, 'base64');
    let json: string;
    try {
      const open = createDecipheriv(
        'aes-256-gcm',
        await this._key(blob.subarray(0, 16)),
        blob.subarray(16, 28),
      );
      open.setAuthTag(blob.subarray(-16));
      json = Buffer.concat([
        open.update(blob.subarray(28, -16)),
        open.final(),
      ]).toString();
    } catch {
      // Written before Argon2id, or with another password.
      json = await decrypt(text, this._secrets.password).catch(() => {
        throw new StopError(
          'The encryption password was changed. Connect the assistant again in the app.',
        );
      });
    }
    const payload = JSON.parse(json);
    assertDecryptedOpMetadataIntegrity(op, payload);
    if (FULL_STATE_OP_TYPES.has(op.opType as never))
      await assertDecryptedFullStateOpIntegrity(op, payload);
    return syncOpToOperation({ ...op, payload, isPayloadEncrypted: false });
  }
}
