import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { handleMcpMessage, McpToolResult } from '../../../electron/mcp/mcp-protocol';
import { toTaskSummary } from '../../../electron/mcp/mcp-tool-kit';
import {
  fromBase64,
  lock,
  MailboxCopy,
  MailboxRequest,
  MailboxResult,
  MailboxTask,
  toBase64,
  unlock,
} from '../../../src/app/features/tasks/agent-mailbox/mailbox-model';
import { DEFINITIONS, whatIsWrong } from './definitions';
import { Seen, ToolError, View } from './view';

/**
 * A trial of an MCP server that never gets the encryption password. For test accounts only.
 *
 *   The app (signed in as for sync):  /app/connect  /app/wait  /app/claim  /app/done  /app/disconnect
 *   The assistant:                    /mcp
 *
 * It stores the locked copy, the locked requests and their locked results. The key to them is
 * stored locked with the assistant's token, so it can only be opened while an assistant calls.
 */

const DIR = process.env['MCP_DIR'] ?? '.tmp/mcp-mailbox/data';
const PORT = Number(process.env['MCP_PORT'] ?? 1902);
const SYNC = process.env['SYNC_URL'] ?? 'http://127.0.0.1:1901';
const MAX_BODY = 32 * 1024 * 1024;
/** How long a call waits for an open app before it says "waiting". */
const PATIENCE_MS = Number(process.env['MCP_PATIENCE'] ?? 10_000);
/** How long a device has the mailbox for itself. A phone can be switched off in the middle. */
const LEASE_MS = Number(process.env['MCP_LEASE'] ?? 120_000);
const POLL_MS = 25_000;
const MAX_WAITING = 500;
const REPEAT_WINDOW_MS = 120_000;
/** An open app asks again at once, so one that was here a moment ago is not away. */
const JUST_NOW_MS = 4000;
const COPY_PATIENCE_MS = 5000;

type Entry = Record<string, unknown>;
interface StoredRequest {
  id: string;
  at: number;
  locked: string;
  /** How often a device took it. */
  taken: number;
  /** The device that took it last. */
  by?: string;
}
interface Meta {
  /** The copy's place in the log of changes. */
  seq: number;
  copyAt?: number;
  /** Hash of an assistant's token -> the key, locked with the token itself. */
  grants: Record<string, string>;
  requests: StoredRequest[];
  /** What came of a request, until the assistant has heard it. */
  results: { id: string; at: number; locked: string }[];
  /** When an app that can do this was last here. */
  seenAt?: number;
  lease?: { device: string; until: number };
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const keyOf = (token: string): string =>
  createHash('sha256').update(`mailbox key ${token}`).digest('base64');

class Account {
  meta: Meta = { seq: -1, grants: {}, requests: [], results: [] };
  /** The app's sign-in for sync. In a product this server is the sync server and needs none. */
  syncToken?: string;
  isCopyWanted = false;
  readonly polls = new Map<string, () => void>();
  readonly listeners = new Set<() => void>();
  /** Answers that were on their way when the assistant hung up. */
  readonly unheard = new Map<string, { at: number; request: string }>();
  private _turn: Promise<unknown> = Promise.resolve();
  private readonly _loaded: Promise<void>;

  constructor(readonly user: string) {
    this._loaded = this.read('meta').then((m) => {
      if (m) this.meta = JSON.parse(m.toString()) as Meta;
    });
  }

