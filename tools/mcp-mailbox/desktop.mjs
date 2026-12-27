// The desktop app in the background: memory, and time until its own MCP answers.
//   xvfb-run -a node tools/mcp-mailbox/desktop.mjs [<token file> [<sp.mjs>]]   with a synced account
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { _electron } = createRequire(import.meta.url)('playwright');

const [file, program] = process.argv.slice(2);
const dir = mkdtempSync(path.join(tmpdir(), 'sp-desktop-'));
const CREDENTIAL = `sp_mcp_${'a'.repeat(43)}`;
mkdirSync(dir, { recursive: true });
writeFileSync(
  path.join(dir, 'assistant-access-verifier'),
  createHash('sha256').update(CREDENTIAL).digest('hex'),
  { mode: 0o600 },
);
writeFileSync(
  path.join(dir, 'simpleSettings'),
  JSON.stringify({
    assistantAccess: { isEnabled: true, scopes: ['tasks:read', 'tasks:read_notes'] },
  }),
);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ask = async (name, args = {}) => {
  const r = await fetch('http://127.0.0.1:3876/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${CREDENTIAL}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  if (!r.ok) throw new Error(String(r.status));
  const { result, error } = await r.json();
  if (error || result.isError) throw new Error(JSON.stringify(error ?? result));
  return result.structuredContent;
};
const launch = async (isMinimized = true) => {
  const from = performance.now();
  const app = await _electron.launch({
    args: [
      '.',
      '--no-sandbox',
      `--user-data-dir=${dir}`,
      ...(isMinimized ? ['--start-minimized'] : []),
    ],
    env: { ...process.env, NODE_ENV: 'PROD' },
  });
  let last;
  for (let i = 0; i < 600; i++) {
    const answer = await ask('list_tasks', { limit: 100 }).catch(
      (e) => void (last = e.message),
    );
    if (answer)
      return { app, ms: Math.round(performance.now() - from), n: answer.tasks?.length };
    await wait(50);
  }
  throw new Error(`No answer: ${last}`);
};
/** The app may want to ask something before it closes. */
const close = async (app) => {
  const child = app.process();
  await Promise.race([app.close(), wait(4000)]);
  child.kill('SIGKILL');
  await wait(500);
};
const memory = async (app) => {
  const all = await app.evaluate(({ app: a }) =>
    a
      .getAppMetrics()
      .map((m) => [m.type, Math.round(m.memory.workingSetSize / 1024), m.pid]),
  );
  // Shared pages counted once.
  const pss = all.reduce((sum, [, , pid]) => {
    try {
      return (
        sum +
        +/Pss:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1] / 1024
      );
    } catch {
      return sum;
    }
  }, 0);
  return { byProcess: all.map(([t, mb]) => `${t} ${mb}`), pssMb: Math.round(pss) };
};

let { app, ms, n } = await launch();
console.log(JSON.stringify({ what: 'empty', firstAnswerMs: ms, n }));
await wait(file ? 0 : 15_000);
console.log(JSON.stringify({ what: 'empty, 15 s later', ...(await memory(app)) }));
if (file) {
  await close(app);
  ({ app } = await launch(false));
  const { SuperSyncPage } = await import('../../.tmp/page/supersync-page.cjs').then(
    (m) => m.default ?? m,
  );
  const page = await app.firstWindow();
  setTimeout(() => page.screenshot({ path: '.tmp/desktop.png' }).catch(() => 0), 30_000);
  await new SuperSyncPage(page).setupSuperSync({
    baseUrl: 'http://127.0.0.1:1901',
    accessToken: readFileSync(file, 'utf8').trim(),
    password: 'e2e-default-encryption-pw',
    isEncryptionEnabled: true,
  });
  await wait(5000);
  console.log(JSON.stringify({ what: 'signed in' }));
  await close(app);
  const all = [];
  for (let i = 0; i < 4; i++) {
    ({ app, ms, n } = await launch());
    all.push(ms);
    if (i < 3) await close(app);
  }
  console.log(JSON.stringify({ what: 'with the account', firstAnswerMs: all, n }));
  await wait(20_000);
  console.log(
    JSON.stringify({ what: 'with the account, 20 s later', ...(await memory(app)) }),
  );
}
// An assistant somewhere else, while only this minimized app is running.
if (program) {
  const run = (tool, args) =>
    new Promise((done) => {
      const child = spawn('node', [program, tool, JSON.stringify(args)]);
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', () => done(JSON.parse(out)));
    });
  const times = [];
  const answers = [];
  for (let i = 0; i < 11; i++) {
    const from = performance.now();
    const { status } = await run('create_tasks', {
      tasks: [{ title: `from outside ${i}` }],
    });
    times.push(Math.round(performance.now() - from));
    answers.push(status);
    await wait(1500);
  }
  times.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      what: 'asked from outside',
      p50: times[5],
      max: times[10],
      answers,
    }),
  );
}
await close(app);
process.exit(0);
