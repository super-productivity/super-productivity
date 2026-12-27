// The assistant as P1's real MCP server on today's log (branch claude/sync-q1-mcp), in place
// of one more browser. It is asked for the same things, as an assistant would: what is alike
// goes into one call. MCP_ROOT is a checkout of that branch with its server built.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER } from './device.mjs';

const ROOT = process.env.MCP_ROOT;
const DAY = 86_400_000;
const pad = (n) => String(n).padStart(2, '0');
let port = 2100 + Math.floor(Math.random() * 3000);

/** What several steps alike become. `one` turns a step into an entry of the tool's list. */
const TOOL_OF = {
  create: ['create_tasks', (list) => ({ tasks: list })],
  edit: ['edit_tasks', (list) => ({ tasks: list })],
  archive: ['archive_tasks', (list) => ({ ids: list })],
  restore: ['restore_tasks', (list) => ({ ids: list })],
  remove: ['delete_tasks', (list) => ({ ids: list })],
};

/** How steps become calls. Who carries them out is up to the class. */
export class McpDevice {
  isOpen = true;
  isOnline = true;
  isMcp = true;
  error = 0;
  events = [];
  errors = [];
  calls = [];
  proxy = { isDown: false };

  static async make(name, account, time) {
    const d = new McpDevice();
    Object.assign(d, { name, account, port: port++, time });
    d.dir = mkdtempSync(join(tmpdir(), 'referee-mcp-'));
    await d.startProcess();
    const answer = await d.post('/connect', {
      url: SERVER,
      syncToken: account.token,
      password: 'referee-password',
      timeZone: process.env.TZ,
    });
    d.token = answer.token;
    return d;
  }

  async startProcess() {
    this.child = spawn(
      'node',
      [
        '-r',
        fileURLToPath(new URL('./mcp-clock.cjs', import.meta.url)),
        '-r',
        join(ROOT, 'tools/mcp-on-log/shim.cjs'),
        join(ROOT, '.tmp/mcp-on-log/server.cjs'),
      ],
      {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: {
          ...process.env,
          MCP_PORT: String(this.port),
          MCP_DIR: this.dir,
          MCP_DEBUG: '1',
        },
      },
    );
    this.child.stderr.on('data', (x) => {
      const text = String(x);
      if (!/Warning|trace-warnings/.test(text)) this.errors.push(text.slice(0, 300));
    });
    await new Promise((done, no) => {
      this.child.stdout.on('data', (x) => /MCP trial/.test(String(x)) && done());
      this.child.on('exit', (code) => no(new Error(`the MCP server ended: ${code}`)));
    });
    await this.setTime(this.time);
  }

  async setTime(time) {
    this.time = time;
    const isSet = new Promise((done) => this.child.once('message', done));
    this.child.send(time);
    await isSet;
  }

