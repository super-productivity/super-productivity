/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { LoroDoc, VersionVector } from 'loro-crdt/base64';
import { getHlcFunctions } from 'tinybase/common';
import { createMergeableStore, MergeableChanges } from 'tinybase/mergeable-store';
import { isOff } from './cells-defect';
import { Cell, Clock, LocalStore, RemoteRow, Row, Stamp, STAMPS } from './cells-kernel';

/**
 * A try-out for one question: how much of the prototype could a library replace, and what
 * comes out on ordinary days? Both classes keep `rows` as the bridge reads it; who wins is
 * decided by the library. Needs `npm install --no-save tinybase loro-crdt`.
 */

/** Everything a store keeps beside the merge itself; no library brings that. */
const restoreNotes = (store: LocalStore, json: string): void => {
  const saved = LocalStore.load(json, store.clock);
  for (const [id, row] of saved.rows) store.rows.set(id, row);
  for (const id of saved.dirty) store.dirty.add(id);
  for (const [id, version] of saved.base) store.base.set(id, version);
  store.cursor = saved.cursor;
  store.life = saved.life;
};

// ---- TinyBase: the same model, a stamp per cell and the larger one wins

const LOWEST = '-'.repeat(16);
const DIGITS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
type Hlc = ReturnType<typeof getHlcFunctions>;

class TinyClock extends Clock {
  readonly hlc: Hlc;
  constructor(name: string, now: () => number) {
    super(name, now);
    this.hlc = getHlcFunctions(name, now);
  }
  override next(): Stamp {
    return this.hlc[0]();
  }
  override seen(stamp: Stamp): void {
    this.hlc[1](stamp);
  }
  /**
   * TinyBase has no stamp for "the app did this by itself" and refuses any that isn't 16
   * characters long. So the device part is counted up, which only just beats the old one.
   */
  override after(replaced?: Stamp): Stamp {
    const own = LOWEST.slice(0, 11) + this.hlc[6]();
    if (!replaced || replaced === LOWEST) return own;
    let n = [...replaced.slice(11)].reduce((sum, c) => sum * 64 + DIGITS.indexOf(c), 0);
    n = Math.min(64 ** 5 - 1, n + 1 + (this.device.charCodeAt(0) % 16));
    let device = '';
    for (let i = 0; i < 5; i++, n = Math.floor(n / 64)) device = DIGITS[n % 64] + device;
    return replaced.slice(0, 11) + device;
  }
}

/** This call returns objects and lists in TinyBase's internal form, as marked text. */
const decoded = (value: unknown): unknown =>
  typeof value === 'string' && value.startsWith('\uFFFD')
    ? JSON.parse(value.slice(1))
    : value;

class TinyStore extends LocalStore {
  private readonly _lib = createMergeableStore(this.clock.device, () => Date.now());

  /** Hands rows to the library and reads back which cells it took. */
  private _apply(rows: Iterable<readonly [string, Row]>): Set<string> {
    const taken = new Set<string>();
    const changes = {} as Record<string, [Record<string, [unknown, Stamp]>]>;
    for (const [id, row] of rows)
      changes[id] = [
        Object.fromEntries(Object.entries(row).map(([c, [at, v]]) => [c, [v, at]])),
      ];
    this._lib.applyMergeableChanges([
      [{ rows: [changes] }],
      [{}],
      1,
    ] as unknown as MergeableChanges);
    // Not from the changes TinyBase reports: a field set to the value it already had is
    // missing there, although its stamp is newer. (`setCell` would not even stamp it.)
    const asked = Object.fromEntries(Object.keys(changes).map((id) => [id, {}]));
    const [tables] = this._lib.getMergeableCellDiff({
      rows: asked,
    }) as unknown as [
      Record<string, [Record<string, [Record<string, [unknown, Stamp]>]>]>,
    ];
    for (const [id, [cells]] of Object.entries(tables['rows']?.[0] ?? {})) {
      const mine = this.rows.get(id);
      const row: Row = {};
      let isNew = !mine;
      for (const [name, [value, at]] of Object.entries(cells)) {
        row[name] = (value === undefined ? [at] : [at, decoded(value)]) as Cell;
        isNew ||= mine?.[name]?.[0] !== at;
      }
      if (!isNew) continue;
      this.rows.set(id, row);
      taken.add(id);
    }
    return taken;
  }
  override write(
    id: string,
    cells: Record<string, unknown>,
    stamp = this.clock.next(),
  ): void {
    const row: Row = {};
    for (const c in cells) row[c] = cells[c] === undefined ? [stamp] : [stamp, cells[c]];
    if (!this.rows.has(id)) this.rows.set(id, {});
    this._apply([[id, row]]);
    this.dirty.add(id);
  }
  override add(id: string, row: Row): number {
    if (!this._apply([[id, row]]).size) return 0;
    this.dirty.add(id);
    const now = this.rows.get(id)!;
    return Object.keys(row).filter((c) => now[c][0] === row[c][0]).length;
  }
  override adopted(): void {
    const rows = [...this.rows].map(
      ([id, row]) =>
        [
          id,
          Object.fromEntries(
            Object.entries(row).map(([c, [at, v]]) => [c, [at === '0' ? LOWEST : at, v]]),
          ) as Row,
        ] as const,
    );
    this.rows.clear();
    this._apply(rows);
  }
  restore(json: string): void {
    restoreNotes(this, json);
    const rows = [...this.rows];
    this.rows.clear();
    this._apply(rows);
  }
  override mergeIn(id: string, row: Row): Row {
    this._apply([[id, row]]);
    return this.rows.get(id)!;
  }
}

