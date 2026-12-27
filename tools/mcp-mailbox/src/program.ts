/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import {
  handleMcpMessage,
  McpToolDefinition,
  McpToolResult,
} from '../../../electron/mcp/mcp-protocol';
import {
  fromBase64,
  lock,
  MailboxCopy,
  MailboxRequest,
  MailboxResult,
  MailboxTask,
  printOf,
  toBase64,
  unlock,
} from '../../../src/app/features/tasks/agent-mailbox/mailbox-model';
import { DEFINITIONS, whatIsWrong } from './definitions';
import { readFrom } from './read';
import { ToolError, View } from './view';

/**
 * The assistant's side. It holds the key, so it is the only one beside the person's apps that can
 * open the copy. The app writes this file with the person's own BOX in it.
 *
 *   node sp.mjs                       lists the commands
 *   node sp.mjs <command> '<json>'    one command; the JSON can also come from the standard input
 *   node sp.mjs mcp                   an MCP server over standard input and output
 */

interface Box {
  url: string;
  token: string;
  /** The assistant's own key. It opens the key of the copy, as long as the app wants it to. */
  key: string;
}
declare const BOX: Box;
type Entry = Record<string, unknown>;
interface Look {
  slot?: string;
  parts: Record<string, string | undefined>;
  rev: number;
  isBehind?: boolean;
  isAppThere: boolean;
  seenAt?: number;
  requests: { id: string; locked: string; isBegun: boolean; isLost: boolean }[];
  results: { id: string; locked: string }[];
}

class BoxError extends Error {
  constructor(readonly code: number) {
    super(String(code));
  }
}

/** Workspaces on the web reach the internet only through a proxy, which Node's fetch ignores. */
const viaCurl = (url: string, body: string): Promise<string> =>
  new Promise((done, fail) => {
    const child = execFile(
      'curl',
      // The token goes in over standard input, not into the list of processes.
      ['-sS', '--max-time', '60', '-w', '\n%{http_code}', '-K', '-', url],
      { maxBuffer: 256 * 1024 * 1024 },
      (error, out) => {
        if (error) return fail(new BoxError(0));
        const cut = out.lastIndexOf('\n');
        const code = Number(out.slice(cut + 1));
        if (code === 200) done(out.slice(0, cut));
        else fail(new BoxError(code));
      },
    );
    const quote = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;
    child.stdin?.end(
      `header = ${quote(`authorization: Bearer ${BOX.token}`)}\n` +
        `header = "content-type: application/json"\ndata-binary = ${quote(body)}\n`,
    );
  });

const post = async <T>(route: string, body: Entry): Promise<T> => {
  const url = `${BOX.url}/box/${route}`;
  for (let i = 0; i < 20; i++) {
    const answer = await send<T>(url, body).catch((e: BoxError) => {
      if (e.code !== 429) throw e;
    });
    if (answer) return answer;
    await new Promise((r) => setTimeout(r, 200 + Math.random() * 100 * i));
  }
  throw new BoxError(429);
};

