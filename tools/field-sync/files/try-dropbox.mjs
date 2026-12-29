// Ten minutes with a real Dropbox, for one person: two windows, one verdict at the end.
//   npm run field-sync:bench-build     (once, a few minutes)
//   node tools/field-sync/files/try-dropbox.mjs
// Then follow what the bar at the bottom of the window says. Only with a TEST ACCOUNT.
import http from 'node:http';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const APP = join(ROOT, process.env.BENCH_DIR ?? '.tmp/bench', 'fieldSyncBench/browser');
const PORT = Number(process.env.PORT ?? 4344);
const ROUNDS = Number(process.env.ROUNDS ?? 20);
const RESULT = join(ROOT, '.tmp/try-dropbox.json');
if (!existsSync(join(APP, 'index.html'))) {
  console.log('Build it first: npm run field-sync:bench-build');
  process.exit(1);
}
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

/** What both windows have to agree on. */
const state = { startAt: 0, ends: {}, verdict: undefined };
const judge = () => {
  const [a, b] = ['A', 'B'].map((n) => state.ends[n]);
  if (!a || !b) return;
  const problems = [];
  for (let r = 1; r <= ROUNDS; r++)
    for (const by of ['A', 'B'])
      for (const [name, end] of [
        ['A', a],
        ['B', b],
      ])
        if (!end.titles.includes(`Round ${r}, window ${by}`))
          problems.push(`"Round ${r}, window ${by}" is missing in window ${name}`);
  const sorted = (end) => JSON.stringify(Object.entries(end.notes).sort());
  if (sorted(a) !== sorted(b))
    problems.push('The two windows show different tasks or notes');
  state.verdict = {
    isGood: !problems.length,
    text: problems.length
      ? `Something was lost: ${problems.slice(0, 5).join('; ')}`
      : `Nothing was lost. All ${2 * ROUNDS} tasks are in both windows, and both show the same.`,
    refused: a.repeated + b.repeated,
  };
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  writeFileSync(
    RESULT,
    JSON.stringify({ at: new Date().toISOString(), rounds: ROUNDS, ...state }, null, 1),
  );
  console.log(`\n${state.verdict.text}\nThe details are in ${RESULT}`);
};

