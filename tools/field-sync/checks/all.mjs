// All checks for field sync that belong to every change, and one line for each.
//   node tools/field-sync/checks/all.mjs [--checkout=.] [--app=<build with the hook>]
//     [--seconds=60] [--seed=1] [--only=server,days,…]
// FAULTS=<name> plants a fault: then something has to turn red (../faults).
//   specs     the unit tests of the server's part, with a database in memory
//   server    the real server beside a model of it
//   fields    every single field of every kind of data, on both devices, one after another
//   days      random days without a browser: whole requests, and three rows at a time
//   itself    what the app does by itself against what a person did, in browsers
//   night     two nights in which nobody touches one of the devices, in browsers
//   arrives   what arrives is used by the running app, page by page, in browsers
// It needs the server (tools/field-sync/server.sh start), and for the last three a build with
// the hook of the played days. That changes two files, so it is made in a second checkout:
//   git worktree add --detach .tmp/hooked && ln -s "$PWD/node_modules" .tmp/hooked/node_modules
//   tools/referee/build.sh .tmp/hooked field
//   node tools/field-sync/checks/all.mjs --app=.tmp/hooked/.tmp/bench/fieldSyncBench/browser
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const option = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ??
  fallback;
const checkout = resolve(option('checkout', join(HERE, '../../..')));
const seconds = option('seconds', '60');
const seed = Number(option('seed', 1 + (Date.now() % 1_000_000)));
const app = option('app', '');
const only = option('only', '').split(',').filter(Boolean);
const node = (file, ...args) => [process.execPath, [join(HERE, file), ...args]];
const days = (from, ...more) =>
  node(
    'days.mjs',
    String(from),
    String(from + 99_999),
    `--seconds=${seconds}`,
    '--stop=1',
    ...more,
  );
const CHECKS = {
  specs: [
    'npx',
    ['vitest', 'run', 'tests/field-sync.pglite.spec.ts'],
    join(checkout, 'packages/super-sync-server'),
  ],
  server: node('server.mjs', String(seed), String(seed + 17)),
  fields: node('fields.mjs'),
  'days, whole': days(seed),
  'days, in parts': days(seed + 100_000, '--parts'),
  ...(app
    ? {
        itself: node('by-itself.mjs', app),
        night: node('night.mjs', app),
        arrives: node('arrives.mjs', app),
      }
    : {}),
};
const run = (name, [command, args, cwd]) =>
  new Promise((done) => {
    const from = Date.now();
    let text = '';
    const p = spawn(command, args, { cwd, env: process.env });
    p.stdout.on('data', (d) => (text += d));
    p.stderr.on('data', (d) => (text += d));
    const timer = setTimeout(() => p.kill('SIGKILL'), (Number(seconds) + 240) * 1000);
    p.on('close', (code) => {
      clearTimeout(timer);
      done({ name, isRed: code !== 0, text, s: Math.round((Date.now() - from) / 1000) });
    });
  });
const wanted = Object.entries(CHECKS).filter(
  ([name]) => !only.length || only.some((o) => name.startsWith(o)),
);
// Two at a time: the ones in browsers fail for lack of time otherwise.
const queue = [...wanted];
const results = [];
await Promise.all(
  Array.from({ length: Number(option('parallel', '2')) }, async () => {
    for (let c; (c = queue.shift()); ) results.push(await run(...c));
  }),
);
for (const { name, isRed, text, s } of results) {
  console.log(`${isRed ? 'RED  ' : 'green'} ${name} (${s} s)`);
  if (isRed)
    console.log(
      text
        .split('\n')
        .filter((l) => l.trim() && !/UNDICI|trace-warnings/.test(l))
        .slice(0, 6)
        .map((l) => `        ${l.slice(0, 240)}`)
        .join('\n'),
    );
}
const red = results.filter((r) => r.isRed).map((r) => r.name);
console.log(
  red.length ? `RED: ${red.join('; ')}` : `GREEN: ${results.length} checks, seed ${seed}`,
);
process.exit(red.length ? 1 : 0);