  /** One after the other, as each request builds on the ones before it. */
  alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this._turn.then(() => this._loaded).then(work);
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
  /** Is an app open, as far as one can know? */
  isAppThere(): boolean {
    return this.polls.size > 0 || (this.meta.seenAt ?? 0) > Date.now() - JUST_NOW_MS;
  }
  tell(): void {
    for (const f of [...this.listeners]) f();
  }
  /** Until an app has reported something, or for this long. */
  news(ms: number): Promise<void> {
    return new Promise((done) => {
      const end = (): void => {
        clearTimeout(timer);
        this.listeners.delete(end);
        done();
      };
      const timer = setTimeout(end, Math.max(0, Math.min(1000, ms)));
      this.listeners.add(end);
    });
  }
  /** Is the mailbox free for this device? */
  isFree(device: string): boolean {
    const { lease } = this.meta;
    return !lease || lease.device === device || lease.until < Date.now();
  }
}

const accounts = new Map<string, Account>();
const accountOf = (user: string): Account => {
  const account = accounts.get(user) ?? new Account(user);
  accounts.set(user, account);
  return account;
};

// ---------------------------------------------------------------- the app
/** Only the sync server can say whose sign-in this is. Remembered for ten minutes. */
const signIns = new Map<string, { user: string; until: number }>();
const askStatus = async (token: string, user = ''): Promise<{ latestSeq: number }> => {
  const response = await fetch(`${SYNC}/api/sync/status`, {
    headers: {
      authorization: `Bearer ${token}`,
      ['x-forwarded-for']: `10.${createHash('sha256').update(user).digest().subarray(0, 3).join('.')}`,
    },
  });
  if (!response.ok) throw new HttpError(response.status === 429 ? 429 : 401);
  return response.json() as Promise<{ latestSeq: number }>;
};
class HttpError extends Error {
  constructor(readonly code: number) {
    super(String(code));
  }
}
const signedIn = async (token: string): Promise<Account> => {
  let known = signIns.get(sha(token));
  if (!known || known.until < Date.now()) {
    await askStatus(token, token);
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
  /** The one moment when the app sends the key in the open. It is only stored locked. */
  connect: (account, { key }) =>
    account.alone(async () => {
      const token = `sp_mcp_${account.user}_${randomBytes(32).toString('base64url')}`;
      account.meta.grants[sha(token)] = toBase64(await lock(keyOf(token), 'key', key));
      await account.save();
      return { token };
    }),
  disconnect: (account) =>
    account.alone(async () => {
      await rm(path.join(DIR, account.user), { recursive: true, force: true });
      accounts.delete(account.user);
      return {};
    }),
  /** Answers as soon as there is something to do, or after a while. An open call = an open app. */
  wait: async (account, { device }) => {
    await account.alone(async () => undefined);
    const isDue = (): boolean =>
      account.meta.requests.length > 0 && account.isFree(device as string);
    account.meta.seenAt = Date.now();
    const answer = (): Entry => ({
      isWaiting: isDue(),
      isCopyOld: account.isCopyWanted,
    });
    if (isDue() || account.isCopyWanted) return answer();
    await new Promise<void>((done) => {
      const end = (): void => {
        clearTimeout(timer);
        if (account.polls.get(device as string) === end)
          account.polls.delete(device as string);
        done();
      };
      const left = (account.meta.lease?.until ?? 0) - Date.now();
      const until =
        account.meta.requests.length && left > 0 ? Math.min(left + 50, POLL_MS) : POLL_MS;
      const timer = setTimeout(end, until);
      account.polls.get(device as string)?.();
      account.polls.set(device as string, end);
    });
    account.meta.seenAt = Date.now();
    return answer();
  },
  /** The whole mailbox for one device, so that two never do the same and the order stays. */
  claim: (account, { device }) =>
    account.alone(async () => {
      const { meta } = account;
      if (!meta.requests.length || !account.isFree(device as string))
        return { requests: [] };
      meta.lease = { device: device as string, until: Date.now() + LEASE_MS };
      meta.seenAt = Date.now();
      const requests = meta.requests.slice(0, 100);
      const answer = requests.map(({ id, locked, taken, by }) => ({
        id,
        locked,
        isAgain: taken > 0,
        isElsewhere: taken > 0 && by !== device,
      }));
      for (const r of requests) Object.assign(r, { taken: r.taken + 1, by: device });
      await account.save();
      return { requests: answer };
    }),
  /** The results and the copy that has them in it come together. */
  done: (account, body) =>
    account.alone(async () => {
      const { device, seq, done, parts } = body as {
        device: string;
        seq: number;
        done: { id: string; locked: string }[];
        parts: Record<string, string>;
      };
      const { meta } = account;
      meta.seenAt = Date.now();
      // Somebody slower than another device: what it knows is old. Its results count all the same.
      if (seq >= meta.seq) {
        for (const [name, text] of Object.entries(parts))
          if (/^(live|archiveYoung|archiveOld)$/.test(name))
            await account.write(name, fromBase64(text));
        meta.seq = seq;
        meta.copyAt = Date.now();
        account.isCopyWanted = false;
      } else if (done.length) throw new HttpError(409);
      for (const { id, locked } of done) {
        if (!meta.requests.some((r) => r.id === id)) continue;
        meta.requests = meta.requests.filter((r) => r.id !== id);
        meta.results.push({ id, at: Date.now(), locked });
      }
      if (done.length && meta.lease?.device === device) meta.lease = undefined;
      await account.save();
      account.tell();
      return {};
    }),
};

// ---------------------------------------------------------------- the assistant
const timed = <T>(name: string, work: () => Promise<T>): Promise<T> => {
  const from = performance.now();
  return work().finally(() => (lastTimes[name] = performance.now() - from));
};
const lastTimes: Record<string, number> = {};

class Call {
  constructor(
    readonly account: Account,
    readonly key: string,
  ) {}

  static async open(token: string): Promise<Call | undefined> {
    const user = /^sp_mcp_(\d+)_/.exec(token)?.[1];
    if (!user) return undefined;
    const account = accountOf(user);
    await account.alone(async () => undefined);
    const locked = account.meta.grants[sha(token)];
    return locked
      ? new Call(account, await unlock<string>(keyOf(token), 'key', fromBase64(locked)))
      : undefined;
  }

  async view(withArchive: boolean): Promise<View> {
    const part = async <T>(name: string, or: T): Promise<T> => {
      const bytes = await this.account.read(name);
      return bytes ? unlock<T>(this.key, name, new Uint8Array(bytes)) : or;
    };
    const copy = await part<MailboxCopy | undefined>('live', undefined);
    if (!copy)
      throw new ToolError('No app has left a copy yet. Open Super Productivity once.');
    const archive = withArchive
      ? [
          ...(await part<MailboxTask[]>('archiveOld', [])),
          ...(await part<MailboxTask[]>('archiveYoung', [])),
        ]
      : [];
    const view = new View(copy, archive);
    for (const { request } of await this.requests()) view.expect(request);
    return view;
  }

  requests(): Promise<{ id: string; at: number; request: MailboxRequest }[]> {
    return Promise.all(
      this.account.meta.requests.map(async ({ id, at, locked }) => ({
        id,
        at,
        request: await unlock<MailboxRequest>(
          this.key,
          `request ${id}`,
          fromBase64(locked),
        ),
      })),
    );
  }

  /** If somebody has changed something since the copy, an open app can send a new one first. */
  private async _freshen(): Promise<void> {
    const { account } = this;
    if (!account.syncToken || !account.isAppThere()) return;
    const latest = (await latestSeq(account.syncToken, account.user)) ?? 0;
    const until = Date.now() + COPY_PATIENCE_MS;
    if (latest <= account.meta.seq) return;
    account.isCopyWanted = true;
    for (const wake of [...account.polls.values()]) wake();
    while (account.meta.seq < latest && account.isAppThere() && Date.now() < until)
      await account.news(until - Date.now());
  }

  async run(tool: string, args: Entry, repeats?: string): Promise<Entry> {
    await this._freshen();
    const isRead =
      /^(find_tasks|get_tasks|list_projects_and_tags|waiting_requests)$/.test(tool) ||
      (tool === 'notes' && !args['id'] && !args['content']) ||
      (tool === 'repeating_tasks' && !args['id'] && !args['settings']);
    if (isRead)
      return this.account.alone(async () => ({
        ...(tool === 'waiting_requests'
          ? await this._waiting((args['cancel'] ?? []) as string[])
          : read(
              tool,
              args,
              await timed('open', () =>
                this.view(
                  tool === 'get_tasks' ||
                    /archived|all/.test(String(args['source'] ?? '')),
                ),
              ),
            )),
        ...(await this._about()),
      }));

    const { id, ids } = repeats
      ? { id: repeats, ids: [] }
      : await this.account.alone(async () => {
          const { meta } = this.account;
          if (meta.requests.length >= MAX_WAITING)
            throw new ToolError(
              'Too many changes are waiting. The person has to open the app first.',
            );
          const view = await this.view(tool === 'restore_tasks');
          const request = view.prepare(tool, args);
          const newId = randomBytes(12).toString('base64url');
          const locked = toBase64(await lock(this.key, `request ${newId}`, request));
          meta.requests.push({ id: newId, at: Date.now(), locked, taken: 0 });
          await this.account.save();
          for (const wake of [...this.account.polls.values()]) wake();
          const list = (request.args['tasks'] ?? [request.args]) as Entry[];
          return { id: newId, ids: list.map((x) => x['id']).filter(Boolean) };
        });
    const result = await this._resultOf(id);
    const about = await this.account.alone(() => this._about());
    if (result) {
      const bad = result.results.filter((r) => r.error || r.kept || r.hint);
      const failed = bad.filter((r) => r.error).length;
      return {
        ...about,
        status: !bad.length
          ? 'done'
          : failed === result.results.length
            ? 'refused'
            : 'partly',
        ids: result.results.map((r) => r.id).filter(Boolean),
        ...(bad.length ? { problems: bad.map(inWords) } : {}),
      };
    }
    return {
      ...about,
      status: 'waiting',
      request: id,
      ids,
      note: `This has NOT happened yet. ${this._whoIsThere()}`,
    };
  }

  private _whoIsThere(): string {
    const { meta } = this.account;
    if (this.account.isAppThere() || (meta.lease && meta.lease.until > Date.now()))
      return 'An app is open and has been told, but has not confirmed it.';
    const since = meta.seenAt ? ` since ${new Date(meta.seenAt).toISOString()}` : '';
    return (
      `No app that can do it has been open${since}. It will happen when the person opens Super ` +
      'Productivity in a version that knows assistants. Older versions do not carry it out.'
    );
  }

  /** Waits for an open app. Without one there is nothing to wait for. */
  private async _resultOf(id: string): Promise<MailboxResult | undefined> {
    const until = Date.now() + PATIENCE_MS;
    const { account } = this;
    const find = (): Meta['results'][number] | undefined =>
      account.meta.results.find((r) => r.id === id);
    const isHopeful = (): boolean =>
      account.isAppThere() || (account.meta.lease?.until ?? 0) > Date.now();
    while (!find() && isHopeful() && Date.now() < until)
      await account.news(until - Date.now());
    const found = find();
    if (!found) return undefined;
    this._heard.add(id);
    return unlock(this.key, `result ${id}`, fromBase64(found.locked));
  }

  private readonly _heard = new Set<string>();

  async isBehind(): Promise<boolean> {
    const { syncToken, user, meta } = this.account;
    return !!syncToken && ((await latestSeq(syncToken, user)) ?? 0) > meta.seq;
  }

  /** What the assistant has to know beside the answer. */
  private async _about(): Promise<Entry> {
    const { meta } = this.account;
    const news: Entry[] = [];
    for (const { id, locked } of meta.results) {
      if (this._heard.has(id)) continue;
      const { results } = await unlock<MailboxResult>(
        this.key,
        `result ${id}`,
        fromBase64(locked),
      );
      const problems = results.filter((r) => r.error || r.kept || r.hint).map(inWords);
      news.push({
        request: id,
        status: problems.length ? 'not all of it was done' : 'done',
        problems,
      });
      this._heard.add(id);
    }
    const isOld = await this.isBehind();
    return {
      asOf: meta.copyAt && new Date(meta.copyAt).toISOString(),
      ...(isOld ? { hasNewerChanges: BEHIND } : {}),
      ...(meta.requests.length ? { waitingRequests: meta.requests.length } : {}),
      ...(news.length ? { earlierRequests: news } : {}),
    };
  }

  /** Only now: an answer that got lost has to be told again. */
  heard(): Promise<void> {
    return this.account.alone(async () => {
      const { meta } = this.account;
      if (!meta.results.some((r) => this._heard.has(r.id))) return;
      meta.results = meta.results.filter((r) => !this._heard.has(r.id));
      await this.account.save();
    });
  }

  private async _waiting(cancel: string[]): Promise<Entry> {
    const { meta } = this.account;
    const isTaken = (id: string): boolean =>
      (meta.requests.find((r) => r.id === id)?.taken ?? 1) > 0;
    const cancelled = cancel.filter((id) => !isTaken(id));
    if (cancelled.length) {
      meta.requests = meta.requests.filter((r) => !cancelled.includes(r.id));
      await this.account.save();
    }
    return {
      cancelled,
      ...(cancelled.length < cancel.length
        ? { tooLate: cancel.filter((id) => !cancelled.includes(id)) }
        : {}),
      waiting: (await this.requests()).map(({ id, at, request }) => ({
        request: id,
        asked: new Date(at).toISOString(),
        tool: request.tool,
        titlesOrIds: ((request.args['tasks'] ?? [request.args]) as Entry[]).map(
          (t) => t['title'] ?? t['id'],
        ),
        isBegun: isTaken(id),
      })),
    };
  }
}

const BEHIND =
  'Something was changed on a device since, and this answer does not show it yet.';

const inWords = ({ id, error, kept, hint }: MailboxResult['results'][number]): Entry => ({
  id,
  problem:
    error ??
    hint ??
    `Not changed: ${kept?.join(', ')}. The person has changed it since, and that stays.`,
});

const latest = new Map<string, { at: number; seq: Promise<number | undefined> }>();
const latestSeq = (token: string, user: string): Promise<number | undefined> => {
  const known = latest.get(user);
  if (known && known.at > Date.now() - 200) return known.seq;
  const seq = askStatus(token, user).then(
    (s) => s.latestSeq,
    () => undefined,
  );
  latest.set(user, { at: Date.now(), seq });
  return seq;
};

const read = (tool: string, args: Entry, view: View): Entry => {
  const flags = (t: Seen): Entry => ({
    ...(t.isWaiting ? { isWaiting: true } : {}),
    ...(t.isNotAddedYet ? { isNotAddedYet: true } : {}),
    ...(t.isArchived ? { isArchived: true } : {}),
  });
  if (tool === 'get_tasks')
    return {
      tasks: (args['ids'] as string[]).map((id) => {
        const task = view.tasks.get(id) ?? view.archived.get(id);
        if (!task) throw new ToolError(`TASK_NOT_FOUND: ${id}`);
        return task;
      }),
    };
  if (tool === 'list_projects_and_tags')
    return {
      projects: [...view.projects.values()].filter((p) => !p['isArchived']),
      tags: [...view.tags.values()],
    };
  if (tool === 'notes') return { notes: [...view.notes.values()] };
  if (tool === 'repeating_tasks') return { repeating: [...view.repeating.values()] };

  const { query, projectId, tagId, includeDone, source } = args;
  const hidden = new Set(
    [...view.projects.values()].filter((p) => p['isArchived']).map((p) => p['id']),
  );
  let list: Seen[] = [
    ...(source === 'archived'
      ? []
      : [...view.tasks.values()].filter(
          (t) => source === 'all' || !hidden.has(t['projectId']),
        )),
    ...(source === 'archived' || source === 'all' ? view.archived.values() : []),
  ];
  if (query) {
    const q = (query as string).toLowerCase();
    list = list.filter((t) => ((t['title'] as string) ?? '').toLowerCase().includes(q));
  }
  if (projectId) list = list.filter((t) => t['projectId'] === projectId);
  if (tagId === 'TODAY') list = list.filter((t) => view.isToday(t));
  else if (tagId)
    list = list.filter((t) => (t['tagIds'] as string[])?.includes(tagId as string));
  if (!includeDone) list = list.filter((t) => !t['isDone']);
  const from = Number(args['offset'] ?? 0);
  return {
    total: list.length,
    tasks: list
      .slice(from, from + Number(args['limit'] ?? 100))
      .map((t) => ({ ...toTaskSummary(t), ...flags(t) })),
  };
};

// ---------------------------------------------------------------- HTTP
const readBody = async (req: IncomingMessage): Promise<Entry> => {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > MAX_BODY) throw new HttpError(413);
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString() || '{}') as Entry;
};