// ---- Loro: a real CRDT, a document per row. Who wins is its own decision

interface Stored {
  s: Stamp;
  v?: unknown;
}

class LoroStore extends LocalStore {
  private readonly _docs = new Map<string, LoroDoc>();
  private readonly _sent = new Map<string, Row>();
  static bytes = 0;

  private _doc(id: string): LoroDoc {
    let doc = this._docs.get(id);
    if (!doc) this._docs.set(id, (doc = new LoroDoc()));
    return doc;
  }
  private _read(id: string): Row {
    const row: Row = {};
    const stored = this._doc(id).getMap('c').toJSON() as Record<string, Stored>;
    for (const c of Object.keys(stored).sort())
      row[c] = (
        stored[c].v === undefined ? [stored[c].s] : [stored[c].s, stored[c].v]
      ) as Cell;
    this.rows.set(id, row);
    return row;
  }
  private _set(id: string, row: Row): void {
    const doc = this._doc(id);
    const map = doc.getMap('c');
    for (const c in row)
      map.set(c, JSON.parse(JSON.stringify({ s: row[c][0], v: row[c][1] })));
    doc.commit();
    this._read(id);
  }
  override write(
    id: string,
    cells: Record<string, unknown>,
    stamp = this.clock.next(),
  ): void {
    this._set(
      id,
      Object.fromEntries(Object.keys(cells).map((c) => [c, [stamp, cells[c]]])),
    );
    this.dirty.add(id);
  }
  override add(id: string, row: Row): number {
    const mine = this.rows.get(id) ?? {};
    const newer = Object.entries(row).filter(([c, [at]]) => !mine[c] || at > mine[c][0]);
    if (!newer.length) return 0;
    this._set(id, Object.fromEntries(newer));
    this.dirty.add(id);
    return newer.length;
  }
  /** Every install writes the same defaults, so they are the same operations everywhere. */
  override adopted(): void {
    for (const [id, row] of [...this.rows]) {
      const doc = new LoroDoc();
      doc.setPeerId('1');
      for (const c of Object.keys(row).sort())
        doc
          .getMap('c')
          .set(c, JSON.parse(JSON.stringify({ s: row[c][0], v: row[c][1] })));
      doc.commit();
      const own = this._doc(id);
      own.import(doc.export({ mode: 'snapshot' }));
      this._read(id);
    }
  }
  override save(): string {
    const docs = [...this._docs].map(([id, doc]) => [
      id,
      btoa(String.fromCharCode(...doc.export({ mode: 'snapshot' }))),
    ]);
    return JSON.stringify({ ...JSON.parse(super.save()), docs });
  }
  restore(json: string): void {
    restoreNotes(this, json);
    for (const [id, text] of JSON.parse(json).docs) {
      this._doc(id).import(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
      this._read(id);
    }
  }
  override wireOf(id: string): Row {
    const doc = this._doc(id);
    this._sent.set(id, this.rows.get(id)!);
    const bytes = doc.export({ mode: 'snapshot' });
    LoroStore.bytes += bytes.length;
    return {
      doc: [this.clock.next(), btoa(String.fromCharCode(...bytes))],
      upTo: ['0', btoa(String.fromCharCode(...doc.oplogVersion().encode()))],
    };
  }
  override merge(page: RemoteRow[], cursor: unknown, isOneRowPerId: boolean): string[] {
    const bytesOf = (cell: Cell): Uint8Array =>
      Uint8Array.from(atob(cell[1] as string), (c) => c.charCodeAt(0));
    const changed: string[] = [];
    for (const { id, version, row } of page) {
      const before = JSON.stringify(this.rows.get(id));
      const doc = this._doc(id);
      doc.import(bytesOf(row['doc']));
      const now = this._read(id);
      for (const c in now) this.clock.seen(now[c][0]);
      if (JSON.stringify(now) !== before) changed.push(id);
      this.base.set(id, version);
      const theirs = VersionVector.decode(bytesOf(row['upTo']));
      const order = doc.oplogVersion().compare(theirs);
      if (order === 0) this.dirty.delete(id);
      else if (isOneRowPerId) this.dirty.add(id);
    }
    this.cursor = cursor;
    return changed;
  }
  override pushed(sent: RemoteRow[], versions: number[], cursor?: unknown): void {
    sent.forEach(({ id }, i) => {
      this.base.set(id, versions[i]);
      if (this.rows.get(id) === this._sent.get(id)) this.dirty.delete(id);
    });
    if (cursor !== undefined) this.cursor = cursor;
  }
}

const kernelMs = STAMPS.ms;
export const makeStore = (name: string): LocalStore => {
  const now = (): number => Date.now();
  STAMPS.ms = kernelMs;
  if (isOff('tinybase')) {
    const clock = new TinyClock(name, now);
    STAMPS.ms = (stamp) => clock.hlc[3](stamp)[0];
    return new TinyStore(clock);
  }
  return isOff('loro')
    ? new LoroStore(new Clock(name, now))
    : new LocalStore(new Clock(name, now));
};

/** An app restart: what was saved, read back through the library. */
export const loadStore = (name: string, json: string): LocalStore => {
  const now = (): number => Date.now();
  if (!isOff('tinybase') && !isOff('loro'))
    return LocalStore.load(json, new Clock(name, now));
  const store = makeStore(name) as TinyStore | LoroStore;
  store.restore(json);
  return store;
};
