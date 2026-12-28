// What the app does when a person connects an assistant, for the tools here: with the app's own
// encryption, and without a browser.
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = path.resolve(import.meta.dirname, '../..');
const outfile = path.join(root, '.tmp/one-path/sync-core.mjs');
await build({
  entryPoints: [path.join(root, 'packages/sync-core/src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'error',
});
export const core = await import(pathToFileURL(outfile).href);

export const SYNC = process.env.SYNC_URL ?? 'http://127.0.0.1:1911';
export const MCP = SYNC.replace(/\d+$/, (port) => String(+port + 100));

export const post = async (url, body, token) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${url}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

/** What an app has on its first day. */
export const emptyState = () => {
  const context = {
    taskIds: [],
    icon: null,
    advancedCfg: { worklogExportSettings: {} },
    theme: { primary: '#29a1aa' },
  };
  return {
    task: { ids: [], entities: {}, currentTaskId: null, selectedTaskId: null },
    project: {
      ids: ['INBOX_PROJECT'],
      entities: {
        ['INBOX_PROJECT']: {
          id: 'INBOX_PROJECT',
          title: 'Inbox',
          backlogTaskIds: [],
          noteIds: [],
          isEnableBacklog: false,
          isArchived: false,
          isHiddenFromMenu: false,
          ...context,
        },
      },
    },
    tag: {
      ids: ['TODAY'],
      entities: {
        TODAY: { id: 'TODAY', title: 'Today', created: 1, color: null, ...context },
      },
    },
    note: { ids: [], entities: {}, todayOrder: [] },
    taskRepeatCfg: { ids: [], entities: {} },
    planner: { days: {} },
    globalConfig: { misc: {}, tasks: {} },
    archiveYoung: { task: { ids: [], entities: {} } },
    archiveOld: { task: { ids: [], entities: {} } },
  };
};

let users = 0;
export const newUser = () =>
  post(`${SYNC}/api/test/create-user`, {
    email: `link-${Date.now()}-${process.pid}-${++users}@test.local`,
    password: 'TestPassword123!',
  });

export const call = async (token, name, args = {}, mcp = MCP) => {
  const from = performance.now();
  const { result, error } = await post(
    `${mcp}/mcp`,
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    token,
  );
  if (error) throw new Error(error.message);
  if (result.isError) throw new Error(result.content[0].text);
  return { ms: performance.now() - from, answer: result.structuredContent };
};

/** `key` is a finished one, made for one salt: no password is needed for a test account. */
export const connect = async (
  syncToken,
  { state = emptyState(), seq = 0, clock = {}, salt, key, timeZone = 'Europe/Berlin' },
  mcp = MCP,
) => {
  const link = `link_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  const secret = core.newLinkSecret();
  const { token } = await post(
    `${mcp}/link/connect`,
    {
      link,
      secret,
      timeZone,
    },
    syncToken,
  );
  const locked = await core.lockForLink(secret, link, `key ${salt}`, key);
  await post(
    `${mcp}/link/keys`,
    {
      link,
      keys: { [salt]: locked },
      taskSalt: salt,
    },
    syncToken,
  );
  const startKb = await leaveStart(
    syncToken,
    { link, secret, state, seq, clock, timeZone },
    mcp,
  );
  return { token, link, secret, startKb };
};

export const leaveStart = async (
  syncToken,
  { link, secret, state = emptyState(), seq, clock, timeZone = 'Europe/Berlin' },
  mcp = MCP,
) => {
  const packed = gzipSync(JSON.stringify({ seq, state, clock, timeZone })).toString(
    'base64',
  );
  const start = await core.lockForLink(secret, link, `start ${seq}`, packed);
  await post(`${mcp}/link/start`, { link, seq, start }, syncToken);
  return start.length / 1024;
};
