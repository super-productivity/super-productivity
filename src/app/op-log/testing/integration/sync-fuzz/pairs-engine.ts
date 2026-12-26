/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import { AppStateActions } from '../../../../root-store/app-state/app-state.actions';
import {
  AppStateSnapshot,
  StateSnapshotService,
} from '../../../backup/state-snapshot.service';
import { ValidateStateService } from '../../../validation/validate-state.service';
import {
  archiveProject,
  completeProject,
} from '../../../../features/project/store/project.actions';
import { setSimpleCounterCounterForDate } from '../../../../features/simple-counter/store/simple-counter.actions';
import { removeTimeSpent } from '../../../../features/tasks/store/task.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { CellCore, CellWrite } from './cells-bridge';
import { EngineName, Player, withSimDate } from './days-engine';
import { ACTS, makeWorld, PairCtx, PairRoot } from './pairs-acts';
import { differences, Facts, factsOf, Finding, judge, SOFT } from './pairs-view';
import { RecordServer } from './cells-transports';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const H = 3_600_000;

export interface PairResult {
  e: string;
  pair: [string, string];
  /** Which device sent its change first. */
  sent: 'first' | 'second';
  findings: Finding[];
  /** Devices that do not agree in the end. */
  split: string[];
  /** Dialogs, stops and errors of the sync. */
  events: string[];
  isValid: boolean;
  problems: string[];
  /** The act could not be done, so there is nothing to judge. */
  isIdle?: boolean;
  ms: number;
}

/** The cells a command names, so that writing the same value again still counts. */
const namesOf = (action: Action): CellWrite[] => {
  const a = action as unknown as Record<string, unknown>;
  const { type } = action;
  const id = (a['taskId'] ?? a['id'] ?? (a['task'] as { id: string })?.id) as string;
  // Becoming a subtask or a main task also drops the plan or copies tags.
  if (/convertTo(Sub|Main)Task/i.test(type))
    return [{ entity: `task:${id}`, field: 'parentId', isOnly: true }];
  if (type === removeTimeSpent.type)
    return [{ entity: `task:${id}`, field: 'timeSpentOnDay', number: 'add' }];
  if (type === setSimpleCounterCounterForDate.type)
    return [{ entity: `habit:${id}`, field: 'countOnDay', number: 'set' }];
  if (type === archiveProject.type)
    return [{ entity: `project:${id}`, field: 'isArchived' }];
  if (type === completeProject.type)
    return ['isArchived', 'isDone'].map((field) => ({ entity: `project:${id}`, field }));
  for (const [key, row] of [
    ['task', 'task'],
    ['project', 'project'],
    ['tag', 'tag'],
    ['note', 'note'],
    ['simpleCounter', 'habit'],
    ['taskRepeatCfg', 'repeat'],
    ['section', 'section'],
    ['issueProvider', 'provider'],
  ]) {
    const update = a[key] as { id: string; changes?: object } | undefined;
    if (update?.changes)
      return Object.keys(update.changes).map((field) => ({
        entity: `${row}:${update.id}`,
        field,
        ...(field === 'timeSpentOnDay' || field === 'countOnDay'
          ? { number: 'set' as const }
          : {}),
      }));
  }
  const due = (task: string): CellWrite[] => [
    { entity: `task:${task}`, field: 'dueDay' },
  ];
  if (/planTasksForToday/i.test(type)) return (a['taskIds'] as string[]).flatMap(due);
  if (/Schedule|Plan Task/i.test(type) && id) return due(id);
  return [];
};

export interface Side {
  player: Player;
  harness: SyncFuzzHarness;
  cells?: CellCore;
  today: string;
  dayStart: number;
  /** What the last command was about, also if it wrote the value that was already there. */
  touched: string[];
  /** What it typed a number into. */
  typed: string[];
}

export const world = async (engine: EngineName): Promise<Side> => {
  const cells = engine.startsWith('new server')
    ? new CellCore(false)
    : engine.startsWith('new file')
      ? new CellCore('file')
      : engine.startsWith('new folder')
        ? new CellCore(true)
        : undefined;
  CellCore.isCheckingJumps = !!cells;
  RecordServer.pageSize = 500;
  RecordServer.isTellingHead = true;
  const harness = await SyncFuzzHarness.create(
    / (webdav|dropbox)/.test(engine)
      ? {
          split: 'auto',
          providerId: / dropbox/.test(engine)
            ? SyncProviderId.Dropbox
            : SyncProviderId.WebDAV,
        }
      : undefined,
    cells,
  );
  // `mixed`: only device A has the simple log. The new device F at the end has today's.
  if (/^(simple|mixed)/.test(engine))
    harness.useSimpleLog(
      new Set(engine.split('+').slice(1)),
      (name) => engine.startsWith('simple') || name === 'A',
    );
  const next = new Date();
  next.setHours(0, 0, 0, 0);
  next.setDate(next.getDate() + 1);
  const dayStart = next.getTime();
  const player = new Player(harness, engine, dayStart);
  return {
    player,
    harness,
    cells,
    today: player.dayStr(0),
    dayStart,
    touched: [],
    typed: [],
  };
};

