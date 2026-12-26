import { DEFECT, isOff } from './cells-defect';
/**
 * Prototype sync kernel: state-based, no dependencies, no knowledge of the app.
 *
 * Data is rows of cells. A cell is [stamp, value]. The ONLY merge rule is: per
 * cell, the larger stamp wins. Everything else is naming:
 *
 *   title                    a plain field
 *   due                      several fields that must change together
 *   tag/<tagId>              one member of a set
 *   pos/<list>               the row's place in a list
 *   time/<day>/<device>      what this device tracked (only it writes the cell)
 *   time/<day>               a manual "set to X": { total, seen }
 *   deleted, archived        flags like any other field
 */
export type Stamp = string;
export type Cell = [stamp: Stamp, value?: unknown];
export type Row = Record<string, Cell>;

// ---------------------------------------------------------------- the clock

const MS_WIDTH = 9;
const COUNT_WIDTH = 4;
const b36 = (n: number, width: number): string => n.toString(36).padStart(width, '0');

/** Hybrid logical clock: wall time, but never at or below a stamp already seen. */
export class Clock {
  device: string;
  private readonly _now: () => number;
  private _ms = 0;
  private _count = 0;
  constructor(device: string, now: () => number) {
    this.device = device;
    this._now = now;
  }
  next(): Stamp {
    const now = this._now();
    if (now > this._ms) {
      this._ms = now;
      this._count = 0;
    } else {
      this._count++;
    }
    return b36(this._ms, MS_WIDTH) + b36(this._count, COUNT_WIDTH) + this.device;
  }
  /**
   * For what the app writes by itself: directly after the value it replaces, so whatever a
   * person did that this device had not seen still wins. Where nothing was written yet it
   * is the lowest stamp, which only fills the gap. The count keeps stamps short.
   */
  after(replaced?: Stamp): Stamp {
    if (!replaced) return '0'.repeat(MS_WIDTH + COUNT_WIDTH) + this.device;
    const [person, automatic] = replaced.split('!');
    const n = automatic ? parseInt(automatic.slice(0, 3), 36) + 1 : 1;
    return `${person}!${b36(n, 3)}${this.device}`;
  }
  /** An earlier try, kept to show what it breaks: the first stamp of the day. */
  automatic(dayStart: number): Stamp {
    return b36(dayStart, MS_WIDTH) + b36(0, COUNT_WIDTH) + this.device;
  }
  seen(stamp: Stamp): void {
    const ms = parseInt(stamp.slice(0, MS_WIDTH), 36);
    const count = parseInt(stamp.slice(MS_WIDTH, MS_WIDTH + COUNT_WIDTH), 36);
    if (ms > this._ms) {
      this._ms = ms;
      this._count = count;
    } else if (ms === this._ms && count > this._count) {
      this._count = count;
    }
  }
}

/** When it was written. A library with stamps of its own replaces this. */
export const STAMPS = {
  ms: (stamp: Stamp): number => parseInt(stamp.slice(0, MS_WIDTH), 36),
};
export const msOf = (stamp: Stamp): number => STAMPS.ms(stamp);

// ---------------------------------------------------------------- the merge

/** Commutative, associative, idempotent. Returns `a` itself when `b` adds nothing. */
export const mergeRow = (a: Row | undefined, b: Row): Row => {
  if (!a) return b;
  if (DEFECT.is === 'wholeRow') {
    const newest = (r: Row): string =>
      Object.values(r).reduce((m, c) => (c[0] > m ? c[0] : m), '');
    return newest(b) > newest(a) ? b : a;
  }
  let out = a;
  for (const name in b) {
    if (!(name in out) || b[name][0] > out[name][0]) {
      if (out === a) out = { ...a };
      out[name] = b[name];
    }
  }
  return out;
};

const newestOf = (r: Row): string =>
  Object.values(r).reduce((m, c) => (c[0] > m ? c[0] : m), '');

/** What another device sent meets what is here: normally the same as mergeRow. */
const mergeRemote = (mine: Row | undefined, theirs: Row): Row => {
  if (!mine || !(isOff('entryWins') || isOff('entryButSums')))
    return mergeRow(mine, theirs);
  const isTheirs = newestOf(theirs) > newestOf(mine);
  const winner = isTheirs ? theirs : mine;
  if (isOff('entryWins')) return winner;
  const own = /^(time|count|focus|b|bt|s|e|pos)\b/;
  const merged = mergeRow(mine, theirs);
  if (merged === mine) return mine;
  const out: Row = {};
  for (const c in merged) {
    if (own.test(c)) out[c] = merged[c];
    else if (c in winner) out[c] = winner[c];
  }
  return out;
};

/** Whether `a` holds a cell that `b` lacks or has older. */
export const isAhead = (a: Row, b: Row | undefined): boolean => {
  for (const name in a) if (!b || !(name in b) || a[name][0] > b[name][0]) return true;
  return false;
};

// ------------------------------------------------------- reading typed cells

export const read = (row: Row, name: string): unknown => row[name]?.[1];

