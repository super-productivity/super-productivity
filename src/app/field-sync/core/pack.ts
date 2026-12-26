import type { Row, Stamp } from './kernel';

/** `[stamp, values, names of cleared cells]`: what was written together shares its stamp. */
type Group = [stamp: Stamp, cells: Record<string, unknown>, cleared?: string[]];

/** A row as text, for the disk and the wire: about half as long as the row itself. */
export const pack = (row: Row): Group[] => {
  const groups = new Map<Stamp, Group>();
  for (const name in row) {
    const [stamp, value] = row[name];
    let group = groups.get(stamp);
    if (!group) groups.set(stamp, (group = [stamp, {}]));
    if (row[name].length > 1 && value !== undefined) group[1][name] = value;
    else (group[2] ??= []).push(name);
  }
  return [...groups.values()];
};

export const unpack = (groups: Group[]): Row => {
  const row: Row = {};
  for (const [stamp, cells, cleared] of groups) {
    for (const name in cells) row[name] = [stamp, cells[name]];
    for (const name of cleared ?? []) row[name] = [stamp];
  }
  return row;
};
