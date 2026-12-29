// Devices in real browsers, a proxy between each of them and the server, and a clock that
// can be set. Taken from the trial's `tools/field-sync/lib/bench.mjs` and made to know
// nothing of a sync engine: a way is a folder with a built app.
import http from 'node:http';
import net from 'node:net';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
export const SERVER = process.env.SUPERSYNC_URL ?? 'http://localhost:1901';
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

/** A built app: the folder that has its index.html. */
export const serveApp = async (folder) => {
  let dir;
  const use = (next) => {
    if (!existsSync(join(next, 'index.html'))) throw new Error(`No app in ${next}`);
    dir = next;
  };
  use(folder);
  const server = http.createServer((req, res) => {
    const path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const isFile = path.startsWith(dir) && existsSync(path) && statSync(path).isFile();
    if (!isFile && extname(path)) return void res.writeHead(404).end();
    const file = isFile ? path : join(dir, 'index.html');
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      // After an update the same address has another app.
      'Cache-Control': file.endsWith('.html') ? 'no-store' : 'max-age=3600',
    });
    createReadStream(file).pipe(res);
  });
  const port = await listen(server);
  return { url: `http://localhost:${port}`, use, close: () => server.close() };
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
    if (proxy.isDown) {
      proxy.onRequest?.(req);
      return void req.socket.destroy();
    }
    const isCounted = req.method !== 'OPTIONS';
    if (isCounted) {
      proxy.count.requests++;
      proxy.count.up += headerSize(req.rawHeaders);
      proxy.onRequest?.(req);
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
    req.pipe(out);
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

export const launch = () => chromium.launch();

/** Runs in every page before the app: a clock that can be set, and no first-run help. */
const beforeApp = ({ start, error }) => {
  const Real = Date;
  let offset = start - Real.now();
  const now = () => Math.round(Real.now() + offset);
  globalThis.__error = error;
  globalThis.__setTime = (time) => {
    // Never back: what runs in real time may be a little further already.
    offset = Math.max(offset, time - Real.now());
  };
  globalThis.Date = class Date extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now());
    }
    static now() {
      return now();
    }
  };
  // The player decides when a device syncs, over the app's own three ways.
  globalThis.__SP_E2E_BLOCK_AUTO_SYNC = true;
  globalThis.__SP_E2E_BLOCK_IMMEDIATE_UPLOAD = true;
  globalThis.__SP_E2E_BLOCK_WS_DOWNLOAD = true;
  for (const key of [
    'SUP_ONBOARDING_PRESET_DONE',
    'SUP_ONBOARDING_HINTS_DONE',
    'SUP_IS_SHOW_TOUR',
    'SUP_EXAMPLE_TASKS_CREATED',
  ])
    localStorage.setItem(key, 'true');
};
const VERBS = readFileSync(join(HERE, '../verbs.js'), 'utf8');

/** One device: a browser profile of its own. The app on it can be closed and opened. */
export class Device {
  events = [];
  errors = [];
  isOpen = false;
  isOnline = true;

  constructor(name, options) {
    Object.assign(this, { name, options, error: options.clockError ?? 0 });
  }

