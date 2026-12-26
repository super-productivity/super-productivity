/**
 * What the app and the mailbox server have in common: the copy the assistant reads, a request, and
 * the lock on both. Runs in the browser and in Node, and knows nothing of the rest of the app.
 */

type Entry = Record<string, unknown>;

/** What an assistant may see of a task. A new field of the app stays out until it is added here. */
const TASK_FIELDS = [
  'title',
  'notes',
  'isDone',
  'doneOn',
  'projectId',
  'tagIds',
  'parentId',
  'subTaskIds',
  'dueDay',
  'dueWithTime',
  'deadlineDay',
  'deadlineWithTime',
  'timeEstimate',
  'timeSpent',
  'timeSpentOnDay',
  'priority',
  'created',
  'repeatCfgId',
] as const;

export interface MailboxTask extends Entry {
  id: string;
}
export interface MailboxCopy {
  v: 1;
  /** The person's own day, to answer "what is today" while no app runs. */
  timeZone: string;
  startOfNextDayDiffMs: number;
  at: number;
  tasks: MailboxTask[];
  /** What repeating tasks will add in the next days, made by the app's own rules. */
  upcoming: MailboxTask[];
  projects: Entry[];
  tags: Entry[];
  notes: Entry[];
  repeating: Entry[];
}
/** One call of one tool. The server has filled in ids for what is new, and what was there before. */
export interface MailboxRequest {
  tool: string;
  args: Entry;
}
export interface MailboxResult {
  results: ({ id?: string; error?: string; kept?: string[]; hint?: string } & Entry)[];
}
export interface MailboxKey {
  v: number;
  key: string;
  url: string;
}

const isEmpty = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  v === '' ||
  v === false ||
  v === 0 ||
  (typeof v === 'object' && !Object.keys(v as object).length);

export const tidy = (entry: Entry, fields: readonly string[]): Entry => {
  const out: Entry = {};
  for (const f of fields) if (!isEmpty(entry[f])) out[f] = entry[f];
  return out;
};

const PRIORITIES = [undefined, 'low', 'medium', 'high'];
export const toMailboxTask = (task: object): MailboxTask => {
  const t = task as Entry;
  const out = { id: t['id'] as string, ...tidy(t, TASK_FIELDS) } as MailboxTask;
  if (out['priority'])
    out['priority'] = PRIORITIES[t['priority'] as number] ?? t['priority'];
  return out;
};

const ordered = (v: unknown): unknown =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(
        Object.entries(v)
          .filter(([, x]) => !isEmpty(x))
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : isEmpty(v)
      ? null
      : v;
export const isSame = (a: unknown, b: unknown): boolean =>
  JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

/** A short print of an entry, to notice that somebody changed it. It only travels locked. */
export const printOf = (entry: Entry, without: string[] = []): string => {
  const text = JSON.stringify(
    Object.keys(entry)
      .filter((k) => !without.includes(k) && !isEmpty(entry[k]))
      .sort()
      .map((k) => [k, ordered(entry[k])]),
  );
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ text.charCodeAt(i), 1597334677);
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}.${text.length}`;
};

// ---------------------------------------------------------------- the lock
type Bytes = Uint8Array<ArrayBuffer>;
const IV = 12;

export const toBase64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (text: string): Bytes =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const through = async (
  bytes: Bytes,
  stream: CompressionStream | DecompressionStream,
): Promise<Bytes> =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(stream as TransformStream),
    ).arrayBuffer(),
  );
const importKey = (key: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);

/** AES-256-GCM over gzip. `name` is authenticated: a text can't be passed off as another one. */
export const lock = async (key: string, name: string, value: unknown): Promise<Bytes> => {
  const iv = crypto.getRandomValues(new Uint8Array(IV));
  const text = await through(
    new TextEncoder().encode(JSON.stringify(value)),
    new CompressionStream('gzip'),
  );
  const locked = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) },
    await importKey(key),
    text,
  );
  const out = new Uint8Array(IV + locked.byteLength);
  out.set(iv);
  out.set(new Uint8Array(locked), IV);
  return out;
};
export const unlock = async <T>(key: string, name: string, bytes: Bytes): Promise<T> => {
  const text = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.slice(0, IV),
      additionalData: new TextEncoder().encode(name),
    },
    await importKey(key),
    bytes.slice(IV),
  );
  const json = await through(new Uint8Array(text), new DecompressionStream('gzip'));
  return JSON.parse(new TextDecoder().decode(json)) as T;
};