/** One command on one device, and what the prototype writes for it. */
export const act = async (
  side: Side,
  device: FuzzDevice,
  who: 'a' | 'b',
  run: (c: PairCtx) => Action[] | Promise<Action[] | void> | void,
): Promise<boolean> => {
  const { player, harness, cells, today, dayStart } = side;
  side.touched = [];
  side.typed = [];
  let isIdle = true;
  await player.as(device, async () => {
    const root = async (): Promise<PairRoot> =>
      (await harness.state()) as unknown as PairRoot;
    const names: CellWrite[] = [];
    const capture = async (): Promise<void> =>
      cells?.captureIntent(
        device.name,
        device.clientId,
        await TestBed.inject(StateSnapshotService).getStateSnapshotAsync(),
        false,
        names.splice(0),
        today,
      );
    const c: PairCtx = {
      s: await root(),
      who,
      day: (offset) => player.dayStr(offset),
      at: (hour, offset = 0) => {
        const d = new Date(dayStart + (player.day + offset) * 24 * H + 12 * H);
        d.setHours(hour, 0, 0, 0);
        return d.getTime();
      },
      dispatch: async (...actions) => {
        for (const action of actions) {
          isIdle = false;
          const named = namesOf(action);
          names.push(...named);
          for (const { entity, number } of named) {
            const [type, id] = entity.split(':');
            const thing = `${type[0].toUpperCase()}${type.slice(1)} ${id}`;
            side.touched.push(thing);
            if (number === 'set') side.typed.push(thing);
          }
          await harness.dispatch(action);
        }
        c.s = await root();
      },
      track: async (id, ms) => {
        if (id && c.s.tasks.entities[id]) {
          isIdle = false;
          await player.act({ k: 'tick', id, ms });
          await player.act({ k: 'flush' });
        }
        c.s = await root();
      },
    };
    const actions = await run(c);
    if (actions?.length) await c.dispatch(...actions);
    await player.repairToday();
    await capture();
  });
  return isIdle;
};

export const syncAs = async (side: Side, device: FuzzDevice): Promise<void> => {
  const { harness, player } = side;
  const original = harness.as.bind(harness);
  harness.as = (async (d: FuzzDevice, fn: () => Promise<unknown>) => {
    harness.as = original;
    return player.as(d, fn);
  }) as typeof harness.as;
  try {
    await harness.sync(device);
  } finally {
    harness.as = original;
  }
};

const NOON = 12 * H;

/** Makes the world, does both changes and returns what every step looked like. */
const play = async (
  engineName: string,
  pair: [string, string],
  sent: 'first' | 'second',
  isOtherWay = false,
): Promise<
  Pick<PairResult, 'events' | 'isValid' | 'problems' | 'isIdle'> & {
    before: Facts;
    a: Facts;
    b: Facts;
    touched: [string[], string[]];
    typed: [string[], string[]];
    ends: Facts[];
    side: Side;
  }
