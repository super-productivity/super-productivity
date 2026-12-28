/**
 * What the app and the sync server share for an assistant that reads and changes tasks while no
 * app is open: the locked copy, a locked request, and the lock on both. Runs in browsers and Node.
 *
 * The server only opens these in memory, with a key that comes with the assistant's own token.
 * It passes on fields that it doesn't know, so a new app needs no new server.
 */

export type AssistantEntry = Record<string, unknown>;

export interface AssistantTask extends AssistantEntry {
  id: string;
}

/** Lists of entries in the copy. A later part replaces entries by id and names the ones gone. */
export interface AssistantLists {
  tasks: AssistantTask[];
  projects: AssistantEntry[];
  tags: AssistantEntry[];
  notes: AssistantEntry[];
  repeating: AssistantEntry[];
}

export interface AssistantCopy extends Partial<AssistantLists> {
  v: 1;
  at: number;
  /** The person's own day, to know what today is while no app runs. */
  timeZone: string;
  startOfNextDayDiffMs: number;
  /** What repeating tasks will add in the next days, made by the app's own rules. */
  upcoming?: AssistantTask[];
  /** Why nothing may be planned with a time, or for a day: it would go into a calendar. */
  noTime: string;
  noDay: string;
  /** Why a title must not change: tracked time goes into a calendar under it. */
  noTitle?: string;
  /** The person's setting: a task that is worked on today is planned for today. */
  plansTracked?: boolean;
  /** In later parts only: ids that are gone. */
  gone?: Partial<Record<keyof AssistantLists, string[]>>;
}

/** One call of one tool, with ids for what is new and `was`: what the assistant saw. */
export interface AssistantRequest {
  tool: string;
  args: AssistantEntry;
  at: number;
}

export interface AssistantResult {
  results: {
    id?: string;
    /** Nothing of it was done. */
    error?: string;
    /** Fields that somebody changed since, which stay as they are. */
    kept?: string[];
    /** Done, but not quite as asked. */
    hint?: string;
  }[];
}

const isEmpty = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  v === '' ||
  v === false ||
  v === 0 ||
  (typeof v === 'object' && !Object.keys(v as object).length);

/** Only these fields, and only those with a value. */
export const pickFilled = (
  entry: AssistantEntry,
  fields: readonly string[],
): AssistantEntry => {
  const out: AssistantEntry = {};
  for (const f of fields) if (!isEmpty(entry[f])) out[f] = entry[f];
  return out;
};

const ordered = (v: unknown): unknown =>
  isEmpty(v)
    ? null
    : typeof v === 'object' && !Array.isArray(v)
      ? Object.entries(v as object)
          .filter(([, x]) => !isEmpty(x))
          .sort(([a], [b]) => (a < b ? -1 : 1))
      : v;

/** Empty, missing, zero and false count as the same. */
export const isSameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));

/** A short print of an entry, to notice a change. It only travels locked. */
export const printOfEntry = (entry: AssistantEntry, without: string[] = []): string => {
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

// Raw HTML tags the note sanitizer keeps and the browser loads on render.
// Table parts load their `background` attribute, which the sanitizer allows.
const AUTOLOAD_TAG =
  /<(?=\/?(?:img|picture|source|video|audio|track|image|input|table|thead|tbody|tfoot|tr|td|th)\b)/gi;

/**
 * Anyone who can steer an assistant (a web page it reads, a leaked token, the
 * server) writes these notes. A remote image would load the moment the task
 * is opened, telling the sender the user's IP and that it was read. Markdown
 * images become plain links; media tags are shown as text.
 */
export const neutralizeAutoloadMedia = (notes: string): string =>
  // `!+`: dropping one `!` of `!![` would leave a working `![`.
  notes.replace(/!+\[/g, '[').replace(AUTOLOAD_TAG, '&lt;');

/**
 * Titles are plain text, but some places of the app show them as HTML. With a blank behind it, `<`
 * starts no tag anywhere, and the title still reads the same.
 */
export const neutralizeTitle = (title: string): string => title.replace(/<(?=\S)/g, '< ');

// ---------------------------------------------------------------- the lock
type Bytes = Uint8Array<ArrayBuffer>;
const IV_BYTES = 12;
/** Enough for 10,000 open and 20,000 archived tasks with notes. */
const MAX_OPEN_BYTES = 32 * 1024 * 1024;

/** How much may still be unpacked, shared by all that is opened for one answer. */
export interface UnpackBudget {
  bytes: number;
}

export const toBase64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (text: string): Bytes =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Stops at the limit, so a small locked text can't unpack to something huge. */
const through = async (
  bytes: Bytes,
  stream: CompressionStream | DecompressionStream,
  budget: UnpackBudget = { bytes: Infinity },
): Promise<Bytes> => {
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(stream as unknown as TransformStream<Uint8Array, Uint8Array>)
    .getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    budget.bytes -= value.length;
    if (budget.bytes < 0) {
      await reader.cancel();
      throw new Error('Too large');
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const importKey = (key: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', fromBase64(key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);

/** AES-256-GCM over gzip. `name` is authenticated: one text can't be passed off as another. */
export const lockForAssistant = async (
  key: string,
  name: string,
  value: unknown,
): Promise<string> => {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const locked = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) },
    await importKey(key),
    await through(
      new TextEncoder().encode(JSON.stringify(value)),
      new CompressionStream('gzip'),
    ),
  );
  const out = new Uint8Array(IV_BYTES + locked.byteLength);
  out.set(iv);
  out.set(new Uint8Array(locked), IV_BYTES);
  return toBase64(out);
};

export const unlockForAssistant = async <T>(
  key: string,
  name: string,
  locked: string,
  budget: UnpackBudget = { bytes: MAX_OPEN_BYTES },
): Promise<T> => {
  const bytes = fromBase64(locked);
  const text = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: bytes.slice(0, IV_BYTES),
      additionalData: new TextEncoder().encode(name),
    },
    await importKey(key),
    bytes.slice(IV_BYTES),
  );
  const json = await through(
    new Uint8Array(text),
    new DecompressionStream('gzip'),
    budget,
  );
  return JSON.parse(new TextDecoder().decode(json)) as T;
};

export const newUnpackBudget = (): UnpackBudget => ({ bytes: MAX_OPEN_BYTES });

export const newAssistantKey = (): string =>
  toBase64(crypto.getRandomValues(new Uint8Array(32)));

/** Tells keys apart without giving one away. */
export const assistantKeyId = async (key: string): Promise<string> =>
  toBase64(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`key id ${key}`)),
    ),
  ).slice(0, 22);
