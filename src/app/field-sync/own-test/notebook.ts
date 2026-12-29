import { Action } from '@ngrx/store';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import type { Meaning } from '../core/capture';
import type { LiveState } from '../field-sync.db';
import { allFacts, AppPart, compareStates, Difference, Facts, factsOf } from './facts';

/** What happened to one fact on this device. */
export interface FactNotes {
  /** What a person did last: when, and what it is since then. Without a text it is empty. */
  by?: [at: number, text?: string];
  /** The clock had not been compared with the server's then, so it may be wrong. */
  isClockUnsure?: true;
  /** What the app wrote here by itself. '' is empty. */
  app?: string[];
  /** What was counted here: all of it, and since the last typed number. */
  added?: number;
  typed?: [at: number, total: number];
  addedSince?: number;
}
/** Everything about one entry. Stays one record, however often it is changed. */
export interface EntryNotes {
  /** When it was touched first on this device, and what it was like before. */
  since: number;
  base?: Facts;
  /** Its last known title, for people. */
  name?: string;
  facts: Record<string, FactNotes>;
}

/**
 * `new`: the first start. `replaced`: a backup was put in, or this device's data was chosen
 * for everybody, so nothing from before counts anywhere. `joined`: this device took over what
 * the others have.
 */
export type BeginsWith = 'new' | 'replaced' | 'joined';

export interface NotebookHead {
  startedAt: number;
  begins: { at: number; why: BeginsWith };
  starts: [at: number, version: string][];
  problems: [at: number, what: string][];
  /** All that others had sent before this is here, and all of this device's is sent. */
  receivedUpTo?: number;
  /** What the screen showed differently right after a backup was put in. */
  screenAtStart?: string[];
  sentUpTo?: number;
}

export interface NotebookHost {
  now(): number;
  isClockSure(): boolean;
  /** Written together with the rows that the same change made. */
  put(key: string, value: unknown): void;
  /** Forgets everything written before. */
  clear(): void;
  version: string;
}

const HEAD = '#head';
const START = '#start';
const MAX_LIST = 200;
const NAME_LENGTH = 40;
/** The app writes the same thing again and again, not a hundred different ones. */
const MAX_APP_VALUES = 12;

const isCounter = (fact: string): boolean => /^(time|count)@/.test(fact);

/**
 * What was done on this device in the days of the self-test: for every fact of every entry
 * the last thing a person set, or the sum of what was counted. It is taken from what the app
 * shows before and after a command, and not from the engine that it has to check. Together
 * with those of the other devices it says what each of them has to show in the end
 * (tools/field-sync/own-test/judge.mjs).
 */
export class Notebook {
  readonly entries = new Map<string, EntryNotes>();
  head!: NotebookHead;
  start: Record<string, string> = {};
  private _last?: LiveState;
  private _isOpen = false;
  /** What happens until the notes are read. */
  private readonly _waiting: (() => void)[] = [];

  constructor(private readonly _host: NotebookHost) {}

  /** Returns whether this is the very first start. */
  open(saved: Map<string, unknown>): boolean {
    const now = this._host.now();
    const head = saved.get(HEAD) as NotebookHead | undefined;
    this.head = head ?? {
      startedAt: now,
      begins: { at: now, why: 'new' },
      starts: [],
      problems: [],
    };
    this.start = (saved.get(START) as Record<string, string>) ?? {};
    for (const [key, value] of saved)
      if (!key.startsWith('#')) this.entries.set(key, value as EntryNotes);
    const { starts } = this.head;
    starts.push([now, this._host.version]);
    // The first ones say when it began.
    if (starts.length > MAX_LIST) starts.splice(10, 1);
    this._isOpen = true;
    for (const fn of this._waiting.splice(0)) fn();
    this._putHead();
    return !head;
  }

  private _putHead(): void {
    this._host.put(HEAD, this.head);
  }

  private _whenOpen(fn: () => void): void {
    if (this._isOpen) fn();
    else this._waiting.push(fn);
  }

  // ------------------------------------------------------------ what the engine tells

  /** The app shows this, and nobody did anything. */
  shows(state: LiveState): void {
    this._last = state;
  }

