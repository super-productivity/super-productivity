import { DEFECT } from './defect';

/**
 * The sync kernel: state-based, no dependencies, no knowledge of the app.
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
  /** The newest stamp seen or given, to go on from after a restart. */
  get position(): [ms: number, count: number] {
    return [this._ms, this._count];
  }
  set position([ms, count]: [ms: number, count: number]) {
    if (ms > this._ms || (ms === this._ms && count > this._count)) {
      this._ms = ms;
      this._count = count;
    }
  }
  next(): Stamp {
    // Whole numbers only: a fraction makes the text longer, and it would sort as newer.
    const now = Math.floor(this._now());
    if (now > this._ms) {
      this._ms = now;
      this._count = 0;
    } else {
      this._count++;
    }
    return b36(this._ms, MS_WIDTH) + b36(this._count, COUNT_WIDTH) + this.device;
  }
  /** For what began a while ago. It does not move the clock. */
  ago(ms: number): Stamp {
    const then = Math.max(0, Math.floor(this._now()) - ms);
    return b36(then, MS_WIDTH) + b36(0, COUNT_WIDTH) + this.device;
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
  seen(stamp: Stamp): void {
    const ms = parseInt(stamp.slice(0, MS_WIDTH), 36);
    const count = parseInt(stamp.slice(MS_WIDTH, MS_WIDTH + COUNT_WIDTH), 36);
    this.position = [ms, count];
  }
}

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

/** Whether `a` holds a cell that `b` lacks or has older. */
export const isAhead = (a: Row, b: Row | undefined): boolean => {
  for (const name in a) if (!b || !(name in b) || a[name][0] > b[name][0]) return true;
  return false;
};

/**
 * The cells of `a` that `b` lacks or has older. Of what this device has counted, only what
 * came on top: for somebody who knows the sum of `b` and not its parts.
 */
export const onlyIn = (a: Row, b: Row | undefined, device: string): Row => {
  const isShare = (name: string): boolean =>
    /^(time|count|focus|b|bt)\//.test(name) && name.endsWith(`/${device}`);
  return Object.fromEntries(
    Object.entries(a)
      .filter(([name, [stamp]]) => !b?.[name] || stamp > b[name][0])
      .map(([name, [stamp, value]]): [string, Cell] => [
        name,
        isShare(name)
          ? [stamp, (value as number) - ((b?.[name]?.[1] as number) ?? 0)]
          : value === undefined
            ? [stamp]
            : [stamp, value],
      ]),
  );
};

// ------------------------------------------------------- reading typed cells

export const read = (row: Row, name: string): unknown => row[name]?.[1];

/** Where it is in a list, what is folded and that it was archived are not content. */
export const hasContentAfter = (row: Row, stamp: Stamp): boolean => {
  const ignored =
    DEFECT.is === 'viewCounts'
      ? /^deleted$/
      : DEFECT.is === 'archiveRevives'
        ? /^(deleted$|pos\/|view\/)/
        : /^(deleted$|pos\/|view\/|archived$)/;
  for (const name in row) {
    if (!ignored.test(name) && row[name][0] > stamp) return true;
  }
  return false;
};

/** A delete holds unless a content write is newer. */
export const isDeleted = (row: Row): boolean =>
  !!read(row, 'deleted') && !hasContentAfter(row, row['deleted'][0]);

/**
 * An archived task says so itself: `true`, or the task it was archived with. Once it is
 * nobody's subtask or another's, that second mark is not about it any more.
 */
export const isArchived = (row: Row): boolean => {
  const mark = read(row, 'archived');
  return mark === true || (!!mark && mark === read(row, 'parentId'));
};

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

export interface RemoteRow {
  id: string;
  version: number;
  row: Row;
}

/**
 * What one device knows. Every method is one local transaction: what it touched is in
 * `unsaved` until the host has written it to disk.
 */
