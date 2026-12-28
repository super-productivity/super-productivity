/* eslint-disable no-console -- a command line tool */
/**
 * Plays days with clash-days.benchmark.ts and appends one line of JSON per day and engine.
 *
 *   node --experimental-strip-types <this file> out.jsonl "today server,simple server" light:1-20 work:3,8
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Day {
  p: string;
  seed: number;
  e: string;
  error?: string;
}
const key = (d: Day): string => `${d.p} ${d.seed} ${d.e}`;
const here = dirname(fileURLToPath(import.meta.url));
const [out, engineList, ...parts] = process.argv.slice(2);
const engines = engineList.split(',');
const done = new Set(
  (existsSync(out) ? readFileSync(out, 'utf8').trim().split('\n') : [])
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Day)
    .filter((d) => !d.error)
    .map(key),
);
const days = parts.flatMap((part) => {
  const [p, list] = part.split(':');
  return list.split(',').flatMap((x) => {
    const [a, b = a] = x.split('-').map(Number);
    return Array.from({ length: b - a + 1 }, (_, i) => ({ p, seed: a + i }));
  });
});
const jobs = days
  .map((d) => ({
    ...d,
    mode: process.env.MODE ?? 'live',
    s: 'x',
    engines: engines.filter((e) => !done.has(`${d.p} ${d.seed} ${e}`)),
  }))
  .filter((j) => j.engines.length);
const file = join(here, '../../days-jobs.ts');
const before = readFileSync(file, 'utf8');
const CHUNK = Number(process.env.CHUNK ?? 100);
for (let i = 0; i < jobs.length; i += CHUNK) {
  const run = String(Date.now());
  const part = jobs.slice(i, i + CHUNK);
  writeFileSync(
    file,
    before
      .replace(/RUN = '.*?'/, `RUN = '${run}'`)
      .replace(/\}\[\] = \[[^]*\];/, `}[] = ${JSON.stringify(part)};`),
  );
  const { stdout, stderr } = spawnSync(
    'npx',
    [
      'ng',
      'test',
      '--watch=false',
      '--browsers=Shard0,Shard1,Shard2,Shard3',
      '--include',
      'src/app/op-log/testing/integration/sync-fuzz/days-tools/server-report/clash-days.benchmark.ts',
    ],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 30,
      env: { ...process.env, CI: '1', NG_CLI_ANALYTICS: 'false', TZ: 'Europe/Berlin' },
    },
  );
  writeFileSync(file, before);
  // Karma prints the message twice.
  const played = new Map<string, Day>();
  for (const [, json] of `${stdout}\n${stderr}`.matchAll(
    new RegExp(`ZZ_RUN=${run} ZZ_SHARD\\d ZZ_START(.*?)ZZ_END`, 'gs'),
  ))
    for (const day of JSON.parse(json.replace(/[\u0000-\u001f]+/g, ' ')) as Day[])
      played.set(key(day), day);
  for (const day of played.values()) appendFileSync(out, JSON.stringify(day) + '\n');
  const n = played.size;
  const crashed = [...played.values()].filter((d) => d.error).length;
  const want = part.reduce((sum, j) => sum + j.engines.length, 0);
  console.log(
    `${n} of ${want}, ${crashed} crashed (${i + part.length} of ${jobs.length} days)`,
  );
  if (!n) {
    writeFileSync(`${out}.log`, `${stdout}\n${stderr}`);
    process.exit(1);
  }
}
