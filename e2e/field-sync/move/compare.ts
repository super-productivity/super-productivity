import type { State } from './account';

/**
 * What is different after the move, in plain words. On purpose it uses nothing of the new
 * engine. Only what belongs to one device, or can be worked out, is left out.
 */
const NOT_SYNCED: Record<string, RegExp> = {
  task: /^(modified|currentTaskId|selectedTaskId|lastCurrentTaskId|isDataLoaded|taskDetailTargetPanel)$/,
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
    const [x, y] = [a, b].map((l) => l.map((v) => JSON.stringify(v)));
    if (x.join() === y.join()) return;
    if (!isObject(a[0] ?? b[0]) && [...x].sort().join() === [...y].sort().join()) {
      out.push(`${at}: another order`);
      return;
    }
    const gone = x.filter((v) => !y.includes(v));
    const more = y.filter((v) => !x.includes(v));
    out.push(`${at}: lost [${gone}] new [${more}]`.slice(0, 300));
    return;
  }
  out.push(`${at}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`.slice(0, 300));
};

const byId = (list: unknown): Record<string, unknown> =>
  Object.fromEntries((list as { id: string }[]).map((e) => [e.id, e]));

/** Lists of the old and the new state, one line per difference. */
export const differences = (before: State, after: State): string[] => {
  const out: string[] = [];
  const archived = (s: State): Record<string, unknown> => ({
    ...s['archiveYoung']?.task.entities,
    ...s['archiveOld']?.task.entities,
  });
  // Which of the two archives a task is in is up to each device.
  diff('archive', archived(before), archived(after), undefined, out);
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
    if (/^(archive(Young|Old)|timeTracking)$/.test(part)) continue;
    const [a, b] = [before[part], after[part]];
    const isList = Array.isArray(a) && a.length > 0 && isObject(a[0]);
    diff(part, isList ? byId(a) : a, isList ? byId(b ?? []) : b, NOT_SYNCED[part], out);
  }
  return out
    .map((line) => line.replace('.entities.', ' '))
    .filter((line) => !/^\w+\.ids: another order$/.test(line));
};
