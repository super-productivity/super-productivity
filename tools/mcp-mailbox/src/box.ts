import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

/**
 * A trial server that only keeps locked bytes and hands them over. It never gets a key, so there is
 * nothing in this file that could open anything. For test accounts only.
 *
 *   The app (signed in as for sync):  /app/connect /app/wait /app/claim /app/done
 *   An assistant's program:           /box/look /box/ask /box/result /box/heard /box/cancel
 */

const DIR = process.env['MCP_DIR'] ?? '.tmp/mcp-mailbox/box';
const PORT = Number(process.env['MCP_PORT'] ?? 1903);
const SYNC = process.env['SYNC_URL'] ?? 'http://127.0.0.1:1901';
const MAX_BODY = 32 * 1024 * 1024;
const PATIENCE_MS = Number(process.env['MCP_PATIENCE'] ?? 10_000);
const COPY_PATIENCE_MS = 5000;
/** How long a device has the mailbox for itself. A phone can be switched off in the middle. */
const LEASE_MS = Number(process.env['MCP_LEASE'] ?? 120_000);
const POLL_MS = 25_000;
/** Fewer than the app remembers as done. */
const MAX_WAITING = 100;
const MAX_REQUEST = 256 * 1024;
/** All waiting requests of an account together: every look hands them over. */
const MAX_WAITING_BYTES = 3 * 1024 * 1024;
const MAX_LOOKS = 6;
const RESULT_MS = 14 * 86_400_000;
/** An open app asks again at once, so one that was here a moment ago is not away. */
const JUST_NOW_MS = 4000;
/** A read doesn't wait that long for a new copy: it can say that there is something newer. */
const JUST_NOW_TO_READ_MS = 1500;

type Entry = Record<string, unknown>;
interface Request {
  id: string;
  by: string;
  locked: string;
  /** How often a device took it, and which one last. */
  taken: number;
  device?: string;
  /** Its assistant knows that it is waiting. */
  isHeard?: boolean;
}
interface Meta {
  /** The copy's place in the log of changes. */
  seq: number;
  keyId?: string;
  /** Which archives are here. */
  prints: Record<string, string>;
  copyAt?: number;
  /** Changes with every copy and every request, so that a program notices it was not alone. */
  rev: number;
  /** Hash of an assistant's token -> its id, and the copy's key locked with the assistant's own. */
  assistants: Record<string, { id: string; slot?: string }>;
  requests: Request[];
  results: { id: string; by: string; at: number; locked: string }[];
  /** When an app that can do this was last here. */
  seenAt?: number;
  lease?: { device: string; until: number };
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
class HttpError extends Error {
  constructor(readonly code: number) {
    super(String(code));
  }
}

class Account {
  meta: Meta = {
    seq: -1,
    rev: 0,
    prints: {},
    assistants: {},
    requests: [],
    results: [],
  };
  syncToken?: string;
  isCopyWanted = false;
  /** Answers with a copy that are on their way. */
  looks = 0;
  readonly polls = new Map<string, () => void>();
  private readonly _listeners = new Set<() => void>();
  private _turn: Promise<unknown>;