  /** Tracked seconds have no command of their own. */
  silent(now: LiveState): void {
    const was = this._last;
    this._last = now;
    if (!was || was === now) return;
    const at = this._host.now();
    this._whenOpen(() => this._write(this._compare(was, now), at, true));
  }

  changed(action: Action, before: LiveState, after: LiveState, meaning: Meaning): void {
    this.silent(before);
    this._last = after;
    const at = this._host.now();
    this._whenOpen(() => {
      const list = this._compare(before, after);
      const typed = new Set(
        (meaning.writes ?? [])
          .filter(({ number }) => number === 'set')
          .map(({ entity }) => entity),
      );
      this._write(
        this._withArchive(action, before, list),
        at,
        !!meaning.isAutomatic,
        typed,
      );
    });
  }

  /** From here on: what was before has been replaced as a whole. */
  begin(why: BeginsWith, state: AppStateSnapshot, at: number): void {
    const { entries } = allFacts(state);
    this.start = Object.fromEntries(
      Object.entries(entries).map(([key, facts]) => [key, seal(facts)]),
    );
    this._host.put(START, this.start);
    this.head.begins = { at, why };
    this._putHead();
  }
  startsWith(screen: string[]): void {
    this.head.screenAtStart = screen.map(placeOf).slice(0, 1000);
    this._putHead();
  }
  /** Example tasks go when this device joins an account that is in use. */
  forget(keys: string[]): void {
    this._whenOpen(() => {
      for (const key of keys) {
        const nothing: EntryNotes = { since: this._host.now(), facts: {} };
        this.entries.set(key, nothing);
        this._host.put(key, nothing);
      }
    });
  }
  forgetAll(): void {
    this._whenOpen(() => {
      this.entries.clear();
      this._host.clear();
      this._putHead();
    });
  }

  synced(askedAt: number, isAllSent: boolean): void {
    this._whenOpen(() => {
      this.head.receivedUpTo = askedAt;
      if (isAllSent) this.head.sentUpTo = askedAt;
      this._putHead();
    });
  }

  problem(what: string): void {
    this._whenOpen(() => {
      const { problems } = this.head;
      const last = problems[problems.length - 1];
      if (last?.[1] === what) return;
      problems.push([this._host.now(), what.slice(0, 200)]);
      if (problems.length > MAX_LIST) problems.shift();
      this._putHead();
    });
  }

  // --------------------------------------------------------------------- writing down

  private _compare(was: LiveState, now: LiveState): Difference[] {
    return compareStates(was as unknown as AppPart, now as unknown as AppPart);
  }

  /** Archived tasks leave the app's state, so it does not show what happened to them. */
  private _withArchive(
    action: Action,
    before: LiveState,
    list: Difference[],
  ): Difference[] {
    const { type } = action;
    if (type === TaskSharedActions.moveToArchive.type) {
      const archived = list.map((d) =>
        d.isWhole === 'gone' && d.key.startsWith('task:')
          ? { key: d.key, before: d.before, after: archivedFrom(d.before) }
          : d,
      );
      // Put there directly, without ever having been in the list here.
      const known = new Set(archived.map(({ key }) => key));
      for (const main of (action as ReturnType<typeof TaskSharedActions.moveToArchive>)
        .tasks)
        for (const task of [main, ...(main.subTasks ?? [])])
          if (!known.has(`task:${task.id}`))
            archived.push({
              key: `task:${task.id}`,
              isWhole: 'new',
              before: {},
              after: { ...factsOf('task', task), place: 'archive' },
            });
      return archived;
    }
    if (type === TaskSharedActions.restoreTask.type)
      return list.map((d) =>
        d.isWhole === 'new' && d.key.startsWith('task:')
          ? // Open again, or with another plan than before: what it was there is not known here.
            {
              key: d.key,
              before: { ...d.after, place: 'archive', done: '?', plan: '?' },
              after: d.after,
            }
          : d,
      );
    const { entities } = before.task as unknown as { entities: Record<string, unknown> };
    const { task, tasks, taskIds } = action as Action & {
      task?: { id: string; changes?: object };
      tasks?: { id: string; changes?: object }[];
      taskIds?: string[];
    };
    if (/^\[Task Shared\] (updateTask|deleteTask)s?$/i.test(type)) {
      const isDeletion = /delete/i.test(type);
      const archived = [task, ...(tasks ?? [])].filter((t) => t && !entities[t.id]);
      if (isDeletion)
        for (const id of taskIds ?? [])
          if (!entities[id])
            list.push({ key: `task:${id}`, isWhole: 'gone', before: {}, after: {} });
      if (!isDeletion)
        for (const t of archived)
          if (t!.changes) {
            // An empty field has no fact, so say which ones were meant.
            const after = factsOf('task', t!.changes);
            const emptied = Object.keys(t!.changes).filter(
              (f) => !(f in after) && !/@|^(timeSpent|modified|doneOn)/.test(f),
            );
            list.push({
              key: `task:${t!.id}`,
              before: Object.fromEntries(emptied.map((f) => [f, '?'])),
              after,
            });
          }
    }
    return list;
  }

