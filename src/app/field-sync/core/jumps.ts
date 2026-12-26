import { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { flatten, same } from './flatten';

/** What would look different if the state were rebuilt from the rows right now. */
export const jumps = (now: AppStateSnapshot, fromRows: AppStateSnapshot): string[] => {
  const shown = flatten(now);
  const rebuilt = flatten(fromRows);
  const out: string[] = [];
  for (const id of new Set([...shown.cells.keys(), ...rebuilt.cells.keys()])) {
    const type = id.slice(0, id.indexOf(':'));
    const a = shown.cells.get(id);
    const b = rebuilt.cells.get(id);
    if (!a || !b) {
      out.push(`${type} ${a ? 'vanishes' : 'appears'}`);
      continue;
    }
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!same(a[name], b[name])) out.push(`${type}.${name.split('/')[0]}`);
    }
  }
  for (const [id, counters] of shown.counters) {
    const other = rebuilt.counters.get(id) ?? {};
    for (const name of new Set([...Object.keys(counters), ...Object.keys(other)])) {
      if ((counters[name] ?? 0) !== (other[name] ?? 0))
        out.push(`${id.split(':')[0]} ${name.split('/')[0]}`);
    }
  }
  for (const [id, session] of shown.sessions)
    if (!same(session, rebuilt.sessions.get(id))) out.push('session');
  for (const key of new Set([...shown.lists.keys(), ...rebuilt.lists.keys()])) {
    const a = shown.lists.get(key)?.ids ?? [];
    const b = rebuilt.lists.get(key)?.ids ?? [];
    if (!same(a, b)) {
      const isOrder = same([...a].sort(), [...b].sort());
      out.push(
        `list ${key.replace(/:(?!TODAY).*/, '')} ${isOrder ? 'order' : 'members'}`,
      );
    }
  }
  return out;
};
