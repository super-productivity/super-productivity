// The assistant with P7's program (branch claude/sync-q1-mcp-mailbox): a new process for
// every command, a server that only keeps locked bytes, and an open app that does the work.
// MAILBOX_ROOT is a checkout with `node tools/mcp-mailbox/build.mjs` done, BOX_URL its server.
import { execFile } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpDevice } from './mcp-device.mjs';

const ROOT = process.env.MAILBOX_ROOT;
export const BOX = process.env.BOX_URL ?? 'http://127.0.0.1:1903';
const CLOCK = fileURLToPath(new URL('./set-clock.cjs', import.meta.url));

/** The way from one device to the box server, which goes down with its network. */
export const reachBox = async (device) => {
  const open = new Set();
  const target = new URL(BOX);
  const server = http.createServer((req, res) => {
    if (device.proxy.isDown) return void req.socket.destroy();
    device.onBox?.(req.url);
    const out = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    out.on('error', () => req.socket.destroy());
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  server.on('connection', (socket) => {
    open.add(socket);
    socket.on('close', () => open.delete(socket));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  await device.context.route(`${BOX}/**`, (route) =>
    route.continue({
      url: route.request().url().replace(BOX, `http://127.0.0.1:${port}`),
    }),
  );
  device.cutBox = () => open.forEach((s) => s.destroy());
  device.closeBox = () => (server.close(), device.cutBox());
};

export class MailboxDevice extends McpDevice {
  isMailbox = true;
  /** Everything the assistant asked for and was told. */
  told = [];

  static async add(name, device, time) {
    const d = new MailboxDevice();
    Object.assign(d, { name, time });
    const box = await device.page.evaluate(
      ([url, n]) => referee.get('mailbox').addAssistant(url, n),
      [BOX, name],
    );
    d.file = join(mkdtempSync(join(tmpdir(), 'referee-box-')), 'sp.mjs');
    writeFileSync(
      d.file,
      readFileSync(join(ROOT, '.tmp/mcp-mailbox/sp.mjs'), 'utf8').replace(
        '__SP_BOX__',
        JSON.stringify(box),
      ),
    );
    return d;
  }

  async setTime(time) {
    this.time = time;
  }

  async call(tool, args) {
    const from = performance.now();
    const answer = await new Promise((done, no) => {
      const child = execFile(
        'node',
        ['-r', CLOCK, this.file, tool],
        {
          maxBuffer: 1e9,
          timeout: 90_000,
          env: { ...process.env, REFEREE_NOW: String(this.time) },
        },
        (error, out) => {
          try {
            done(JSON.parse(out));
          } catch {
            no(error ?? new Error(`no JSON: ${out.slice(0, 200)}`));
          }
        },
      );
      child.stdin.end(JSON.stringify(args));
    });
    this.calls.push([tool, Math.round(performance.now() - from)]);
    if (!/^(find|get|waiting|list)/.test(tool) || answer.earlierRequests)
      this.told.push({
        at: this.time,
        tool,
        args: /^(find|get|waiting|list)/.test(tool) ? undefined : args,
        status: answer.status,
        note: answer.note,
        problems: answer.problems,
        error: answer.error,
        request: answer.request,
        earlier: answer.earlierRequests,
      });
    if (answer.error) return { failed: answer.error };
    if (answer.status === 'refused')
      return { failed: JSON.stringify(answer.problems).slice(0, 200) };
    // The names of new entries are in `ids`, also while the request waits.
    return {
      ...answer,
      id: answer.ids?.[0],
      results: answer.ids?.map((id) => ({ id })) ?? answer.tasks,
    };
  }

  async waiting() {
    return (await this.call('waiting_requests', {})).waiting ?? [];
  }

  /** What it believes at the end, by the names of the script. */
  async believes(ids) {
    const nameOf = new Map(Object.entries(ids).map(([n, id]) => [id, n]));
    const out = {};
    for (const source of ['active', 'archived']) {
      const { tasks = [] } = await this.call('find_tasks', {
        source,
        includeDone: true,
        limit: 1000,
      });
      const list = tasks.map((t) => t.id).filter((id) => nameOf.has(id));
      for (let i = 0; i < list.length; i += 100)
        for (const t of (await this.call('get_tasks', { ids: list.slice(i, i + 100) }))
          .tasks ?? [])
          out[`task ${nameOf.get(t.id)}`] = {
            title: t.title,
            isDone: !!t.isDone,
            notes: t.notes ?? '',
            isArchived: source === 'archived',
            isNotAddedYet: !!t.isNotAddedYet,
          };
    }
    return out;
  }

  async open(time) {
    this.time = time;
  }
  async shut() {}
  async kill() {}
  async close() {}
}