  private _write(
    list: Difference[],
    at: number,
    isAutomatic: boolean,
    typed: ReadonlySet<string> = new Set(),
  ): void {
    const isClockUnsure = !this._host.isClockSure();
    for (const { key, isWhole, before, after } of list) {
      const entry: EntryNotes = this.entries.get(key) ?? {
        since: at,
        ...(isWhole === 'new' ? {} : { base: before }),
        facts: {},
      };
      const name = after['title'] ?? before['title'] ?? after['name'] ?? before['name'];
      if (name) entry.name = String(name).slice(0, NAME_LENGTH);
      let isTouched = false;
      const set = (fact: string, text: string | undefined): void => {
        const note = (entry.facts[fact] ??= {});
        if (isAutomatic) {
          const app = (note.app ??= []);
          if (!app.includes(text ?? '')) app.push(text ?? '');
          if (app.length > MAX_APP_VALUES) app.shift();
        } else {
          note.by = text === undefined ? [at] : [at, text];
          if (isClockUnsure) note.isClockUnsure = true;
          else delete note.isClockUnsure;
        }
        isTouched = true;
      };
      if (isWhole) set('there', isWhole === 'new' ? 'yes' : undefined);
      if (isWhole !== 'gone')
        for (const fact of new Set([...Object.keys(before), ...Object.keys(after)])) {
          const [a, b] = [before[fact], after[fact]];
          if (a === b) continue;
          if (!isCounter(fact)) {
            set(fact, b as string | undefined);
            continue;
          }
          const [n, m] = [Number(a ?? 0), Number(b ?? 0)];
          const note = (entry.facts[fact] ??= {});
          // The same as in the engine: whoever takes something away means the rest.
          if (typed.has(key) || (m < n && key.startsWith('task:'))) {
            note.typed = [at, m];
            note.addedSince = 0;
          } else {
            note.added = (note.added ?? 0) + m - n;
            if (note.typed) note.addedSince = (note.addedSince ?? 0) + m - n;
          }
          isTouched = true;
        }
      if (!isTouched) continue;
      this.entries.set(key, entry);
      this._host.put(key, entry);
    }
  }
}

/** The app ticks what it archives, and takes its plan away. */
const archivedFrom = (facts: Facts): Facts => {
  const isSubTask = String(facts['home'] ?? '').startsWith('in ');
  return {
    ...Object.fromEntries(
      Object.entries(facts).filter(([f]) => !/^(plan|backlog|section@.*)$/.test(f)),
    ),
    ...(isSubTask ? {} : { done: facts['done'] ?? 'done' }),
    place: 'archive',
  };
};

/** What a line of `fieldSync.check()` is about, without the two values. */
export const placeOf = (line: string): string => line.replace(/\): .*/s, ')');

/** One short text for all facts of an entry. */
export const seal = (facts: Facts): string => {
  let h = 5381;
  let g = 52711;
  const text = JSON.stringify(Object.entries(facts).sort(([a], [b]) => (a < b ? -1 : 1)));
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h, 33) ^ text.charCodeAt(i);
    g = Math.imul(g, 31) ^ text.charCodeAt(i);
  }
  return (h >>> 0).toString(36) + (g >>> 0).toString(36);
};