  static async make(browser, name, options) {
    const device = new Device(name, options);
    device.context = await browser.newContext({
      timezoneId: process.env.TZ ?? 'UTC',
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 800 },
    });
    device.proxy = await startProxy();
    return device;
  }

  /** Opens the app at this time of the day that is played. */
  async open(time) {
    this.page = await this.context.newPage();
    await this.page.addInitScript(beforeApp, {
      start: time + this.error,
      error: this.error,
    });
    this.page.on('pageerror', (e) => this.errors.push(String(e.message).slice(0, 200)));
    this.page.on('console', (message) => {
      if (message.type() === 'error') this.errors.push(message.text().slice(0, 200));
    });
    // The app asks "are you sure?" with the browser's own window. Without this, the answer
    // is always no, and the question comes back at every sync.
    this.page.on('dialog', (d) => d.accept().catch(() => undefined));
    await this.page.goto(this.options.app);
    await this.page.waitForFunction(() => !!globalThis.referee, undefined, {
      timeout: 45_000,
    });
    await this.page.evaluate((o) => bench.init(o), {
      name: this.name,
      isIdeal: false,
      dayStart: 0,
    });
    await this.page.evaluate(VERBS);
    this.isOpen = true;
  }

  /** As the window is closed: the app gets to know. */
  async shut() {
    this.isOpen = false;
    await this.page.goto('about:blank');
    await this.page.close();
  }

  /** As the power fails: it doesn't. */
  async kill() {
    this.isOpen = false;
    const session = await this.context.newCDPSession(this.page);
    session.send('Page.crash').catch(() => undefined);
    await this.page.waitForEvent('crash', { timeout: 5000 }).catch(() => undefined);
    await this.page.close();
  }

  setTime(time) {
    return this.page.evaluate((t) => __setTime(t), time + this.error);
  }

  /**
   * Signs in as the dialog does. The first device then chooses the password, and with it
   * everything it has replaces what is on the server. The others only enter it.
   */
  connect(account, isFirst) {
    return this.page.evaluate(
      async ([baseUrl, accessToken, encryptKey, first]) => {
        const superSync = first
          ? { baseUrl, accessToken }
          : { baseUrl, accessToken, encryptKey, isEncryptionEnabled: true };
        await referee.get('syncConfig').updateSettingsFromForm(
          {
            isEnabled: true,
            syncProvider: 'SuperSync',
            syncInterval: 300_000,
            isManualSyncOnly: false,
            isCompressionEnabled: false,
            isEncryptionEnabled: !first,
            superSync,
          },
          true,
        );
        if (first) await referee.get('encryption').enableEncryption(encryptKey);
      },
      [this.proxy.url, account.token, 'referee-password', isFirst],
    );
  }

  /** Whoever is asked something during a sync takes what the server has, or `wantsOwn`. */
  async _answer(isOver) {
    while (!isOver()) {
      await new Promise((r) => setTimeout(r, 250));
      if (isOver() || this.page.isClosed()) return;
      const dialog = this.page
        .locator('mat-dialog-container')
        .filter({
          has: this.page.locator(
            'dialog-sync-conflict, dialog-sync-import-conflict, dialog-confirm',
          ),
        })
        .last();
      if (!(await dialog.isVisible().catch(() => false))) continue;
      const text = await dialog.innerText().catch(() => '');
      this.events.push(`dialog: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
      // Who signs in with tasks of its own chooses first, and then confirms.
      if (this.wantsOwn)
        await dialog
          .getByText("Replace my account with this device's tasks")
          .first()
          .click({ timeout: 1000, force: true })
          .catch(() => undefined);
      await dialog
        .locator('button')
        .filter({
          hasText: this.wantsOwn
            ? /Use My Data|Keep local|Continue|Remove the account|OK|Yes|Confirm/i
            : /Use Server Data|Keep remote|Continue|OK|Yes|Confirm|Replace/i,
        })
        .last()
        .click({ timeout: 2000, force: true })
        .catch(() => undefined);
    }
  }

  async sync(path = 'full') {
    let isOver = false;
    const answering = this._answer(() => isOver).catch(() => undefined);
    let timer;
    try {
      const result = await Promise.race([
        // One bench puts the app's timer aside for its own days before it syncs. A person's
        // timer goes on, so that is left out here.
        this.page.evaluate((p) => (bench._sync ?? bench.sync).call(bench, p), path),
        new Promise((r) => (timer = setTimeout(r, 90_000, 'TIMEOUT'))),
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
      clearTimeout(timer);
      void answering;
    }
  }

  /**
   * The sync at the start of the app. Until the app has loaded who it syncs with, a sync
   * does nothing and says that all is well. The app itself waits for that.
   */
  async firstSync() {
    let hasAsked = false;
    this.proxy.onRequest = () => (hasAsked = true);
    try {
      for (let i = 0; i < 20 && !hasAsked; i++) {
        if (i) await new Promise((r) => setTimeout(r, 250));
        await this.sync();
      }
    } finally {
      this.proxy.onRequest = undefined;
    }
    if (!hasAsked && !this.proxy.isDown) this.events.push('no request at the start');
  }

  async close() {
    await this.context.close();
    this.proxy.close();
  }
}

export const readJsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
