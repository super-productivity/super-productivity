import { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { flatten, same } from './flatten';

const text = (x: unknown): string => (JSON.stringify(x) ?? 'nothing').slice(0, 80);

const compare = (
  now: AppStateSnapshot,
  other: AppStateSnapshot,
  found: (kind: string, where: string, a?: unknown, b?: unknown) => void,
): void => {
  const shown = flatten(now);
  const rebuilt = flatten(other);
  for (const id of new Set([...shown.cells.keys(), ...rebuilt.cells.keys()])) {
    const type = id.slice(0, id.indexOf(':'));
    const a = shown.cells.get(id);
    const b = rebuilt.cells.get(id);
    if (!a || !b) {
      found(`${type} ${a ? 'vanishes' : 'appears'}`, id, a?.['title'], b?.['title']);
      continue;
    }
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (!same(a[name], b[name]))
        found(`${type}.${name.split('/')[0]}`, `${id} ${name}`, a[name], b[name]);
  }
  for (const [id, counters] of shown.counters) {
    const others = rebuilt.counters.get(id) ?? {};
    for (const name of new Set([...Object.keys(counters), ...Object.keys(others)])) {
      const [a, b] = [counters[name] ?? 0, others[name] ?? 0];
      if (a !== b)
        found(`${id.split(':')[0]} ${name.split('/')[0]}`, `${id} ${name}`, a, b);
    }
  }
  for (const [id, session] of shown.sessions)
    if (!same(session, rebuilt.sessions.get(id)))
      found('session', id, session, rebuilt.sessions.get(id));
  for (const key of new Set([...shown.lists.keys(), ...rebuilt.lists.keys()])) {
    const a = shown.lists.get(key)?.ids ?? [];
    const b = rebuilt.lists.get(key)?.ids ?? [];
    if (same(a, b)) continue;
    const isOrder = same([...a].sort(), [...b].sort());
    found(
      `list ${key.replace(/:(?!TODAY).*/, '')} ${isOrder ? 'order' : 'members'}`,
      key,
      isOrder ? a : a.filter((x) => !b.includes(x)),
      isOrder ? b : b.filter((x) => !a.includes(x)),
    );
  }
};

/** What would look different if the state were rebuilt from the rows right now. */
export const jumps = (now: AppStateSnapshot, fromRows: AppStateSnapshot): string[] => {
  const out: string[] = [];
  compare(now, fromRows, (kind) => out.push(kind));
  return out;
};

/** The same with the entries and both values, for a person to read. */
export const differences = (now: AppStateSnapshot, other: AppStateSnapshot): string[] => {
  const out: string[] = [];
  compare(now, other, (kind, where, a, b) =>
    out.push(`${kind} (${where}): ${text(a)} | ${text(b)}`),
  );
  return out;
};
