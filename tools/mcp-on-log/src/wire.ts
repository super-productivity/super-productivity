import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import {
  FULL_STATE_OP_TYPES,
  Operation,
} from '../../../src/app/op-log/core/operation.types';
import { syncOpToOperation } from '../../../src/app/op-log/sync/operation-sync.util';
import { assertDecryptedOpMetadataIntegrity } from '../../../src/app/op-log/sync/verify-decrypted-op-integrity';

/** The ordinary sync API of the server, as one more device uses it. */

export interface Secrets {
  syncToken: string;
  clientId: string;
  timeZone: string;
}
/** The finished keys that apps have handed over, by salt. Only there during a call. */
export type KeyOf = (salt: string) => Promise<Buffer | undefined>;
/** `isClosed`: its text is not for this server, or an older app has locked it. */
export interface Got {
  op: Operation;
  seq: number;
  isClosed: boolean;
}
export const SYNC_URL = process.env['SYNC_URL'] ?? 'http://127.0.0.1:1901';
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
    private readonly _keyOf: KeyOf,
    private readonly _taskSalt: string,
  ) {}

  /** Everything after `since`, in the server's order. */
  async download(since: number): Promise<{ ops: Got[]; seq: number; isGap: boolean }> {
    const ops: Got[] = [];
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
      for (const { op, serverSeq } of page.ops)
        ops.push({ ...(await this._open(op)), seq: serverSeq });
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

  private async _fetch(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(SYNC_URL + path, {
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

  /** With the salt of the tasks: every app makes the key for it from its password. */
  private async _seal(payload: unknown): Promise<string> {
    const key = await this._keyOf(this._taskSalt);
    if (!key) throw new StopError('Connect the assistant again in the app.');
    const iv = randomBytes(12);
    const lock = createCipheriv('aes-256-gcm', key, iv);
    const text = lock.update(JSON.stringify(payload));
    return Buffer.concat([
      Buffer.from(this._taskSalt, 'base64'),
      iv,
      text,
      lock.final(),
      lock.getAuthTag(),
    ]).toString('base64');
  }

  private async _open(op: SyncOp): Promise<{ op: Operation; isClosed: boolean }> {
    const closed = {
      op: syncOpToOperation({ ...op, payload: null, isPayloadEncrypted: false }),
      isClosed: true,
    };
    // The whole state has logins in it. Not even tried, should an older app's key open it.
    if (FULL_STATE_OP_TYPES.has(op.opType as never) || !op.isPayloadEncrypted)
      return closed;
    const blob = Buffer.from(op.payload as string, 'base64');
    const key =
      blob.length < 44
        ? undefined
        : await this._keyOf(blob.subarray(0, 16).toString('base64'));
    if (!key) return closed;
    let json: string;
    try {
      const open = createDecipheriv('aes-256-gcm', key, blob.subarray(16, 28));
      open.setAuthTag(blob.subarray(-16));
      json = Buffer.concat([
        open.update(blob.subarray(28, -16)),
        open.final(),
      ]).toString();
    } catch {
      return closed;
    }
    const payload = JSON.parse(json);
    assertDecryptedOpMetadataIntegrity(op, payload);
    return {
      op: syncOpToOperation({ ...op, payload, isPayloadEncrypted: false }),
      isClosed: false,
    };
  }
}
