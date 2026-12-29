import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { State } from './account';

/**
 * What is different after the move, in plain words. On purpose it uses nothing of the new
 * engine. Only what belongs to one device, or can be worked out, is left out.
 */
const NOT_SYNCED: Record<string, RegExp> = {
  globalConfig: /^(sync|localBackup|keyboard\.__|lang)/,
};
const isEmpty = (x: unknown): boolean =>
  x === undefined ||
  x === null ||
  x === false ||
  (Array.isArray(x) && !x.length) ||
  (typeof x === 'object' && x !== null && !Object.keys(x).length);
const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

const diff = (
  at: string,
  a: unknown,
  b: unknown,
  skip: RegExp | undefined,
  out: string[],
): void => {
  if (a === b || (isEmpty(a) && isEmpty(b))) return;
  if (isObject(a) || isObject(b)) {
    const [x, y] = [a ?? {}, b ?? {}] as Record<string, unknown>[];
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)]))
      if (key !== 'modified' && !skip?.test(key))
        diff(at ? `${at}.${key}` : key, x[key], y[key], undefined, out);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const [x, y] = [a, b].map((l) => l.map((v) => text(v)));
    if (x.join() === y.join()) return;
    if (!isObject(a[0] ?? b[0]) && [...x].sort().join() === [...y].sort().join()) {
      out.push(`${at}: another order`);
      return;
    }
    const [hadThem, hasThem] = [new Set(x), new Set(y)];
    const gone = x.filter((v) => !hasThem.has(v));
    const more = y.filter((v) => !hadThem.has(v));
    out.push(`${at}: lost [${gone}] new [${more}]`.slice(0, 300));
    return;
  }
  out.push(`${at}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`.slice(0, 300));
};

/** The same whatever order the keys were written in. */
const text = (x: unknown): string =>
  JSON.stringify(x, (_, v: unknown) =>
    isObject(v)
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, y]) => !isEmpty(y))
            .sort(([p], [q]) => (p < q ? -1 : 1)),
        )
      : v,
  );

const byId = (list: unknown): Record<string, unknown> =>
  Object.fromEntries((list as { id: string }[]).map((e) => [e.id, e]));

/** Lists of the old and the new state, one line per difference. */
export const differences = (before: State, after: State): string[] => {
  const out: string[] = [];
  // Which of the two archives a task is in is up to each device.
  const tasks = (s: State): Record<string, unknown> => ({
    ...Object.fromEntries(
      ['archiveOld', 'archiveYoung'].flatMap((part) =>
        Object.entries((s[part]?.task.entities ?? {}) as Record<string, object>).map(
          ([id, task]) => [id, { ...task, isInArchive: true }],
        ),
      ),
    ),
    ...s['task'].entities,
  });
  diff('task', tasks(before), tasks(after), undefined, out);
  const sessions = (s: State): State => {
    const all: State = {};
    for (const part of [s['archiveOld'], s['archiveYoung'], s])
      for (const kind of ['project', 'tag'])
        for (const [ctx, days] of Object.entries(part?.timeTracking?.[kind] ?? {}))
          for (const [day, x] of Object.entries(days as object))
            all[`${kind}/${ctx}/${day}`] = x;
    return all;
  };
  diff('workSessions', sessions(before), sessions(after), undefined, out);
  for (const part of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (/^(archive(Young|Old)|timeTracking|task)$/.test(part)) continue;
    // A day plan is only shown until its day is over.
    const today = new Date().toISOString().slice(0, 10);
    const read = (state: State): unknown =>
      part === 'planner'
        ? Object.fromEntries(
            Object.entries(state[part].days).filter(([day]) => day >= today),
          )
        : state[part];
    const [a, b] = [read(before), read(after)];
    const isList = Array.isArray(a) && a.length > 0 && isObject(a[0]);
    diff(part, isList ? byId(a) : a, isList ? byId(b ?? []) : b, NOT_SYNCED[part], out);
  }
  return out
    .map((line) => line.replace('.entities.', ' ').replace(/^task\./, 'task '))
    .filter((line) => !/^\w+\.ids: another order$/.test(line));
};

/** What the comparison for people's own backups has no reason for. It shares nothing with ours. */
export const sharedComparison = (before: State, after: State): string[] => {
  const dir = mkdtempSync(path.join(tmpdir(), 'move-compare-'));
  const files = [before, after].map((data, i) => {
    writeFileSync(`${dir}/${i}.json`, JSON.stringify({ data }));
    return `${dir}/${i}.json`;
  });
  const tool = path.resolve(
    __dirname,
    '../../../tools/field-sync/own-test/compare-backup.mjs',
  );
  const { stdout, status } = spawnSync('node', [tool, ...files], { encoding: 'utf8' });
  if (status === 0) return [];
  const found = stdout.split('no known reason:\n')[1]?.split('\n\n')[0];
  return found ? found.split('\n') : ['the comparison did not run'];
};
