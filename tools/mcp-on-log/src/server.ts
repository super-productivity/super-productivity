import '@angular/compiler';
import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { handleMcpMessage, McpToolResult } from '../../../electron/mcp/mcp-protocol';
import { StateSnapshotService } from '../../../src/app/op-log/backup/state-snapshot.service';
import { Account, Tool } from './account';
import { TOOLS, ToolError } from './tools';
import {
  dropKey,
  hashOf,
  Open,
  putKey,
  putStart,
  readOpen,
  removeAll,
  Vault,
  writeOpen,
} from './vault';
import { Secrets, StopError, SYNC_URL } from './wire';

/**
 * A trial of an MCP server that takes part in sync like one more device, with finished keys
 * instead of the password. For test accounts only.
 *   POST /mcp        the assistant
 *   POST /link/...   the app: connect, keys, start, disconnect
 */

/** Only for the tests: how often an app had to leave a start state, and why. */
const STARTS = process.env['MCP_DEBUG'] && process.env['MCP_STARTS'];
const PORT = Number(process.env['MCP_PORT'] ?? 1902);
const MAX_BODY = 1024 * 1024;
const MAX_START = 64 * 1024 * 1024;

/** Only for the tests: what this server believes the account looks like. */
const DUMP: Tool = {
  name: 'dump',
  isWrite: false,
  run: (host) => host.get(StateSnapshotService).getStateSnapshotAsync(),
};

/** The order of calls of each connection. Nothing of a person is in it. */
const accounts = new Map<string, Account>();
const accountOf = ({ link }: Vault): Account => {
  const account = accounts.get(link) ?? new Account();
  accounts.set(link, account);
  return account;
};

const readBody = async (req: IncomingMessage, max: number): Promise<unknown> => {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > max) throw new ToolError('Too large');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString() || '{}');
};

const callTool = async (
  vault: Vault,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> => {
  const tool = TOOLS.get(name)!;
  try {
    const answer = (await accountOf(vault).call(vault, tool, args)) as Record<
      string,
      unknown
    >;
    return {
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      structuredContent: answer,
    };
  } catch (error) {
    const isKnown = error instanceof ToolError || error instanceof StopError;
    if (!isKnown) process.stderr.write(`${(error as Error)?.stack ?? String(error)}\n`);
    const message = isKnown
      ? (error as Error).message
      : 'The request failed. Look before trying again.';
    return { content: [{ type: 'text', text: message }], isError: true };
  }
};

interface FromApp {
  link: string;
  secret: string;
  timeZone: string;
  keys?: Record<string, string>;
  taskSalt: string;
  drop?: string[];
  seq: number;
  start: string;
  why?: string;
}

/** Whose sync token is it? Asked at the sync server of this server, whatever the app says. */
const userOf = async (token: string): Promise<number | undefined> => {
  if (!/^[\w.-]+$/.test(token)) return undefined;
  const response = await fetch(`${SYNC_URL}/api/sync/status`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) return undefined;
  const { userId } = JSON.parse(
    Buffer.from(token.split('.')[1], 'base64url').toString(),
  ) as { userId: number };
  return userId;
};

const fromApp = async (
  what: string,
  { userId, syncToken }: { userId: number; syncToken: string },
  body: FromApp,
): Promise<unknown> => {
  const { link } = body;
  if (what === 'connect') {
    const secret = Buffer.from(body.secret, 'base64').toString('base64url');
    if (secret.length !== 43 || (await readOpen(link))) throw new StopError('Unknown');
    await writeOpen(link, { userId, secretHash: hashOf(secret) });
    const token = `sp_mcp_${link}.${secret}`;
    const vault = await Vault.open(token);
    await vault?.write('secrets', {
      syncToken,
      clientId: `M_${randomBytes(4).toString('hex')}`,
      timeZone: body.timeZone,
    } satisfies Secrets);
    return { token };
  }
  const open = await readOpen(link);
  if (open?.userId !== userId) throw new StopError('Unknown');
  if (what === 'keys') {
    for (const [salt, locked] of Object.entries(body.keys ?? {}))
      await putKey(link, salt, String(locked));
    for (const salt of body.drop ?? []) await dropKey(link, String(salt));
    const next: Open = { ...open, taskSalt: body.taskSalt };
    await writeOpen(link, next);
    return { startSeq: open.isStartUsedUp ? null : (open.startSeq ?? null) };
  }
  if (what === 'start') {
    await putStart(link, String(body.start));
    if (STARTS)
      appendFileSync(
        STARTS,
        `${link} ${open.startSeq === undefined ? 'connected' : body.why}\n`,
      );
    await writeOpen(link, { ...open, startSeq: Number(body.seq), isStartUsedUp: false });
    return {};
  }
  if (what === 'disconnect') {
    await removeAll(link);
    accounts.delete(link);
    return {};
  }
  throw new StopError('Unknown');
};

const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const reply = (status: number, body?: unknown): void => {
    res.writeHead(status, {
      ['content-type']: 'application/json',
      ['access-control-allow-origin']: '*',
      ['access-control-allow-headers']: 'content-type, authorization',
    });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return reply(204);
  if (req.method === 'GET' && req.url === '/health') return reply(200, {});
  if (req.method !== 'POST') return reply(405);
  const fromAppTo = /^\/link\/(\w+)$/.exec(req.url ?? '')?.[1];
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (fromAppTo) {
    // Who is it? Before anything is read, as a start state can be large.
    const userId = token && (await userOf(token));
    if (!token || !userId) return reply(403, { error: 'Signed out' });
    const max = fromAppTo === 'start' ? MAX_START : MAX_BODY;
    const body = (await readBody(req, max)) as FromApp;
    return fromApp(fromAppTo, { userId, syncToken: token }, body).then(
      (answer) => reply(200, answer),
      (error: unknown) => {
        if (!(error instanceof StopError)) throw error;
        reply(403, { error: error.message });
      },
    );
  }
  const vault = token ? await Vault.open(token) : undefined;
  if (!vault) return reply(401);
  const body = await readBody(req, MAX_BODY);
  if (req.url === '/dump' && process.env['MCP_DEBUG'])
    return reply(200, await accountOf(vault).call(vault, DUMP, {}));
  if (req.url !== '/mcp') return reply(404);
  res.on('close', () => {
    if (!res.writableFinished)
      void accountOf(vault)
        .notHeard(vault)
        .finally(() => vault.forget());
    else vault.forget();
  });
  const answer = await handleMcpMessage(
    body,
    { mcpMethod: req.headers['mcp-method'] as string | undefined },
    {
      serverVersion: '0.0.0-trial',
      listTools: () => [...TOOLS.values()].map((t) => t.definition),
      hasTool: (name) => TOOLS.has(name),
      callTool: (name, args) => callTool(vault, name, args),
    },
  );
  return reply(answer.status, answer.body);
};

createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    process.stderr.write(`${(error as Error)?.stack}\n`);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}).listen(PORT, '127.0.0.1', () =>
  process.stdout.write(`MCP trial: http://127.0.0.1:${PORT}/mcp\n`),
);