export class LocalStore {
  readonly rows = new Map<string, Row>();
  /** Rows with a cell the remote may not have. There is no outbox beside this. */
  readonly dirty = new Set<string>();
  /** The version the remote had when this device last saw the row. */
  readonly base = new Map<string, number>();
  readonly unsaved = new Set<string>();
  /** Whether a row says something else since the host has last saved, not only its version. */
  hasNewContent = false;
  cursor: unknown;
  /** Which remote `base` and `cursor` are about, see Answer. */
  life?: string;
  readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  private _set(id: string, row: Row): void {
    this.hasNewContent = true;
    this.rows.set(id, row);
    this.unsaved.add(id);
  }

  private _mark(id: string, isDirty: boolean): void {
    if (this.dirty.has(id) === isDirty) return;
    if (isDirty) this.dirty.add(id);
    else this.dirty.delete(id);
    this.unsaved.add(id);
  }

  write(id: string, cells: Record<string, unknown>, stamp = this.clock.next()): void {
    const row: Row = { ...this.rows.get(id) };
    // A cleared cell is [stamp]: JSON would turn an undefined value into null.
    for (const name in cells) {
      row[name] = cells[name] === undefined ? [stamp] : [stamp, cells[name]];
    }
    this._set(id, row);
    this._mark(id, true);
  }

  /** Like `write`, but never over something newer. */
  add(id: string, row: Row): number {
    const mine = this.rows.get(id);
    const merged = mergeRow(mine, row);
    if (merged === mine) return 0;
    this._set(id, merged);
    this._mark(id, true);
    return Object.keys(row).filter((name) => merged[name] === row[name]).length;
  }

  /**
   * The same rows, for something that was done at another time: what is newer stays. The
   * clock says when.
   */
  atTimeOf(clock: Clock): LocalStore {
    const add = (id: string, row: Row): number => this.add(id, row);
    return Object.assign(Object.create(this) as LocalStore, {
      clock,
      add,
      write: (id: string, cells: Record<string, unknown>, stamp = clock.next()) => {
        const mine = this.rows.get(id) ?? {};
        // The same stamp is this command's own: it may write a cell twice.
        const older = Object.entries(cells).filter(
          ([name]) => !mine[name] || mine[name][0] <= stamp,
        );
        if (older.length) this.write(id, Object.fromEntries(older), stamp);
      },
    });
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
    for (const id of this.rows.keys()) {
      this.dirty.add(id);
      this.unsaved.add(id);
    }
  }

  /**
   * Merges a page of remote rows and moves the cursor with it. Where the remote
   * keeps one row per id, a remote row that lacks something of ours needs ours,
   * even if we sent it before: a server restored from a backup heals this way.
   */
  merge(page: RemoteRow[], cursor: unknown, isOneRowPerId = true): string[] {
    const changed: string[] = [];
    for (const { id, version, row } of page) {
      for (const name in row) this.clock.seen(row[name][0]);
      const mine = this.rows.get(id);
      const merged = mergeRow(mine, row);
      if (merged !== mine) {
        this._set(id, merged);
        changed.push(id);
      }
      this.base.set(id, version);
      this.unsaved.add(id);
      if (!isAhead(merged, row)) this._mark(id, false);
      else if (isOneRowPerId) this._mark(id, true);
    }
    this.cursor = cursor;
    return changed;
  }