/** Where it is in a list and what is folded are not content. */
export const hasContentAfter = (row: Row, stamp: Stamp): boolean => {
  const ignored = isOff('viewCounts') ? /^deleted$/ : /^(deleted$|pos\/|view\/)/;
  for (const name in row) {
    if (!ignored.test(name) && row[name][0] > stamp) return true;
  }
  return false;
};

/** A delete holds unless a content write is newer. */
export const isDeleted = (row: Row): boolean =>
  !!read(row, 'deleted') && !hasContentAfter(row, row['deleted'][0]);

export interface CounterBase {
  total: number;
  seen: Record<string, number>;
}

/** total + everything tracked that the last "set to X" had not seen. */
export const readCounter = (row: Row, name: string): number => {
  const base = read(row, name) as CounterBase | undefined;
  const prefix = `${name}/`;
  let sum = base?.total ?? 0;
  for (const cell in row) {
    if (!cell.startsWith(prefix)) continue;
    const device = cell.slice(prefix.length);
    sum += (row[cell][1] as number) - (base?.seen[device] ?? 0);
  }
  return sum;
};

/** The shares a "set to X" has seen. */
export const sharesOf = (row: Row, name: string): Record<string, number> => {
  const prefix = `${name}/`;
  const seen: Record<string, number> = {};
  for (const cell in row) {
    if (cell.startsWith(prefix)) seen[cell.slice(prefix.length)] = row[cell][1] as number;
  }
  return seen;
};

// ------------------------------------------------------------- list positions

/**
 * A place in a list: an integer slot, then a fraction inside it. Where an entry can only
 * be in one of several lists, the place names the one it is in: a move is one cell.
 */
export type Pos = [slot: number, fraction: string, inside?: string];

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A fraction strictly between two (`''` is the lowest, undefined is above all). */
const between = (a: string, b: string | undefined): string => {
  let out = '';
  for (let i = 0; ; i++) {
    const lo = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const hi = b === undefined ? 62 : i < b.length ? DIGITS.indexOf(b[i]) : 0;
    const mid = (lo + hi) >> 1;
    if (mid > lo) return out + DIGITS[mid];
    out += DIGITS[lo];
    if (hi > lo) b = undefined;
  }
};

export const posBetween = (a: Pos | undefined, b: Pos | undefined): Pos => {
  if (!a && !b) return [0, ''];
  if (!a) return [b![0] - 1, ''];
  if (!b) return [a[0] + 1, ''];
  if (b[0] - a[0] >= 2) return [Math.floor((a[0] + b[0]) / 2), ''];
  return [a[0], between(a[1], b[0] === a[0] ? b[1] : undefined)];
};

export const comparePos = (a: Pos | undefined, b: Pos | undefined): number =>
  !a || !b
    ? a
      ? -1
      : b
        ? 1
        : 0
    : a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

/**
 * New places for the fewest members of `ids` that make their places ascend: the
 * members outside a longest ascending run move, the others keep their cell.
 */
export const repositions = (
  ids: string[],
  posOf: (id: string) => Pos | undefined,
): Map<string, Pos> => {
  const best: number[] = [];
  const prev: number[] = [];
  for (let i = 0; i < ids.length; i++) {
    const pos = posOf(ids[i]);
    if (!pos) continue;
    let lo = 0;
    let hi = best.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (comparePos(posOf(ids[best[mid]]), pos) < 0) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo > 0 ? best[lo - 1] : -1;
    best[lo] = i;
  }
  const kept = new Set<number>();
  for (let i = best.length ? best[best.length - 1] : -1; i >= 0; i = prev[i]) kept.add(i);
  const moved = new Map<string, Pos>();
  let before: Pos | undefined;
  for (let i = 0; i < ids.length; i++) {
    if (kept.has(i)) {
      before = posOf(ids[i]);
      continue;
    }
    let next = i + 1;
    while (next < ids.length && !kept.has(next)) next++;
    before = posBetween(before, next < ids.length ? posOf(ids[next]) : undefined);
    moved.set(ids[i], before);
  }
  return moved;
};

// ------------------------------------------------------------- the local store

/** One device's durable store: every method is one local transaction. */
export class LocalStore {
  readonly rows = new Map<string, Row>();
  /** Rows with a cell the remote may not have. There is no outbox beside this. */
  readonly dirty = new Set<string>();
  /** The version the remote had when this device last saw the row. */
  readonly base = new Map<string, number>();
  cursor: unknown;
  /** Which remote `base` and `cursor` are about, see Transport. */
  life?: string;
  readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  write(id: string, cells: Record<string, unknown>, stamp = this.clock.next()): void {
    const row: Row = { ...this.rows.get(id) };
    // A cleared cell is [stamp]: JSON would turn an undefined value into null.
    for (const name in cells) {
      row[name] = cells[name] === undefined ? [stamp] : [stamp, cells[name]];
    }
    this.rows.set(id, row);
    this.dirty.add(id);
  }

  /** The defaults of a new install have been put into `rows`. */
  adopted(): void {}