const send = async <T>(url: string, body: Entry): Promise<T> => {
  const text = JSON.stringify(body);
  const hasProxy = Object.keys(process.env).some((k) => /^https?_proxy$/i.test(k));
  const isLocal = /^http:\/\/(127\.|localhost)/.test(url);
  if (hasProxy && !isLocal) return JSON.parse(await viaCurl(url, text)) as T;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${BOX.token}`,
      ['content-type']: 'application/json',
    },
    body: text,
  }).catch(() => {
    throw new BoxError(0);
  });
  if (!response.ok) throw new BoxError(response.status);
  return response.json() as Promise<T>;
};

const BEHIND =
  'Something was changed on a device since, and this answer does not show it yet.';

/** One look at the box, opened. */
class Opened {
  readonly news: { id: string; result: MailboxResult }[] = [];
  readonly waiting: {
    id: string;
    isBegun: boolean;
    isLost: boolean;
    request: MailboxRequest;
  }[] = [];
  private constructor(
    readonly look: Look,
    readonly key: string,
    readonly copy: MailboxCopy,
    readonly view: View,
  ) {}

  static async get(withArchive: boolean): Promise<Opened> {
    const names = ['live', ...(withArchive ? ['archiveOld', 'archiveYoung'] : [])];
    const look = await post<Look>('look', { parts: names });
    if (!look.slot || !look.parts['live'])
      throw new ToolError('No app has left a copy yet. Open Super Productivity once.');
    const key = await unlock<string>(BOX.key, 'slot', fromBase64(look.slot));
    const copy = await unlock<MailboxCopy>(key, 'live', fromBase64(look.parts['live']));
    const archive: MailboxTask[] = [];
    for (const name of names.slice(1)) {
      const bytes = look.parts[name];
      if (!bytes) continue;
      const part = await unlock<{ print: string; tasks: MailboxTask[] }>(
        key,
        name,
        fromBase64(bytes),
      );
      if (part.print !== copy.archives?.[name])
        throw new ToolError(
          'The archive does not belong to the copy of the open tasks. Try again.',
        );
      archive.push(...part.tasks);
    }
    const opened = new Opened(look, key, copy, new View(copy, archive));
    for (const { id, locked, isBegun, isLost } of look.requests) {
      const name = `request ${id}`;
      const request = await unlock<MailboxRequest>(key, name, fromBase64(locked));
      // What comes back from the archive has to be known before it can be changed further.
      if (request.tool === 'restore_tasks' && !withArchive) return Opened.get(true);
      // Only yes or no: whatever else the server says there would reach the assistant.
      opened.waiting.push({
        id,
        isBegun: isBegun === true,
        isLost: isLost === true,
        request,
      });
      opened.view.expect(request);
    }
    for (const { id, locked } of look.results)
      opened.news.push({
        id,
        result: await unlock(key, `result ${id}`, fromBase64(locked)),
      });
    return opened;
  }

  /** What the assistant has to know beside the answer. The time is the copy's own, not the server's. */
  about(): Entry {
    return {
      asOf: new Date(this.copy.at).toISOString(),
      today: this.view.today,
      weekday: new Date(`${this.view.today}T12:00:00Z`).toLocaleDateString('en', {
        weekday: 'long',
        timeZone: 'UTC',
      }),
      ...(this.look.isBehind ? { hasNewerChanges: BEHIND } : {}),
      ...(this.look.isBehind === undefined
        ? { hasNewerChanges: 'Unknown. It could not be checked.' }
        : {}),
      ...(this.waiting.length ? { waitingRequests: this.waiting.length } : {}),
      ...(this.news.length
        ? {
            earlierRequests: this.news.map(({ id, result }) => ({
              request: id,
              ...inShort(result),
            })),
          }
        : {}),
    };
  }
}

const inShort = ({ results }: MailboxResult): Entry => {
  const bad = results.filter((r) => r.error || r.kept || r.hint);
  const failed = bad.filter((r) => r.error || r.isNothing).length;
  return {
    status: !bad.length ? 'done' : failed === results.length ? 'refused' : 'partly',
    ...(bad.length
      ? {
          problems: bad.map(({ id, error, kept, hint }) => ({
            id,
            problem:
              error ??
              hint ??
              `Not changed: ${kept?.join(', ')}. It was changed since, and that stays.`,
          })),
        }
      : {}),
  };
};

const whoIsThere = ({
  isAppThere,
  seenAt,
}: {
  isAppThere: boolean;
  seenAt?: number;
}): string =>
  isAppThere
    ? 'An app is open and has been told, but has not confirmed it.'
    : `No app that can do it has been open${seenAt ? ` since ${new Date(seenAt).toISOString()}` : ''}. ` +
      'It will happen when the person opens Super Productivity in a version that knows assistants. ' +
      'Older versions do not carry it out.';

const isRead = (tool: string, args: Entry): boolean =>
  /^(find_tasks|get_tasks|list_projects_and_tags|waiting_requests)$/.test(tool) ||
  (tool === 'notes' && !args['id'] && args['content'] === undefined) ||
  (tool === 'repeating_tasks' && !args['id'] && !args['settings']);

const MAX_TRIES = 30;

/** Later requests can build on an earlier one, and would be refused without it. */
const checkCancel = ({ waiting }: Opened, cancel: string[]): void => {
  const touched = new Set<unknown>();
  for (const { id, request } of waiting) {
    const list = (request.args['tasks'] ?? [request.args]) as Entry[];
    const ids = list.flatMap((t) => [t['id'], t['parentId'], t['projectId']]);
    if (cancel.includes(id)) list.forEach((t) => touched.add(t['id']));
    else if (ids.some((x) => x !== undefined && touched.has(x)))
      throw new ToolError(`Request ${id} builds on this one. Cancel both`);
  }
};

const run = async (
  tool: string,
  args: Entry,
): Promise<{ answer: Entry; heard: string[] }> => {
  const definition = DEFINITIONS.find((d) => d.name === tool);
  if (!definition) throw new ToolError(`There is no command ${tool}`);
  const wrong = whatIsWrong(args, definition.inputSchema);
  if (wrong) throw new ToolError(`INVALID_ARGUMENTS: ${wrong}`);

  if (JSON.stringify(args).length > 200_000) throw new ToolError('Too much at once');

  if (tool === 'waiting_requests') {
    if (args['cancel']) checkCancel(await Opened.get(false), args['cancel'] as string[]);
    const { cancelled: gone } = args['cancel']
      ? await post<{ cancelled: string[] }>('cancel', { ids: args['cancel'] })
      : { cancelled: [] };
    const wanted = (args['cancel'] ?? []) as string[];
    const cancelled = wanted.filter((id) => gone.includes(id));
    const box = await Opened.get(false);
    return {
      answer: {
        ...(args['cancel']
          ? {
              cancelled,
              tooLate: (args['cancel'] as string[]).filter(
                (id) => !cancelled.includes(id),
              ),
            }
          : {}),
        waiting: box.waiting.map(({ id, isBegun, request }) => ({
          request: id,
          tool: request.tool,
          titlesOrIds: ((request.args['tasks'] ?? [request.args]) as Entry[]).map(
            (t) => t['title'] ?? t['id'],
          ),
          isBegun,
        })),
        ...box.about(),
      },
      heard: box.news.map((n) => n.id),
    };
  }
  if (isRead(tool, args)) {
    const box = await Opened.get(
      tool === 'get_tasks' || /archived|all/.test(String(args['source'] ?? '')),
    );
    return {
      answer: { ...readFrom(tool, args, box.view), ...box.about() },
      heard: box.news.map((n) => n.id),
    };
  }

  // The id stays the same over all tries, so an answer that gets lost doesn't ask twice.
  let id = randomBytes(12).toString('base64url');
  const call = printOf({ tool, args });
  for (let i = 0; i < MAX_TRIES; i++) {
    const box = await Opened.get(tool === 'restore_tasks');
    // The same call again, and the answer to the first one never arrived: it is a repeat.
    const lost = box.waiting.find((w) => w.isLost && w.request.call === call);
    const told = box.news.find((n) => n.result.call === call && n.id !== id);
    if (lost || told) id = (lost ?? told)!.id;
    const filled = lost?.request.args ?? (told ? {} : box.view.prepare(tool, args).args);
    const turn = box.copy.turn ?? 0;
    const request: MailboxRequest = { tool, args: filled, turn, call };
    const locked = toBase64(await lock(box.key, `request ${id}`, request));
    const isIn = await post('ask', { id, locked, rev: box.look.rev }).then(
      () => true,
      (e: BoxError) => {
        // Somebody was faster: what this request builds on has changed.
        if (e.code === 409 || e.code === 0) return false;
        throw e;
      },
    );
    if (!isIn) {
      await new Promise((r) => setTimeout(r, Math.random() * 100 * (i + 1)));
      continue;
    }
    const about = box.about();
    const list = (filled['tasks'] ?? [filled]) as Entry[];
    const ids = list.map((x) => x['id']).filter(Boolean);
    const news = [...box.news.map((n) => n.id), id];
    const answer = await post<{ locked?: string; isAppThere: boolean; seenAt?: number }>(
      'result',
      { id },
    ).catch(() => ({ locked: undefined, isAppThere: true, seenAt: undefined }));
    if (!answer.locked)
      return {
        answer: {
          status: 'waiting',
          note: `This has NOT happened yet. ${whoIsThere(answer)}`,
          request: id,
          ids,
          ...about,
        },
        heard: news,
      };
    const result = await unlock<MailboxResult>(
      box.key,
      `result ${id}`,
      fromBase64(answer.locked),
    );
    delete about['asOf'];
    delete about['hasNewerChanges'];
    return {
      answer: {
        ...inShort(result),
        ids: result.results.map((r) => r.id).filter(Boolean),
        ...about,
      },
      heard: news,
    };
  }
  throw new ToolError(
    'Others keep changing the mailbox. Nothing was asked for. Try again.',
  );
};

const inWords = (error: unknown): string => {
  if (error instanceof ToolError) return error.message;
  if (error instanceof BoxError)
    return error.code === 401
      ? 'This assistant was cut off in Super Productivity, or its files are out of date.'
      : error.code === 507
        ? 'Too many changes are waiting. The person has to open the app first.'
        : error.code === 0 || error.code === 403
          ? `Can not reach ${new URL(BOX.url).host}. It has to be allowed in the settings of the assistant.`
          : `The server answered ${error.code}. Look before trying again.`;
  return `Could not open what the server sent (${(error as Error)?.name}). Look before trying again.`;
};

/** Some shells leave the input open without ever sending anything: then there is none. */
const readInput = (): Promise<string> =>
  new Promise((done) => {
    const parts: Buffer[] = [];
    const end = (): void => {
      clearTimeout(timer);
      process.stdin.destroy();
      done(Buffer.concat(parts).toString());
    };
    const timer = setTimeout(end, 1000);
    process.stdin.on('data', (part: Buffer) => {
      clearTimeout(timer);
      parts.push(part);
    });
    process.stdin.on('end', end).on('error', end);
  });

const asCommand = async (tool: string, given?: string): Promise<void> => {
  let args: Entry;
  try {
    const text = given ?? (process.stdin.isTTY ? '' : await readInput());
    args = JSON.parse(text.trim() || '{}') as Entry;
  } catch {
    throw new ToolError('The arguments are no valid JSON');
  }
  const { answer, heard } = await run(tool, args);
  await new Promise<void>((done) =>
    process.stdout.write(`${JSON.stringify(answer)}\n`, () => done()),
  );
  if (answer['status'] === 'refused') process.exitCode = 1;
  if (heard.length) await post('heard', { ids: heard });
};

const asMcp = async (): Promise<void> => {
  let last: Promise<unknown> = Promise.resolve();
  const callTool = (tool: string, args: Entry): Promise<McpToolResult> => {
    // One after the other, in the order in which they were asked.
    const call = last.then(async (): Promise<McpToolResult> => {
      try {
        const { answer, heard } = await run(tool, args);
        if (heard.length) void post('heard', { ids: heard }).catch(() => undefined);
        return {
          content: [{ type: 'text', text: JSON.stringify(answer) }],
          structuredContent: answer,
          ...(answer['status'] === 'refused' ? { isError: true } : {}),
        };
      } catch (error) {
        return { content: [{ type: 'text', text: inWords(error) }], isError: true };
      }
    });
    last = call;
    return call;
  };
  const open = new Set<Promise<void>>();
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const work = (async (): Promise<void> => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const { body } = await handleMcpMessage(
        message,
        { mcpMethod: undefined },
        {
          serverVersion: '0.0.0-trial',
          listTools: () => DEFINITIONS,
          hasTool: (name) => DEFINITIONS.some((d) => d.name === name),
          callTool,
        },
      );
      if (body) process.stdout.write(`${JSON.stringify(body)}\n`);
    })();
    open.add(work);
    void work.finally(() => open.delete(work));
  }
  await Promise.all(open);
};

const usage = (definitions: McpToolDefinition[]): string =>
  definitions
    .map((d) => `${d.name}  ${d.title}: ${JSON.stringify(d.inputSchema.properties)}`)
    .join('\n');

const main = async (): Promise<void> => {
  const [tool, given] = process.argv.slice(2);
  if (tool === 'mcp') return asMcp();
  if (!tool) return void process.stdout.write(`${usage(DEFINITIONS)}\n`);
  return asCommand(tool, given);
};
main().catch((error: unknown) => {
  process.stdout.write(`${JSON.stringify({ error: inWords(error) })}\n`);
  process.exitCode = 1;
});