  /** A landed push: a row edited again meanwhile stays dirty. */
  pushed(sent: RemoteRow[], versions: number[]): void {
    sent.forEach(({ id, row }, i) => {
      this.base.set(id, versions[i]);
      this.unsaved.add(id);
      if (this.rows.get(id) === row) this._mark(id, false);
    });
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

// ----------------------------------------------------------- one request, one answer

/** "This is what I changed, what is new?" */
export interface Question {
  /** Absent on a device that has never met this remote: it gets everything first. */
  life?: string;
  cursor: unknown;
  rows: RemoteRow[];
  /**
   * These are all rows of the account from now on, `from` of them came before. The remote
   * goes on as it was until the last ones are there.
   */
  replaces?: { from: number; isLast: boolean };
}

export interface Answer {
  /** Names what the cursor and the versions are about. */
  life: string;
  /** The remote does not know the cursor (a restored backup), so this is the beginning. */
  isFromStart: boolean;
  /**
   * All rows landed with these versions, or null: somebody else wrote one of them. After
   * the last part of a replacement they are the versions of all parts.
   */
  versions: number[] | null;
  /** What changed since the cursor, without the rows just sent. */
  page: RemoteRow[];
  cursor: unknown;
  more: boolean;
  /**
   * Only over files, when the life is another one: what the device that replaced everything
   * had seen of the account before. Whatever says more than that is news to it and stays.
   */
  replaced?: ReadonlyMap<string, Row>;
}

/** Two lives of one account: its files name where they come from, `<number>.<origin>.…`. */
export const isSameAccount = (a: string | undefined, b: string): boolean =>
  a === b || (!!a?.split('.')[1] && a.split('.')[1] === b.split('.')[1]);

export interface SyncOptions {
  isPullOnly?: boolean;
  /** One row per id that writers replace (a server), or a file per writer. */
  isOneRowPerId?: boolean;
  /** How many rows one question may carry. */
  maxRows?: number;
  /** All rows of this device take the place of what the remote has. */
  isReplacing?: boolean;
}

/**
 * Pull, merge, push what is still ahead; again if somebody was faster. Whoever runs it
 * asks each question and hands in the answer, in its own time: the app over the network,
 * the simulation at once. It returns the ids of the rows that changed.
 */
export function* syncSteps(
  store: LocalStore,
  {
    isPullOnly = false,
    isOneRowPerId = true,
    maxRows = Infinity,
    isReplacing = false,
  }: SyncOptions = {},
): Generator<Question, Set<string>, Answer> {
  const changed = new Set<string>();
  if (isReplacing) {
    const all = [...store.rows].map(([id, row]) => ({ id, version: 0, row }));
    const { life, cursor } = store;
    for (let from = 0, isLast = false; !isLast; from += maxRows) {
      const rows = all.slice(from, from + maxRows);
      isLast = from + maxRows >= all.length;
      const answer: Answer = yield { life, cursor, rows, replaces: { from, isLast } };
      if (!isLast) continue;
      store.join(answer.life);
      // Without versions it had landed before, and only the answer was lost. Then everything
      // is compared.
      if (answer.versions) {
        store.pushed(all, answer.versions);
        store.cursor = answer.cursor;
      }
    }
  }
  let isPulling = store.life === undefined || (isReplacing && !store.cursor);
  let isRetry = false;
  let isNews = false;
  for (;;) {
    const rows: RemoteRow[] = [];
    if (!isPulling && !isPullOnly)
      for (const id of store.dirty) {
        if (rows.length >= maxRows) break;
        rows.push({
          id,
          version: store.base.get(id) ?? 0,
          row: store.rows.get(id)!,
        });
      }
    const answer: Answer = yield { life: store.life, cursor: store.cursor, rows };
    if (answer.isFromStart || answer.life !== store.life) store.join(answer.life);
    for (const id of store.merge(answer.page, answer.cursor, isOneRowPerId))
      changed.add(id);
    isNews ||= answer.page.length > 0;
    if (rows.length && answer.versions) {
      store.pushed(rows, answer.versions);
      isRetry = false;
    } else if (rows.length) {
      // Told twice that somebody was faster, and there was nothing to pull: this device's
      // notes about the remote are wrong. Comparing everything again is always safe.
      if (isRetry && !isNews) {
        store.join(answer.life);
        isPulling = true;
        continue;
      }
      isRetry = true;
      isNews = false;
    }
    isPulling = answer.more;
    if (!isPulling && (isPullOnly || !store.dirty.size)) return changed;
  }
}