  constructor(readonly user: string) {
    this._turn = this.read('meta').then((m) => {
      if (m) this.meta = JSON.parse(m.toString()) as Meta;
    });
  }
  alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this._turn.then(work);
    this._turn = run.catch(() => undefined);
    return run;
  }
  read(name: string): Promise<Buffer | undefined> {
    return readFile(path.join(DIR, this.user, name)).catch(() => undefined);
  }
  async write(name: string, bytes: string | Uint8Array): Promise<void> {
    const file = path.join(DIR, this.user, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.new`, bytes);
    await rename(`${file}.new`, file);
  }
  save(): Promise<void> {
    return this.write('meta', JSON.stringify(this.meta));
  }
  isFree(device: string): boolean {
    const { lease } = this.meta;
    return !lease || lease.device === device || lease.until < Date.now();
  }
  isAppThere(justNow = JUST_NOW_MS): boolean {
    return this.polls.size > 0 || (this.meta.seenAt ?? 0) > Date.now() - justNow;
  }
  tell(): void {
    for (const f of [...this._listeners]) f();
  }
  wakeApps(): void {
    // They stop waiting to do something, and are still there.
    if (this.polls.size) this.meta.seenAt = Date.now();
    for (const wake of [...this.polls.values()]) wake();
  }
  /** Until an app has reported something, or for this long. */
  news(ms: number): Promise<void> {
    return new Promise((done) => {
      const end = (): void => {
        clearTimeout(timer);
        this._listeners.delete(end);
        done();
      };
      const timer = setTimeout(end, Math.max(0, Math.min(1000, ms)));
      this._listeners.add(end);
    });
  }
}

const accounts = new Map<string, Account>();
const accountOf = (user: string): Account => {
  const account = accounts.get(user) ?? new Account(user);
  accounts.set(user, account);
  return account;
};

// ---------------------------------------------------------------- the app
const latestSeq = async (token: string, user: string): Promise<number> => {
  const response = await fetch(`${SYNC}/api/sync/status`, {
    headers: {
      authorization: `Bearer ${token}`,
      ['x-forwarded-for']: `10.${createHash('sha256').update(user).digest().subarray(0, 3).join('.')}`,
    },
  });
  if (!response.ok) throw new HttpError(response.status === 429 ? 429 : 401);
  return ((await response.json()) as { latestSeq: number }).latestSeq;
};
/** Only the sync server can say whose sign-in this is. Remembered for ten minutes. */
const signIns = new Map<string, { user: string; until: number }>();
const signedIn = async (token: string): Promise<Account> => {
  let known = signIns.get(sha(token));
  if (!known || known.until < Date.now()) {
    await latestSeq(token, token);
    const { userId } = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    ) as { userId: number };
    known = { user: String(userId), until: Date.now() + 600_000 };
    signIns.set(sha(token), known);
  }
  const account = accountOf(known.user);
  account.syncToken = token;
  return account;
};

const app: Record<string, (account: Account, body: Entry) => Promise<unknown>> = {
  /** Which assistants there are: hashes of their tokens. Whoever isn't in it is cut off at once. */
  connect: (account, body) =>
    account.alone(async () => {
      const { assistants, slots, isNewKey, newKeyId } = body as {
        newKeyId: string;
        assistants: { id: string; tokenHash: string }[];
        slots: Record<string, string>;
        isNewKey: boolean;
      };
      account.meta.assistants = Object.fromEntries(
        assistants.map(({ id, tokenHash }) => [tokenHash, { id, slot: slots[id] }]),
      );
      account.meta.keyId = newKeyId;
      if (isNewKey) {
        // Nobody can open the old ones any more. The app has emptied the mailbox before.
        account.meta.requests = [];
        account.meta.results = [];
        account.meta.seq = -1;
        account.meta.prints = {};
        await rm(path.join(DIR, account.user), { recursive: true, force: true });
      }
      await account.save();
      return {};
    }),
  /** Answers as soon as there is something to do, or after a while. An open call = an open app. */
  wait: async (account, { device }) => {
    await account.alone(async () => undefined);
    const id = String(device);
    const { meta } = account;
    const isDue = (): boolean => meta.requests.length > 0 && account.isFree(id);
    const answer = (): Entry => ({
      isWaiting: isDue(),
      isCopyOld: account.isCopyWanted,
    });
    meta.seenAt = Date.now();
    if (isDue() || account.isCopyWanted) return answer();
    await new Promise<void>((done) => {
      const end = (): void => {
        clearTimeout(timer);
        if (account.polls.get(id) === end) account.polls.delete(id);
        done();
      };
      const left = (meta.lease?.until ?? 0) - Date.now();
      const isHeld = meta.requests.length > 0 && left > 0;
      const timer = setTimeout(end, isHeld ? Math.min(left + 50, POLL_MS) : POLL_MS);
      account.polls.get(id)?.();
      account.polls.set(id, end);
    });
    meta.seenAt = Date.now();
    return answer();
  },
  /** The whole mailbox for one device, so that two never do the same and the order stays. */
  claim: (account, { device }) =>
    account.alone(async () => {
      const { meta } = account;
      const id = String(device);
      if (!meta.requests.length || !account.isFree(id)) return { requests: [] };
      meta.lease = { device: id, until: Date.now() + LEASE_MS };
      meta.seenAt = Date.now();
      const requests = meta.requests.slice(0, 100);
      const answer = requests.map((r) => ({
        id: r.id,
        locked: r.locked,
        isAgain: r.taken > 0,
        isElsewhere: r.taken > 0 && r.device !== id,
      }));
      for (const r of requests) Object.assign(r, { taken: r.taken + 1, device: id });
      await account.save();
      return { requests: answer };
    }),
  /** The results and the copy that has them in it come together. */
  done: (account, body) =>
    account.alone(async () => {
      const { device, seq, done, parts, prints } = body as {
        prints: Record<string, string>;
        device: string;
        seq: number;
        done: { id: string; locked: string }[];
        parts: Record<string, string>;
      };
      const { meta } = account;
      meta.seenAt = Date.now();
      if (seq >= meta.seq) {
        // A copy must not refer to an archive that isn't here.
        for (const [name, print] of Object.entries(prints))
          if (!parts[name] && meta.prints[name] !== print) throw new HttpError(428);
        meta.prints = prints;
        for (const [name, text] of Object.entries(parts))
          if (/^(live|archiveYoung|archiveOld)$/.test(name))
            await account.write(name, Buffer.from(text, 'base64'));
        meta.seq = seq;
        meta.copyAt = Date.now();
        account.isCopyWanted = false;
      } else if (done.length) throw new HttpError(409);
      for (const { id, locked } of done) {
        const request = meta.requests.find((r) => r.id === id);
        if (!request) continue;
        meta.requests = meta.requests.filter((r) => r !== request);
        meta.results.push({ id, by: request.by, at: Date.now(), locked });
      }
      const oldest = Date.now() - RESULT_MS;
      meta.results = meta.results.filter((r) => r.at > oldest);
      if (done.length && meta.lease?.device === device) meta.lease = undefined;
      meta.rev++;
      await account.save();
      account.tell();
      return {};
    }),
};

// ---------------------------------------------------------------- an assistant's program
/** 0: the copy is the newest. Undefined: nobody could be asked. */
const isBehind = async ({
  syncToken,
  user,
  meta,
}: Account): Promise<number | undefined> => {
  const latest = syncToken
    ? await latestSeq(syncToken, user).catch(() => undefined)
    : undefined;
  return latest === undefined ? undefined : latest > meta.seq ? latest : 0;
};

const box: Record<
  string,
  (account: Account, body: Entry, me: { id: string; slot?: string }) => Promise<unknown>
> = {
  /** Everything a program needs for one answer. An open app is asked for a new copy first. */
  look: async (account, { parts }, me) => {
    let latest = await isBehind(account);
    const until = Date.now() + COPY_PATIENCE_MS;
    if (latest && account.isAppThere(JUST_NOW_TO_READ_MS)) {
      account.isCopyWanted = true;
      account.wakeApps();
      while (
        account.meta.seq < latest &&
        account.isAppThere(JUST_NOW_TO_READ_MS) &&
        Date.now() < until
      )
        await account.news(until - Date.now());
      if (account.meta.seq >= latest) latest = 0;
    }
    return account.alone(async () => {
      const { meta } = account;
      const bytes: Record<string, string | undefined> = {};
      for (const name of (Array.isArray(parts) ? parts : []) as string[])
        if (/^(live|archiveYoung|archiveOld)$/.test(name))
          bytes[name] = (await account.read(name))?.toString('base64');
      return {
        slot: me.slot,
        parts: bytes,
        rev: meta.rev,
        isBehind: latest === undefined ? undefined : latest > meta.seq,
        isAppThere: account.isAppThere() || (meta.lease?.until ?? 0) > Date.now(),
        seenAt: meta.seenAt,
        requests: meta.requests.map(({ id, locked, taken, by, isHeard }) => ({
          id,
          locked,
          isBegun: taken > 0,
          isLost: by === me.id && !isHeard,
        })),
        results: meta.results
          .filter((r) => r.by === me.id)
          .map(({ id, locked }) => ({ id, locked })),
      };
    });
  },
  /** `rev` is what the program has seen. If somebody was faster, it has to look again. */
  ask: (account, { id, locked, rev }, me) =>
    account.alone(async () => {
      const { meta } = account;
      if (typeof id !== 'string' || typeof locked !== 'string') throw new HttpError(400);
      if (meta.requests.some((r) => r.id === id) || meta.results.some((r) => r.id === id))
        return {};
      if (rev !== meta.rev) throw new HttpError(409);
      if (locked.length > MAX_REQUEST) throw new HttpError(413);
      const waiting = meta.requests.reduce((n, r) => n + r.locked.length, locked.length);
      if (meta.requests.length >= MAX_WAITING || waiting > MAX_WAITING_BYTES)
        throw new HttpError(507);
      meta.requests.push({ id, by: me.id, locked, taken: 0 });
      meta.rev++;
      await account.save();
      account.wakeApps();
      return {};
    }),
  /** Waits for an open app. Without one there is nothing to wait for. */
  result: async (account, { id }, me) => {
    const until = Date.now() + PATIENCE_MS;
    const find = (): Meta['results'][number] | undefined =>
      account.meta.results.find((r) => r.id === id && r.by === me.id);
    const isHopeful = (): boolean =>
      account.isAppThere() || (account.meta.lease?.until ?? 0) > Date.now();
    while (!find() && isHopeful() && Date.now() < until)
      await account.news(until - Date.now());
    return {
      locked: find()?.locked,
      isAppThere: isHopeful(),
      seenAt: account.meta.seenAt,
    };
  },
  /** Only now: an outcome that never arrived has to be told again. */
  heard: (account, { ids }, me) =>
    account.alone(async () => {
      const { meta } = account;
      const list = Array.isArray(ids) ? ids : [];
      meta.results = meta.results.filter((r) => r.by !== me.id || !list.includes(r.id));
      for (const r of meta.requests)
        if (r.by === me.id && list.includes(r.id)) r.isHeard = true;
      await account.save();
      return {};
    }),
  cancel: (account, { ids }) =>
    account.alone(async () => {
      const { meta } = account;
      const list = Array.isArray(ids) ? ids : [];
      const cancelled = meta.requests.filter((r) => !r.taken && list.includes(r.id));
      meta.requests = meta.requests.filter((r) => !cancelled.includes(r));
      if (cancelled.length) meta.rev++;
      await account.save();
      return { cancelled: cancelled.map((r) => r.id) };
    }),
};

// ---------------------------------------------------------------- HTTP
const readBody = async (req: IncomingMessage, max = MAX_BODY): Promise<Entry> => {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > max) throw new HttpError(413);
    parts.push(part);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (body && typeof body === 'object') return body as Entry;
  } catch {
    // Falls through to the same answer.
  }
  throw new HttpError(400);
};

const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const reply = (code: number, body?: unknown): void => {
    res.writeHead(code, {
      ['content-type']: 'application/json',
      ['access-control-allow-origin']: '*',
      ['access-control-allow-headers']: 'authorization, content-type',
    });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return reply(204);
  if (req.url === '/health') return reply(200, {});
  if (req.method !== 'POST') return reply(405);
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  const [, side, route] = /^\/(app|box)\/(\w+)$/.exec(req.url ?? '') ?? [];
  if (!token) return reply(401);
  if (side === 'app' && Object.hasOwn(app, route)) {
    const account = await signedIn(token);
    const body = await readBody(req);
    // Its key was replaced on another device: it has to sync before it goes on.
    await account.alone(async () => undefined);
    if (route !== 'connect' && body['keyId'] !== account.meta.keyId)
      throw new HttpError(412);
    // A device that is gone must not count as an open app.
    if (route === 'wait')
      res.on('close', () => {
        if (!res.writableFinished) account.polls.get(String(body['device']))?.();
      });
    return reply(200, await app[route](account, body));
  }
  if (side === 'box' && Object.hasOwn(box, route)) {
    const user = /^sp_box_(\d+)_/.exec(token)?.[1];
    if (!user) return reply(401);
    const account = accountOf(user);
    await account.alone(async () => undefined);
    const me = account.meta.assistants[sha(token)];
    if (!me) {
      if (!Object.keys(account.meta.assistants).length && !account.polls.size)
        accounts.delete(user);
      return reply(401);
    }
    const body = await readBody(req, 2 * MAX_REQUEST);
    if (route !== 'look') return reply(200, await box[route](account, body, me));
    if (account.looks >= MAX_LOOKS) return reply(429);
    account.looks++;
    res.on('close', () => account.looks--);
    // Somebody who reads slowly must not keep a place for ever.
    res.setTimeout(60_000, () => res.destroy());
    return reply(200, await box[route](account, body, me));
  }
  return reply(404);
};

createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    const code = error instanceof HttpError ? error.code : 500;
    if (code === 500) process.stderr.write(`${(error as Error)?.stack}\n`);
    if (!res.headersSent) res.writeHead(code, { ['access-control-allow-origin']: '*' });
    res.end();
  });
}).listen(PORT, '127.0.0.1', () =>
  process.stdout.write(`Box trial: http://127.0.0.1:${PORT}\n`),
);