const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const reply = (code: number, body?: unknown): void => {
    let bytes = Buffer.from(body === undefined ? '' : JSON.stringify(body));
    const isZipped =
      bytes.length > 2000 && /gzip/.test(String(req.headers['accept-encoding']));
    if (isZipped) bytes = gzipSync(bytes, { level: 1 });
    res.writeHead(code, {
      ['content-type']: 'application/json',
      ['access-control-allow-origin']: '*',
      ['access-control-allow-headers']: 'authorization, content-type',
      ...(isZipped ? { ['content-encoding']: 'gzip' } : {}),
    });
    res.end(bytes);
  };
  if (req.method === 'OPTIONS') return reply(204);
  if (req.url === '/health')
    return reply(200, { memory: process.memoryUsage(), times: lastTimes });
  if (req.method !== 'POST') return reply(405);
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!token) return reply(401);
  const route = /^\/app\/(\w+)$/.exec(req.url ?? '')?.[1];
  if (route && Object.hasOwn(app, route)) {
    const account = await signedIn(token);
    const body = await readBody(req);
    // A device that is gone must not count as an open app.
    if (route === 'wait')
      res.on('close', () => {
        if (!res.writableFinished) account.polls.get(body['device'] as string)?.();
      });
    return reply(200, await app[route](account, body));
  }
  if (req.url !== '/mcp') return reply(404);
  const call = await Call.open(token);
  if (!call) return reply(401);
  const message = await readBody(req);
  const { account } = call;
  const print = sha(JSON.stringify([message['params'], token]));
  let request: string | undefined;
  res.on('close', () => {
    if (res.writableFinished) void call.heard();
    else if (request) account.unheard.set(print, { at: Date.now(), request });
  });
  const callTool = async (name: string, args: Entry): Promise<McpToolResult> => {
    try {
      const definition = DEFINITIONS.find((d) => d.name === name)!;
      const wrong = whatIsWrong(args, definition.inputSchema);
      if (wrong) throw new ToolError(`INVALID_ARGUMENTS: ${wrong}`);
      const lost = account.unheard.get(print);
      account.unheard.delete(print);
      const before = new Set(account.meta.requests.map((r) => r.id));
      const running = call.run(
        name,
        args,
        lost && Date.now() - lost.at < REPEAT_WINDOW_MS ? lost.request : undefined,
      );
      void account.alone(async () => {
        request =
          lost?.request ?? account.meta.requests.find((r) => !before.has(r.id))?.id;
      });
      const answer = await running;
      return {
        content: [{ type: 'text', text: JSON.stringify(answer) }],
        structuredContent: answer,
        ...(answer['status'] === 'refused' ? { isError: true } : {}),
      };
    } catch (error) {
      const isKnown = error instanceof ToolError;
      if (!isKnown) process.stderr.write(`${(error as Error)?.stack ?? String(error)}\n`);
      const words = !isKnown
        ? 'The request failed. Look first.'
        : `${(error as Error).message}${(await call.isBehind()) ? `. ${BEHIND}` : ''}`;
      return { content: [{ type: 'text', text: words }], isError: true };
    }
  };
  const answer = await handleMcpMessage(
    message,
    { mcpMethod: req.headers['mcp-method'] as string | undefined },
    {
      serverVersion: '0.0.0-trial',
      listTools: () => DEFINITIONS,
      hasTool: (name) => DEFINITIONS.some((d) => d.name === name),
      callTool,
    },
  );
  return reply(answer.status, answer.body);
};

createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    const code = error instanceof HttpError ? error.code : 500;
    if (code === 500) process.stderr.write(`${(error as Error)?.stack}\n`);
    if (!res.headersSent) res.writeHead(code, { ['access-control-allow-origin']: '*' });
    res.end();
  });
}).listen(PORT, '127.0.0.1', () =>
  process.stdout.write(`Mailbox trial: http://127.0.0.1:${PORT}/mcp\n`),
);
