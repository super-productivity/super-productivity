import { decryptBatch, encryptBatch } from '@sp/sync-core';
import type { SyncCredentialStorePort } from '@sp/sync-providers/credential-store';
import {
  SUPER_SYNC_DEFAULT_BASE_URL,
  type SuperSyncPrivateCfg,
} from '@sp/sync-providers/super-sync';
import { DecryptError, DecryptNoPasswordError } from '../op-log/core/errors/sync-errors';
import type { OperationSyncCapable } from '../op-log/sync-providers/provider.interface';
import { Answer, Question } from './core/kernel';
import { pack, unpack } from './core/pack';

/** As many rows as the server takes at once. */
export const MAX_ROWS = 1000;

/** Where a device is in an account: the version, and the proof that the server knows it. */
interface Cursor {
  since: number;
  mark?: string;
}

interface WireAnswer {
  life: string;
  isFromStart: boolean;
  landed: number[] | null;
  news: [id: string, version: number, blob: string][];
  cursor: number;
  mark: string;
  more: boolean;
  time: number;
}

export type FieldSyncProvider = OperationSyncCapable & {
  exchangeFieldRows?(body: object): Promise<unknown>;
  isOtherAccount?(): Promise<boolean>;
  askFieldMove?(clientId: string): Promise<unknown>;
};

/** For test accounts on a server of one's own, until there is a decision. */
export const refuseProduction = async (provider: FieldSyncProvider): Promise<void> => {
  const { privateCfg } = provider as unknown as {
    privateCfg: SyncCredentialStorePort<string, SuperSyncPrivateCfg>;
  };
  const url = (await privateCfg.load())?.baseUrl || SUPER_SYNC_DEFAULT_BASE_URL;
  if (/(^|\.)super-productivity\.com$/i.test(new URL(url).hostname))
    throw new Error('The field sync trial does not talk to the production server');
};

export interface AskOptions {
  provider: FieldSyncProvider;
  clientId: string;
  key: string | undefined;
  /** The name of the account's next life, if the rows replace everything it has. */
  nextLife?: string;
  /** The account's old log ends here, and its last rows take its place. */
  endsLogAt?: number;
  onUndecryptable?: (count: number) => void;
  onAnswer?: (time: number, askedAt: number, answeredAt: number, head: number) => void;
}

/**
 * One request to the server. It sees an id, a version and a size per row. The id is also
 * inside the encrypted text, so that the server cannot hand out one row as another.
 */
export const askServer = async (
  { life, cursor, rows, replaces }: Question,
  { provider, clientId, key, nextLife, endsLogAt, onUndecryptable, onAnswer }: AskOptions,
): Promise<Answer> => {
  if (!provider.exchangeFieldRows)
    throw new Error('Field sync only works with SuperSync');
  if (rows.length && !key) throw new Error('Nothing is sent without encryption');
  const blobs = rows.length
    ? await encryptBatch(
        rows.map(({ id, row }) => JSON.stringify([id, pack(row)])),
        key!,
      )
    : [];
  const { since, mark } = (cursor as Cursor | undefined) ?? { since: 0 };
  const askedAt = Date.now();
  const answer = (await provider.exchangeFieldRows({
    clientId,
    ...(life ? { life } : {}),
    since,
    ...(mark ? { mark } : {}),
    rows: rows.map(({ id, version }, i) => [id, version, blobs[i]]),
    ...(replaces ? { replaces: { ...replaces, life: nextLife } } : {}),
    ...(replaces && endsLogAt !== undefined ? { endsLogAt } : {}),
  })) as WireAnswer;
  if (!answer?.life || !Array.isArray(answer.news))
    throw new Error('The server does not know field sync');
  onAnswer?.(
    answer.time,
    askedAt,
    Date.now(),
    Math.max(answer.cursor, ...(answer.landed ?? [])),
  );
  return {
    life: answer.life,
    isFromStart: answer.isFromStart,
    versions: answer.landed,
    page: await open(answer.news, key, onUndecryptable),
    cursor: { since: answer.cursor, mark: answer.mark } satisfies Cursor,
    more: answer.more,
  };
};

const open = async (
  news: WireAnswer['news'],
  key: string | undefined,
  onUndecryptable?: (count: number) => void,
): Promise<Answer['page']> => {
  if (!news.length) return [];
  if (!key) throw new DecryptNoPasswordError('The rows of this account are encrypted');
  let texts: string[];
  try {
    texts = await decryptBatch(
      news.map(([, , blob]) => blob),
      key,
    );
  } catch (e) {
    onUndecryptable?.(news.length);
    throw new DecryptError('Could not decrypt the rows of this account', e);
  }
  return news.map(([id, version], i) => {
    const [inside, row] = JSON.parse(texts[i]) as [string, ReturnType<typeof pack>];
    if (inside !== id) throw new DecryptError('A row came under the name of another');
    return { id, version, row: unpack(row) };
  });
};