  async post(path, body) {
    const r = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`MCP ${path}: ${r.status} ${await r.text()}`);
    return r.json();
  }

  async call(tool, args) {
    const from = performance.now();
    const { result, error } = await this.post('/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    });
    this.calls.push([tool, Math.round(performance.now() - from)]);
    if (error) throw new Error(`MCP ${tool}: ${error.message}`);
    if (result.isError) return { failed: result.content[0].text };
    return result.structuredContent;
  }

  day(n) {
    const d = new Date(this.time + n * DAY);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** Does the steps in order. Returns what couldn't be done. */
  async run(steps, ids) {
    const idOf = (name) => {
      if (name === 'INBOX') return 'INBOX_PROJECT';
      const [cfg, offset] = name.split('@');
      if (offset !== undefined) return `rpt_${ids[cfg]}_${this.day(Number(offset))}`;
      if (!ids[name]) throw new Error(`never made: ${name}`);
      return ids[name];
    };
    const fill = (v) =>
      typeof v === 'string' && v.startsWith('$day')
        ? this.day(Number(v.slice(4)))
        : typeof v === 'string' && v.startsWith('$id:')
          ? idOf(v.slice(4))
          : Array.isArray(v)
            ? v.map(fill)
            : v && typeof v === 'object'
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
              : v;
    const gone = [];
    let waiting;
    const send = async () => {
      if (!waiting) return;
      const { kind, list } = waiting;
      waiting = undefined;
      const [tool, wrap] = TOOL_OF[kind];
      for (let i = 0; i < list.length; i += 100) {
        const part = list.slice(i, i + 100);
        const answer = await this.call(tool, wrap(part.map((x) => x.entry())));
        if (answer.failed) gone.push(`${this.name} ${tool}: ${answer.failed}`);
        else part.forEach((x, k) => x.name && (ids[x.name] ??= answer.results[k].id));
      }
    };
    const add = async (kind, entry, name) => {
      if (waiting && waiting.kind !== kind) await send();
      (waiting ??= { kind, list: [] }).list.push({ entry, name });
    };
    const single = async (tool, args, name) => {
      await send();
      let filled;
      try {
        filled = args();
      } catch (e) {
        // It was never told an id for this, so it can't ask for more.
        gone.push(`${this.name} ${tool}: ${e.message}`);
        return;
      }
      const answer = await this.call(tool, filled);
      if (answer.failed) gone.push(`${this.name} ${tool}: ${answer.failed}`);
      else if (name) ids[name] ??= answer.id;
    };
    for (const [verb, ...args] of steps) {
      if (verb === 'api') {
        const [method, path, body, name] = args;
        const target = /\{([^}]+)\}/.exec(path)?.[1];
        if (method === 'POST' && path === '/tasks')
          await add('create', () => fill(body), name);
        else if (method === 'PATCH')
          await add('edit', () => ({ id: idOf(target), ...fill(body) }));
        else if (path.endsWith('/archive')) await add('archive', () => idOf(target));
        else if (path.endsWith('/restore')) await add('restore', () => idOf(target));
        else if (method === 'DELETE') await add('remove', () => idOf(target));
        else if (path.endsWith('/time'))
          await single('track_time', () => ({ id: idOf(target), ...fill(body) }));
        else throw new Error(`no tool for ${method} ${path}`);
      } else if (verb === 'tag') {
        // An assistant looks first which tags there are, once for all of them.
        const [task, ...tags] = args;
        await add('edit', () => ({
          id: idOf(task),
          tagIds: [...new Set([...(this.tags?.[idOf(task)] ?? []), ...tags.map(idOf)])],
        }));
      } else if (verb === 'project')
        await single('change_project', () => ({ title: args[0] }), args[0]);
      else if (verb === 'removeTag')
        await single('change_tag', () => ({ id: idOf(args[0]), isDelete: true }));
      else if (verb === 'repeat')
        await single(
          'repeating_tasks',
          () => ({ settings: { taskId: idOf(args[1]), quickSetting: 'DAILY' } }),
          args[0],
        );
      else if (verb === 'editRepeat')
        await single('repeating_tasks', () => ({ id: idOf(args[0]), settings: args[1] }));
      else throw new Error(`the MCP can't ${verb}`);
    }
    await send();
    return gone;
  }

  async lookAtTags(steps, ids) {
    const names = [...new Set(steps.filter(([v]) => v === 'tag').map(([, t]) => t))];
    if (!names.length) return;
    const { results } = await this.call('get_tasks', { ids: names.map((n) => ids[n]) });
    this.tags = Object.fromEntries(results.map((t) => [t.id, t.tagIds ?? []]));
  }

  snapshot() {
    return this.post('/dump', {});
  }

  /** As the server's process ends without a warning. */
  async kill() {
    this.child.removeAllListeners('exit');
    const isOver = new Promise((r) => this.child.once('exit', r));
    this.child.kill('SIGKILL');
    await isOver;
  }

  async sync() {}
  async firstSync() {}
  async shut() {
    await this.kill();
  }
  async open(time) {
    this.time = time;
    await this.startProcess();
  }

  async close() {
    await this.kill();
  }
}
