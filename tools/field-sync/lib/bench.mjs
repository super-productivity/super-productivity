// Shared parts of the measurements: a counting proxy, devices in real browsers, a clock.
import http from 'node:http';
import net from 'node:net';
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
export const SERVER = process.env.SUPERSYNC_URL ?? 'http://localhost:1901';
const BUILDS = {
  today: 'todaySyncBench',
  field: 'fieldSyncBench',
  simple: 'simpleSyncBench',
};
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

/** Today's server takes 100 uploads a minute from one account. A played day is faster. */
const uploads = new Map();
const waitForSlot = async (req) => {
  if (req.method !== 'POST' || !req.url.startsWith('/api/sync/ops')) return;
  const times = uploads.get(req.headers.authorization) ?? [];
  uploads.set(req.headers.authorization, times);
  while (times.length >= 95) {
    const wait = times[0] + 61_000 - Date.now();
    if (wait <= 0) times.shift();
    else await new Promise((r) => setTimeout(r, wait));
  }
  times.push(Date.now());
};

const listen = (server) =>
  new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

/** The built app of one engine. */
export const serveApp = async (engine) => {
  const dir = join(
    ROOT,
    process.env.BENCH_DIR ?? '.tmp/bench',
    BUILDS[engine],
    'browser',
  );
  if (!existsSync(dir))
    throw new Error(`Build it first: npm run field-sync:bench-build (${dir} is missing)`);
  const server = http.createServer((req, res) => {
    const path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const isFile = path.startsWith(dir) && existsSync(path) && statSync(path).isFile();
    if (!isFile && extname(path)) return void res.writeHead(404).end();
    const file = isFile ? path : join(dir, 'index.html');
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'max-age=3600',
    });
    createReadStream(file).pipe(res);
  });
  const port = await listen(server);
  return { url: `http://localhost:${port}`, close: () => server.close() };
};

/**
 * Between one device and the server. Counts what goes over the wire, compressed as it is,
 * and can lose answers.
 */
export const startProxy = async () => {
  const target = new URL(SERVER);
  const sum = () => ({ requests: 0, up: 0, down: 0, status: {} });
  const proxy = {
    count: sum(),
    isDown: false,
    loseAnswer: undefined,
    onRequest: undefined,
  };
  proxy.reset = () => (proxy.count = sum());
  const headerSize = (raw) => raw.reduce((n, h) => n + h.length + 2, 0);
  const server = http.createServer(async (req, res) => {
    if (proxy.isDown) return void req.socket.destroy();
    const isCounted = req.method !== 'OPTIONS';
    if (isCounted) {
      proxy.count.requests++;
      proxy.count.up += headerSize(req.rawHeaders);
      proxy.onRequest?.(req);
    }
    // Answers in the place of the server: what it says to `body`, or nothing.
    if (isCounted && proxy.answer) {
      const said = await proxy.answer(req);
      if (said) {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        return void res.end(JSON.stringify(said));
      }
    }
    await waitForSlot(req);
    req.on('data', (chunk) => (proxy.count.up += isCounted ? chunk.length : 0));
    const out = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (answer) => {
        if (isCounted) {
          const { status } = proxy.count;
          status[answer.statusCode] = (status[answer.statusCode] ?? 0) + 1;
          if (proxy.loseAnswer?.(req)) {
            answer.resume();
            answer.on('end', () => req.socket.destroy());
            return;
          }
          proxy.count.down += headerSize(answer.rawHeaders);
          answer.on('data', (chunk) => (proxy.count.down += chunk.length));
        }
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    out.on('error', () => req.socket.destroy());
    if (!proxy.change || req.method !== 'POST') return void req.pipe(out);
    // Changes what is sent, as a device would that sends something wrong.
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = await proxy.change(req.url, Buffer.concat(parts));
    out.setHeader('content-length', body.length);
    out.end(body);
  });
  // The WebSocket goes straight through.
  server.on('upgrade', (req, socket, head) => {
    if (proxy.isDown) return void socket.destroy();
    const out = net.connect(target.port, target.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      out.write(`${lines.join('\r\n')}\r\n\r\n`);
      out.write(head);
      out.pipe(socket).pipe(out);
    });
    out.on('error', () => socket.destroy());
    socket.on('error', () => out.destroy());
  });
  proxy.url = `http://localhost:${await listen(server)}`;
  proxy.close = () => server.close();
  return proxy;
};