  /** What another device sent meets what is here. */
  mergeIn(id: string, row: Row): Row {
    return mergeRemote(this.rows.get(id), row);
  }

  /** What is sent for a row. */
  wireOf(id: string): Row {
    return this.rows.get(id)!;
  }

  /** Like `write`, but never over something newer. */
  add(id: string, row: Row): number {
    const mine = this.rows.get(id);
    const merged = mergeRow(mine, row);
    if (merged === mine) return 0;
    this.rows.set(id, merged);
    this.dirty.add(id);
    return Object.keys(row).filter((name) => merged[name] === row[name]).length;
  }

  /**
   * Meets a remote for the first time: a new account, another provider, or a
   * server that was restored from a backup. What it already has is unknown, so
   * everything counts as unsent until a pull shows otherwise.
   */
  join(life: string): void {
    this.life = life;
    this.cursor = undefined;
    this.base.clear();
    for (const id of this.rows.keys()) this.dirty.add(id);
  }

  /**
   * Merges a page of remote rows and moves the cursor with it. Where the remote
   * keeps one row per id, a remote row that lacks something of ours needs ours,
   * even if we sent it before: a server restored from a backup heals this way.
   */
  merge(page: RemoteRow[], cursor: unknown, isOneRowPerId: boolean): string[] {
    const changed: string[] = [];
    for (const { id, version, row } of page) {
      for (const name in row) this.clock.seen(row[name][0]);
      const mine = this.rows.get(id);
      const merged = this.mergeIn(id, row);
      if (merged !== mine) {
        this.rows.set(id, merged);
        changed.push(id);
      }
      this.base.set(id, version);
      if (!isAhead(merged, row)) this.dirty.delete(id);
      else if (isOneRowPerId) this.dirty.add(id);
    }
    this.cursor = cursor;
    return changed;
  }

  /** A landed push: a row edited again meanwhile stays dirty. */
  pushed(sent: RemoteRow[], versions: number[], cursor?: unknown): void {
    sent.forEach(({ id, row }, i) => {
      this.base.set(id, versions[i]);
      if (this.rows.get(id) === row) this.dirty.delete(id);
    });
    if (cursor !== undefined) this.cursor = cursor;
  }

  save(): string {
    return JSON.stringify({
      rows: [...this.rows],
      dirty: [...this.dirty],
      base: [...this.base],
      cursor: this.cursor,
      life: this.life,
    });
  }

  static load(json: string, clock: Clock): LocalStore {
    const data = JSON.parse(json);
    const store = new LocalStore(clock);
    for (const [id, row] of data.rows) {
      store.rows.set(id, row);
      for (const name in row) clock.seen(row[name][0]);
    }
    for (const id of data.dirty) store.dirty.add(id);
    for (const [id, version] of data.base) store.base.set(id, version);
    store.cursor = data.cursor;
    store.life = data.life;
    return store;
  }
}

// ------------------------------------------------------- transports: two calls

export interface RemoteRow {
  id: string;
  version: number;
  row: Row;
}

export interface Transport {
  /** One row per id that writers replace (a server), or a file per writer. */
  isOneRowPerId: boolean;
  /**
   * Rows changed since `cursor`, a page at a time. `life` names what the cursor
   * and the versions are about; it changes when a server is restored. A cursor
   * from another life means nothing here: the pull starts from the beginning.
   */
  pull(from: { cursor: unknown; life?: string }): {
    page: RemoteRow[];
    cursor: unknown;
    more: boolean;
    life: string;
  };
  /** All or nothing. 'stale' means: pull first, somebody else wrote one of these. */
  push(
    rows: RemoteRow[],
    life: string,
  ): { versions: number[]; cursor?: unknown } | 'stale';
}

/** Pull, merge, push what is still ahead; again if somebody was faster. */
export const sync = (
  store: LocalStore,
  remote: Transport,
  step: (name: string) => void = () => undefined,
  isPullOnly = false,
): Set<string> => {
  const changed = new Set<string>();
  for (let isRetry = false; ; isRetry = true) {
    let isNews = false;
    for (let more = true; more; ) {
      const result = remote.pull({ cursor: store.cursor, life: store.life });
      step('pulled');
      if (result.life !== store.life) {
        store.join(result.life);
        step('joined');
      }
      for (const id of store.merge(result.page, result.cursor, remote.isOneRowPerId))
        changed.add(id);
      step('merged');
      isNews ||= result.page.length > 0;
      more = result.more;
    }
    if (isPullOnly) return changed;
    const rows = [...store.dirty].map((id) => ({
      id,
      version: store.base.get(id) ?? 0,
      row: store.wireOf(id),
    }));
    if (!rows.length) return changed;
    step('push');
    const result = remote.push(rows, store.life!);
    step('landed');
    if (result === 'stale') {
      // Told twice to pull, and there was nothing to pull: this device's notes
      // about the remote are wrong. Comparing everything again is always safe.
      if (isRetry && !isNews) store.join(store.life!);
      continue;
    }
    store.pushed(rows, result.versions, result.cursor);
    return changed;
  }
};