> => {
  const engine = engineName as EngineName;
  const side = await world(engine);
  const { harness, player, today, dayStart, cells } = side;
  const view = async (device: FuzzDevice): Promise<[AppStateSnapshot, Facts]> => {
    const state = await harness.syncedState(device);
    return [state, factsOf(state, today)];
  };
  const isOne = engine === 'ideal';
  const newDay = (device: FuzzDevice): Promise<unknown> =>
    player.as(device, () =>
      harness.dispatch(
        AppStateActions.setTodayString({ todayStr: today, startOfNextDayDiffMs: 0 }),
      ),
    );
  harness.setTime(dayStart + 8 * H, 0);
  harness.setPristineToday(today);
  const A = await harness.addDevice('A');
  await newDay(A);
  await act(side, A, 'a', makeWorld);
  let B = A;
  if (!isOne) {
    B = await harness.addDevice('B');
    await newDay(B);
    for (const d of [A, B, A, B]) await syncAs(side, d);
  }
  const [, before] = await view(B);
  harness.events.length = 0;
  const touched: [string[], string[]] = [[], []];
  const typed: [string[], string[]] = [[], []];
  const first = async (): Promise<[boolean, Facts]> => {
    harness.setTime(dayStart + NOON, 0);
    const isIdle = await act(side, A, 'a', ACTS[pair[0]].run);
    touched[0] = side.touched;
    typed[0] = side.typed;
    return [isIdle, (await view(A))[1]];
  };
  const second = async (): Promise<[boolean, Facts]> => {
    harness.setTime(dayStart + NOON + 5 * 60_000, 0);
    const isIdle = pair[1] ? await act(side, B, 'b', ACTS[pair[1]].run) : false;
    touched[1] = side.touched;
    typed[1] = side.typed;
    return [isIdle, (await view(B))[1]];
  };
  const later = isOtherWay ? await second() : undefined;
  const [isIdleA, a] = await first();
  const [isIdleB, b] = later ?? (await second());
  harness.setTime(dayStart + NOON + 10 * 60_000, 0);
  const devices = [A];
  if (!isOne) {
    const order = sent === 'first' ? [A, B] : [B, A];
    for (const d of [...order, ...order, ...order]) await syncAs(side, d);
    const F = await harness.addDevice('F');
    await newDay(F);
    await syncAs(side, F);
    devices.push(B, F);
  }
  const ends: Facts[] = [];
  let isValid = true;
  const problems: string[] = [];
  for (const device of devices) {
    const [state, facts] = await view(device);
    ends.push(facts);
    const validation = await player.as(device, () =>
      TestBed.inject(ValidateStateService).validateState(
        state as unknown as Record<string, unknown>,
      ),
    );
    if (!validation.isValid) {
      isValid = false;
      problems.push(
        `${device.name}: ${(validation.typiaErrors ?? [])
          .slice(0, 3)
          .map((e) => {
            const { path, expected } = e as { path: string; expected: string };
            return `${path} ${expected}`;
          })
          .join('; ')} ${validation.crossModelError ?? ''}`.slice(0, 300),
      );
    }
  }
  if (cells) {
    for (const [name, n] of Object.entries(cells.stats))
      if (name.startsWith('jump')) problems.push(`${name} x${n}`);
  }
  return {
    before,
    a,
    b,
    touched,
    typed,
    ends,
    side,
    isIdle: isIdleA || isIdleB,
    isValid,
    problems,
    events: harness.events.map((e) => `${e.device} ${e.kind}: ${e.detail.slice(0, 160)}`),
  };
};

export const runPair = (
  engines: string[],
  pair: [string, string],
  setDefect: (defect?: string) => void,
): Promise<PairResult[]> =>
  withSimDate(async () => {
    const out: PairResult[] = [];
    const one = await play('ideal', pair, 'first');
    let other: Awaited<ReturnType<typeof play>> | undefined;
    await SyncFuzzHarness.dispose();
    for (const name of engines) {
      const [spec, defect] = name.split('!');
      const [engine, order] = spec.split('@') as [string, 'first' | 'second' | undefined];
      for (const sent of order ? [order] : (['first', 'second'] as const)) {
        const started = performance.now();
        setDefect(defect);
        try {
          const r = await play(engine, pair, sent);
          const [first, ...others] = r.ends;
          const judged = (swapped?: Facts): Finding[] =>
            judge(
              r.ends[r.ends.length - 1],
              r.before,
              [
                {
                  who: 'first',
                  name: pair[0],
                  before: r.before,
                  after: r.a,
                  touched: r.touched[0],
                  typed: r.typed[0],
                },
                {
                  who: 'second',
                  name: pair[1],
                  before: r.before,
                  after: r.b,
                  touched: r.touched[1],
                  typed: r.typed[1],
                },
              ],
              one.ends[0],
              swapped,
            );
          let findings = judged();
          if (pair[1] && findings.some(([kind]) => !SOFT.test(kind))) {
            await SyncFuzzHarness.dispose();
            other ??= await play('ideal', pair, 'first', true);
            findings = judged(other.isIdle ? undefined : other.ends[0]);
          }
          out.push({
            e: name,
            pair,
            sent,
            findings,
            split: [...new Set(others.flatMap((x) => differences(first, x)))].slice(
              0,
              12,
            ),
            events: r.events.slice(0, 6),
            isValid: r.isValid,
            problems: r.problems.slice(0, 8),
            isIdle: r.isIdle,
            ms: Math.round(performance.now() - started),
          });
        } catch (e) {
          out.push({
            e: name,
            pair,
            sent,
            findings: [['error', String((e as Error)?.stack ?? e).slice(0, 500)]],
            split: [],
            events: [],
            isValid: true,
            problems: [],
            ms: Math.round(performance.now() - started),
          });
        }
        setDefect(undefined);
        await SyncFuzzHarness.dispose();
      }
    }
    return out;
  });