export const createAccount = async (id) => {
  const response = await fetch(`${SERVER}/api/test/create-user`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${id}@bench.local`, password: 'TestPassword123!' }),
  });
  if (!response.ok) throw new Error(`No test account: ${response.status}`);
  return response.json();
};

export const sql = (statement) =>
  execFileSync(join(ROOT, 'tools/field-sync/server.sh'), ['sql', statement], {
    encoding: 'utf8',
  }).trim();

/** Rows and bytes that an account takes up in the database, without the indexes. */
export const storedOf = (userId) => {
  const part = (table) =>
    `select count(*), coalesce(sum(pg_column_size(t.*)),0) from ${table} t where user_id=${userId}`;
  const [today, state, rows, marks] = [
    'operations',
    'user_sync_state',
    'field_rows',
    'field_marks',
  ].map((table) => sql(part(table)).split('|').map(Number));
  return {
    rows: today[0] + rows[0],
    bytes: today[1] + state[1] + rows[1] + marks[1],
  };
};

/**
 * Processor time of the server and its database so far, in ms. Only on Linux, and only of
 * use while nothing else talks to the server.
 */
export const serverCpu = () => {
  const dir =
    process.env.FIELD_SYNC_DIR ?? `${process.env.HOME}/.super-productivity-field-sync`;
  if (!existsSync('/proc/stat') || !existsSync(`${dir}/pid`)) return undefined;
  const roots = [
    readFileSync(`${dir}/pid`, 'utf8').trim(),
    readFileSync(`${dir}/data/postmaster.pid`, 'utf8').split('\n')[0],
  ].map(Number);
  const all = readdirSync('/proc').flatMap((pid) => {
    if (!/^\d+$/.test(pid)) return [];
    try {
      // After the name: state, parent, … user time and system time in ticks of 10 ms, and
      // those of children that have ended.
      const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
      const ms = [11, 12, 13, 14].reduce((sum, i) => sum + Number(f[i]), 0) * 10;
      return [{ pid: Number(pid), parent: Number(f[1]), ms }];
    } catch {
      return [];
    }
  });
  const ours = all.filter((p) => roots.includes(p.pid) || roots.includes(p.parent));
  return ours.reduce((sum, p) => sum + p.ms, 0);
};

export const launch = () =>
  chromium.launch({
    ...(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {}),
    args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'],
  });

/** Runs in every page before the app: a clock that can be set, and no first-run help. */
const beforeApp = ({ start, error, isRealtime }) => {
  const Real = Date;
  const real = () => Real.now();
  let offset = Number(sessionStorage.getItem('__offset') ?? (start ? start - real() : 0));
  const now = () => Math.round(real() + offset);
  globalThis.__error = error;
  globalThis.__setTime = (time) => {
    // Never back: what runs in real time may be a little further already.
    offset = Math.max(offset, time - real());
    sessionStorage.setItem('__offset', String(offset));
  };
  if (start)
    globalThis.Date = class Date extends Real {
      constructor(...args) {
        if (args.length) super(...args);
        else super(now());
      }
      static now() {
        return now();
      }
    };
  if (!isRealtime) {
    globalThis.__SP_E2E_BLOCK_AUTO_SYNC = true;
    globalThis.__SP_E2E_BLOCK_IMMEDIATE_UPLOAD = true;
    globalThis.__SP_E2E_BLOCK_WS_DOWNLOAD = true;
  }
  for (const key of [
    'SUP_ONBOARDING_PRESET_DONE',
    'SUP_ONBOARDING_HINTS_DONE',
    'SUP_IS_SHOW_TOUR',
    'SUP_EXAMPLE_TASKS_CREATED',
  ])
    localStorage.setItem(key, 'true');
};

/** One device: a browser profile of its own, with the app open. */
export class Device {
  events = [];
  errors = [];

  static async open(browser, name, options) {
    const device = new Device();
    Object.assign(device, { name, options });
    device.context = await browser.newContext({
      timezoneId: process.env.TZ ?? 'UTC',
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 800 },
    });
    await device.context.addInitScript(beforeApp, {
      start: options.start,
      error: options.clockError ?? 0,
      isRealtime: !!options.isRealtime,
    });
    device.page = await device.context.newPage();
    device.page.on('pageerror', (e) =>
      device.errors.push(String(e.message).slice(0, 200)),
    );
    device.page.on('console', (message) => {
      if (message.type() === 'error') device.errors.push(message.text().slice(0, 200));
    });
    // The app asks "are you sure?" with the browser's own window. Without this, the answer
    // is always no, and the question comes back at every sync.
    device.page.on('dialog', (d) => d.accept().catch(() => undefined));
    device.proxy = await startProxy();
    await device.page.goto(options.app);
    await device.ready();
    return device;
  }

  async ready(carried) {
    await this.page.waitForFunction(() => !!globalThis.bench, undefined, {
      timeout: 60_000,
    });
    await this.page.evaluate((o) => bench.init(o), {
      name: this.name,
      isIdeal: !!this.options.isIdeal,
      dayStart: this.options.dayStart ?? 0,
      ...(carried ? { carried } : {}),
    });
    // A planted fault, to see that the comparison notices it. Also after a restart.
    const { defect } = this.options;
    if (defect) await this.page.evaluate((d) => (fieldSync.defect.is = d), defect);
  }

  async restart(afterMs = 0) {
    const [carried, backup] = await this.page.evaluate(() => [
      bench.carried(),
      bench.backup,
    ]);
    if (afterMs) await new Promise((r) => setTimeout(r, afterMs));
    await this.page.reload();
    await this.ready(carried);
    if (backup) await this.page.evaluate((text) => (bench.backup = text), backup);
  }

  connect(account, encryptKey = 'bench-password') {
    return this.page.evaluate((cfg) => bench.connect(cfg), {
      baseUrl: this.proxy.url,
      accessToken: account.token,
      encryptKey,
    });
  }

  /** Whoever is asked something during a sync takes what the server has. */
  async _answer(isOver) {
    while (!isOver()) {
      await new Promise((r) => setTimeout(r, 250));
      if (isOver() || this.page.isClosed()) return;
      // Others can lie on top of it, such as a reminder.
      const dialog = this.page
        .locator('mat-dialog-container')
        .filter({
          has: this.page.locator(
            'dialog-sync-conflict, dialog-sync-import-conflict, dialog-confirm',
          ),
        })
        .last();
      if (!(await dialog.isVisible().catch(() => false))) continue;
      const kind = await dialog
        .evaluate((e) => e.querySelector('[class], *')?.tagName + ' ' + e.innerText)
        .catch(() => '');
      this.events.push(`dialog: ${kind.replace(/\s+/g, ' ').slice(0, 160)}`);
      const choice = dialog
        .locator('button')
        .filter({
          hasText: /Use Server Data|Keep remote|Continue|OK|Yes|Confirm|Replace/i,
        })
        .last();
      await choice.click({ timeout: 2000, force: true }).catch(() => undefined);
    }
  }

  async sync(path = 'full') {
    let isOver = false;
    const answering = this._answer(() => isOver);
    try {
      const result = await Promise.race([
        this.page.evaluate((p) => bench.sync(p), path),
        new Promise((r) => setTimeout(r, 90_000, 'TIMEOUT')),
      ]);
      if (
        !['full', 'upload', 'download', 'InSync', 'UpdateRemote', 'UpdateLocal'].includes(
          result,
        )
      )
        this.events.push(`sync: ${result}`);
      return result;
    } finally {
      isOver = true;
      answering.catch(() => undefined);
    }
  }

  async close() {
    await this.context.close();
    this.proxy.close();
  }
}

export const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0;
};
export const readJsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
