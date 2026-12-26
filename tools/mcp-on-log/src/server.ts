import '@angular/compiler';
import { randomBytes } from 'node:crypto';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { handleMcpMessage, McpToolResult } from '../../../electron/mcp/mcp-protocol';
import { StateSnapshotService } from '../../../src/app/op-log/backup/state-snapshot.service';
import { Account, Tool } from './account';
import { TOOLS, ToolError } from './tools';
import { Vault } from './vault';
import { StopError } from './wire';

/**
 * A trial of an MCP server that takes part in sync like one more device. For test accounts only.
 *   POST /connect   what the app would send when a person allows an assistant. Answers its token
 *   POST /mcp       the assistant
 *   POST /disconnect
 */

const DIR = process.env['MCP_DIR'] ?? '.tmp/mcp-on-log/data';
const PORT = Number(process.env['MCP_PORT'] ?? 1902);
const MAX_BODY = 1024 * 1024;

/** Only for the tests: what this server believes the account looks like. */
const DUMP: Tool = {
  isWrite: false,
  run: (host) => host.get(StateSnapshotService).getStateSnapshotAsync(),
};

const accounts = new Map<string, Account>();
const accountOf = (token: string): Account => {
  const vault = new Vault(DIR, token);
  const account = accounts.get(vault.id) ?? new Account(vault);
  accounts.set(vault.id, account);
  return account;
};

const readBody = async (req: IncomingMessage): Promise<unknown> => {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > MAX_BODY) throw new ToolError('Too large');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString() || '{}');
};

const callTool = async (
  account: Account,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> => {
  const tool = TOOLS.get(name)!;
  try {
    const answer = (await account.call(tool, args)) as Record<string, unknown>;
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

const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const reply = (status: number, body?: unknown): void => {
    res.writeHead(status, { ['content-type']: 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  if (req.method === 'GET' && req.url === '/health')
    return reply(200, { memory: process.memoryUsage(), cpu: process.cpuUsage() });
  if (req.method !== 'POST') return reply(405);
  const body = await readBody(req);
  if (req.url === '/connect') {
    const token = `sp_mcp_${randomBytes(32).toString('base64url')}`;
    await accountOf(token).connect(body as Parameters<Account['connect']>[0]);
    return reply(200, { token });
  }
  const token = /^Bearer (sp_mcp_[\w-]+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!token) return reply(401);
  if (req.url === '/disconnect') {
    accounts.delete(new Vault(DIR, token).id);
    await new Vault(DIR, token).remove();
    return reply(200, {});
  }
  if (req.url === '/dump' && process.env['MCP_DEBUG'])
    return reply(200, await accountOf(token).call(DUMP, {}));
  if (req.url !== '/mcp') return reply(404);
  res.on('close', () => {
    if (!res.writableFinished) void accountOf(token).notHeard();
  });
  const answer = await handleMcpMessage(
    body,
    { mcpMethod: req.headers['mcp-method'] as string | undefined },
    {
      serverVersion: '0.0.0-trial',
      listTools: () => [...TOOLS.values()].map((t) => t.definition),
      hasTool: (name) => TOOLS.has(name),
      callTool: (name, args) => callTool(accountOf(token), name, args),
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