/** Runs in the page, beside the app. */
const inPage = async (rounds) => {
  for (const k of [
    'SUP_ONBOARDING_PRESET_DONE',
    'SUP_ONBOARDING_HINTS_DONE',
    'SUP_IS_SHOW_TOUR',
    'SUP_EXAMPLE_TASKS_CREATED',
  ])
    localStorage.setItem(k, 'true');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ask = (path, body) =>
    fetch(`/try/${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) }).then(
      (r) => r.json(),
    );
  let name = sessionStorage.getItem('window');
  if (!name) sessionStorage.setItem('window', (name = (await ask('join')).name));
  const bar = document.createElement('div');
  bar.id = 'try-bar';
  bar.style.cssText =
    'position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:12px 16px;background:#1d3557;color:#fff;font:16px/1.4 sans-serif;display:flex;gap:16px;align-items:center';
  const text = document.createElement('div');
  text.style.flex = '1';
  bar.append(text);
  document.documentElement.append(bar);
  const say = (t) => {
    const full = `Window ${name}. ${t}`;
    if (text.textContent !== full) text.textContent = full;
  };
  const button = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'font:inherit;padding:8px 16px;cursor:pointer';
    b.onclick = () => {
      b.remove();
      fn();
    };
    bar.append(b);
    return b;
  };
  if (!name) return say('Only two windows can take part. Close this one.');
  setInterval(() => ask('here', { name }), 2000);
  while (!globalThis.bench) await wait(200);
  let account;
  while (!(account = await bench.signedIn())) {
    say(
      'Step 1: sync button at the top right, “Use WebDAV, Dropbox or a folder”, Dropbox, “Save & Enable Sync”. Sign in with the TEST account, never with your own. Paste the code, then choose “Skip”.',
    );
    await wait(1000);
  }
  const who = account.email ? ` as ${account.email}` : '';
  let repeated = 0;
  const sync = async () => {
    for (let i = 0; i < 40; i++) {
      const said = await bench.sync('full');
      if (said !== 'HANDLED_ERROR') return true;
      repeated++;
      await wait(500 + Math.random() * 500);
    }
    return false;
  };
  say(`Signed in${who}. Trying the first sync…`);
  if (!(await sync()))
    return say(
      `The first sync did not work${who}. If the app says that this account has data of the real app, stop here: it is not a test account.`,
    );
  await ask('ready', { name });
  let start;
  for (;;) {
    const now = await ask('state');
    if (now.startAt) {
      start?.remove();
      start = now;
      break;
    }
    if (now.ready < 2) say(`Signed in${who}. Now do the same in the other window.`);
    else if (!start) {
      say(
        `Step 2: both windows are ready${who}. If that is the test account, press Start, here or in the other window.`,
      );
      start = button('Start', () => ask('start'));
    }
    await wait(400);
  }
  let { startAt } = start;
  for (let r = 1; r <= rounds; r++) {
    say(`Round ${r} of ${rounds}: both windows write at the same moment…`);
    bench.addTask(`Round ${r}, window ${name}`);
    bench.change(
      'Round 1, window A',
      name === 'A' ? { notes: `by A in round ${r}` } : { timeEstimate: r * 60_000 },
    );
    await wait(Math.max(0, startAt - Date.now()));
    await sync();
    // The next one begins for both when both are through.
    await ask('round', { name, r });
    for (;;) {
      const now = await ask('state');
      if ((now.rounds[r] ?? 0) === 2) {
        startAt = Date.now() + 300;
        break;
      }
      await wait(100);
    }
  }
  say('Once more for both, then comparing…');
  for (let i = 0; i < 3; i++) {
    await sync();
    await ask('round', { name, r: `end ${i}` });
    while (((await ask('state')).rounds[`end ${i}`] ?? 0) < 2) await wait(200);
  }
  await ask('end', { name, titles: bench.titles(), notes: bench.notes(), repeated });
  for (;;) {
    const { verdict } = await ask('state');
    if (verdict) {
      bar.style.background = verdict.isGood ? '#1b7a3d' : '#b3261e';
      say(verdict.text);
      button('Delete the test files', async () => {
        await bench.cleanUp();
        say(`${verdict.text} The test files are deleted.`);
      });
      return;
    }
    await wait(400);
  }
};
const SCRIPT = `<script>(${inPage})(${ROUNDS})</script>`;

const ready = new Set();
const seen = {};
const rounds = {};
const answers = {
  // A window that was closed frees its place.
  join: () => {
    const name = ['A', 'B'].find((n) => !(Date.now() - seen[n] < 8000));
    if (name) {
      seen[name] = Date.now();
      ready.delete(name);
    }
    return { name };
  },
  here: ({ name }) => ((seen[name] = Date.now()), {}),
  ready: ({ name }) => (ready.add(name), {}),
  start: () => ((state.startAt ||= Date.now() + 2000), {}),
  round: ({ r }) => ((rounds[r] = (rounds[r] ?? 0) + 1), {}),
  end: ({ name, ...end }) => ((state.ends[name] = end), judge(), {}),
  state: () => ({
    ready: ready.size,
    startAt: state.startAt,
    rounds,
    verdict: state.verdict,
  }),
};
http
  .createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname.startsWith('/try/')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const answer = answers[pathname.slice(5)];
      res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/json' });
      return void res.end(JSON.stringify(answer?.(JSON.parse(body || '{}')) ?? {}));
    }
    const path = join(APP, decodeURIComponent(pathname));
    const isFile = path.startsWith(APP) && existsSync(path) && statSync(path).isFile();
    if (!isFile && extname(path)) return void res.writeHead(404).end();
    const file = isFile ? path : join(APP, 'index.html');
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    if (file.endsWith('index.html'))
      return void res.end(
        readFileSync(file, 'utf8').replace('</body>', `${SCRIPT}</body>`),
      );
    createReadStream(file).pipe(res);
  })
  .listen(PORT, '127.0.0.1', () =>
    console.log(
      `Open http://localhost:${PORT} in a normal window and in a private one of the same browser.\nThe bar at the bottom says what to do. Only with a Dropbox TEST account.`,
    ),
  );
