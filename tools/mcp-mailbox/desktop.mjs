// The desktop app in the background: memory, and time until its own MCP answers.
//   xvfb-run -a node tools/mcp-mailbox/desktop.mjs [<token file>]   with a synced account in it
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { _electron } = createRequire(import.meta.url)('playwright');

const [file] = process.argv.slice(2);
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
const launch = async () => {
  const from = performance.now();
  const app = await _electron.launch({
    args: ['.', '--no-sandbox', `--user-data-dir=${dir}`, '--start-minimized'],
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
await wait(15_000);
console.log(JSON.stringify({ what: 'empty, 15 s later', ...(await memory(app)) }));
if (file) {
  const { SuperSyncPage } = await import('../../.tmp/supersync-page.cjs').then(
    (m) => m.default ?? m,
  );
  const page = await app.firstWindow();
  await new SuperSyncPage(page).setupSuperSync({
    baseUrl: 'http://127.0.0.1:1901',
    accessToken: readFileSync(file, 'utf8').trim(),
    password: 'e2e-default-encryption-pw',
    isEncryptionEnabled: true,
  });
  await wait(5000);
  await app.close();
  const all = [];
  for (let i = 0; i < 4; i++) {
    ({ app, ms, n } = await launch());
    all.push(ms);
    if (i < 3) await app.close();
  }
  console.log(JSON.stringify({ what: 'with the account', firstAnswerMs: all, n }));
  await wait(20_000);
  console.log(
    JSON.stringify({ what: 'with the account, 20 s later', ...(await memory(app)) }),
  );
}
await app.close();
process.exit(0);
