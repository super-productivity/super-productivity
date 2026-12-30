import { AppStateSnapshot } from '../../../backup/state-snapshot.service';
import { capture, Meaning, NamedWrite } from '../../../../field-sync/core/capture';
import { defaultRows, flatten } from '../../../../field-sync/core/flatten';
import { Clock, LocalStore, syncSteps } from '../../../../field-sync/core/kernel';
import { project } from '../../../../field-sync/core/project';
import { jumps } from '../../../../field-sync/core/jumps';
import { Folder, OneFile, RecordServer, Transport } from './cells-transports';

/** Runs the engine of field sync under the simulation, with a clock and a network of its own. */
export interface CellDevice {
  store: LocalStore;
  /** The app state as the store last produced or captured it. */
  known: AppStateSnapshot;
  remote: Transport;
  /** For the harness ledger only; the kernel has no vector clocks. */
  vc: Record<string, number>;
}

export type CellWrite = NamedWrite;

export interface CellReplacement {
  clock: Record<string, number>;
  clientId: string;
  time: number;
  state: AppStateSnapshot;
}

/** On: a command names the cells it writes. Off: only what differs between two states is a write. */
export const NAMED_WRITES = { on: true };

/** One device's side of the prototype, driven by the harness. */
export class CellCore {
  readonly server = new RecordServer();
  readonly folder = new Folder();
  readonly file = new OneFile();
  /** Off for the regular days: comparing with a rebuild after every intent is only a diagnosis. */
  static isCheckingJumps = true;
  readonly replacements: CellReplacement[] = [];
  readonly stats: Record<string, number> = { intents: 0, cells: 0 };
  private readonly _devices = new Map<string, CellDevice>();
  private readonly _landed: Record<string, number> = {};

  constructor(private readonly _useFolder: boolean | 'file' = false) {}

  /** Moves whenever a device published something. */
  get head(): number {
    return this._useFolder === 'file'
      ? this.file.rev
      : this._useFolder
        ? this.folder.writes
        : this.server.head;
  }

  of(name: string): CellDevice {
    let device = this._devices.get(name);
    if (!device) {
      const store = new LocalStore(new Clock(name, () => Date.now()));
      const created: CellDevice = {
        store,
        known: undefined as unknown as AppStateSnapshot,
        vc: {},
        remote:
          this._useFolder === 'file'
            ? this.file.client(() => created.store.rows)
            : this._useFolder
              ? this.folder.client(name, () =>
                  [...created.store.rows].map(([id, row]) => ({ id, version: 0, row })),
                )
              : this.server.client(50),
      };
      device = created;
      this._devices.set(name, device);
    }
    return device;
  }

  /** The user's data starts empty, but every install has the same defaults. */
  adoptDefaults(name: string, snapshot: AppStateSnapshot): void {
    const device = this.of(name);
    device.known = snapshot;
    for (const [id, row] of defaultRows(snapshot)) device.store.rows.set(id, row);
  }

  captureIntent(
    name: string,
    clientId: string,
    snapshot: AppStateSnapshot,
    force: boolean,
    writes: readonly CellWrite[],
    todayStr: string,
    /** For the pairs: what the app says about the command. */
    meaning: boolean | Meaning = {},
  ): void {
    const device = this.of(name);
    device.vc = { ...device.vc, [clientId]: (device.vc[clientId] ?? 0) + 1 };
    this.stats['intents']++;
    if (CellCore.isCheckingJumps) this._checkFlattened(device.known, snapshot);
    this.stats['cells'] += capture(
      device.store,
      flatten(device.known, snapshot),
      flatten(snapshot, device.known),
      {
        ...(typeof meaning === 'boolean' ? { isAutomatic: meaning } : meaning),
        writes: NAMED_WRITES.on ? writes : [],
        isReplacement: force,
      },
    );
    device.known = snapshot;
    for (const what of !CellCore.isCheckingJumps
      ? []
      : new Set(jumps(snapshot, project(device.store.rows, snapshot, todayStr)))) {
      this.stats[`jump: ${what}`] = (this.stats[`jump: ${what}`] ?? 0) + 1;
    }
    if (force) {
      this.replacements.push({
        clock: device.vc,
        clientId,
        time: Date.now(),
        state: JSON.parse(JSON.stringify(snapshot)),
      });
    }
  }

  /** The app only flattens what lost its reference. That has to include all that differs. */
  private _checkFlattened(was: AppStateSnapshot, now: AppStateSnapshot): void {
    const [a, b] = [flatten(was), flatten(now)];
    const part = flatten(now, was);
    const differs = (x: unknown, y: unknown): boolean =>
      JSON.stringify(x) !== JSON.stringify(y);
    for (const [id, cells] of b.cells)
      if (
        (differs(cells, a.cells.get(id)) ||
          differs(b.counters.get(id), a.counters.get(id))) &&
        differs(part.cells.get(id), cells)
      )
        this.stats[`jump: not seen ${id.split(':')[0]}`] = 1;
    for (const [key, list] of b.lists)
      if (
        list.ids.length &&
        differs(list, a.lists.get(key)) &&
        differs(part.lists.get(key), list)
      )
        this.stats[`jump: not seen list ${key.split(':')[0]}`] = 1;
  }

  sync(name: string, isPullOnly = false): void {
    const device = this.of(name);
    const steps = syncSteps(device.store, {
      isPullOnly,
      isOneRowPerId: device.remote.isOneRowPerId,
    });
    for (let step = steps.next(); !step.done; )
      step = steps.next(device.remote.ask(step.value));
    for (const id of new Set([...Object.keys(device.vc), ...Object.keys(this._landed)])) {
      this._landed[id] = Math.max(device.vc[id] ?? 0, this._landed[id] ?? 0);
    }
    device.vc = { ...this._landed };
  }

  reload(name: string): void {
    const device = this.of(name);
    device.store = LocalStore.load(
      device.store.save(),
      new Clock(name, () => Date.now()),
    );
  }

  view(name: string, base: AppStateSnapshot, todayStr: string): AppStateSnapshot {
    const device = this.of(name);
    const view = project(device.store.rows, base, todayStr);
    device.known = view;
    return view;
  }
}
