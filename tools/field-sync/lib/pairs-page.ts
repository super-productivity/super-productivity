/* eslint-disable -- runs in the page of a bench build, see ../pairs-in-app.mjs */
import '@angular/compiler';
import { Action } from '@ngrx/store';
import { meaningOf } from '../../../src/app/field-sync/meaning-of-actions';
import {
  ACTS as FIRST_ACTS,
  makeWorld,
  PairCtx,
  PairRoot,
} from '../../../src/app/op-log/testing/integration/sync-fuzz/pairs-acts';
import { MORE_ACTS } from '../../../src/app/op-log/testing/integration/sync-fuzz/pairs-acts-more';
import { typedIn } from '../../../src/app/op-log/testing/integration/sync-fuzz/pairs-typed';
import {
  differences,
  Facts,
  factsOf,
  judge,
} from '../../../src/app/op-log/testing/integration/sync-fuzz/pairs-view';
import { undoTaskDeleteMetaReducer } from '../../../src/app/root-store/meta/undo-task-delete.meta-reducer';
import { isAutomatic } from '../../../src/app/util/automatic-action';

const ACTS = { ...FIRST_ACTS, ...MORE_ACTS };
const H = 3_600_000;
declare const bench: any;

/** The services of the app, by what they can do: their names are not kept in a build. */
const CAN: Record<string, string> = {
  ArchiveService: 'moveTasksToArchiveAndFlushArchiveIfDue',
  ArchiveDbAdapter: 'saveArchivesAtomic',
  TaskArchiveService: 'removeTagsFromAllTasks',
};
(globalThis as any).__inject = (token: { name: string }) => {
  const method = CAN[token.name.replace(/^_/, '')];
  for (const [t] of bench._injector.records)
    if (method && typeof t === 'function' && t.prototype?.[method])
      return bench._injector.get(t);
  throw new Error(`Not found in the app: ${token.name}`);
};
const pack = (f: Facts): object => ({ ...f, values: [...f.values], lists: [...f.lists] });
const unpack = (f: any): Facts => ({
  ...f,
  values: new Map(f.values),
  lists: new Map(f.lists),
});

const facts = async (): Promise<Facts> => {
  await bench.flush();
  const { harness } = bench._player;
  // The archive is written on the side.
  await new Promise((r) => setTimeout(r, 150));
  await harness.backup();
  const backup = JSON.parse(bench.backup);
  return factsOf(backup.data ?? backup, bench._player.dayStr(0));
};

(globalThis as any).pairs = {
  /** 'world' or the name of an entry. Returns what it was about and what is to be seen. */
  async act(name: string, who: 'a' | 'b') {
    const player = bench._player;
    const side = {
      touched: [] as string[],
      typed: [] as string[],
      undone: [] as string[],
      sent: [] as string[],
    };
    const root = async () => (await player.harness.state()) as PairRoot;
    const c: PairCtx = {
      s: await root(),
      who,
      day: (offset) => player.dayStr(offset),
      at: (hour, offset = 0) => {
        const d = new Date(player.dayStart + offset * 24 * H + 12 * H);
        d.setHours(hour, 0, 0, 0);
        return d.getTime();
      },
      dispatch: async (...actions: Action[]) => {
        for (const action of actions) {
          side.sent.push(action.type);
          for (const { entity, number } of meaningOf(action).writes ?? []) {
            const [type, id] = entity.split(':');
            const thing = `${type[0].toUpperCase()}${type.slice(1)} ${id}`;
            side.touched.push(thing);
            if (number === 'set') side.typed.push(thing);
          }
          const state = await root();
          side.typed.push(...typedIn(action, state));
          if (/restoreDeletedTask$/.test(action.type))
            side.undone.push(
              ...Object.keys((action as any).deletedTaskEntities).map(
                (id) => `Task ${id}`,
              ),
            );
          // The app keeps what an undo needs to itself. This works it out once more.
          undoTaskDeleteMetaReducer((s: any) => s)(state as any, action);
          bench._isAutomatic = isAutomatic(action);
          try {
            await player.harness.dispatch(action);
          } finally {
            bench._isAutomatic = false;
          }
          await bench.flush();
          if (/rchive|project/i.test(action.type))
            await new Promise((r) => setTimeout(r, 80));
        }
        c.s = await root();
      },
      track: async (id, ms) => {
        if (id && c.s.tasks.entities[id]) {
          side.sent.push('time');
          await player.act({ k: 'tick', id, ms });
          await player.act({ k: 'flush' });
          await bench.flush();
        }
        c.s = await root();
      },
    };
    await player.as(player.harness.current, async () => {
      const actions = await (name === 'world' ? makeWorld : ACTS[name].run)(c);
      if (actions?.length) await c.dispatch(...(actions as Action[]));
    });
    await bench.flush();
    return { ...side, seen: pack(await facts()) };
  },
  async see() {
    return pack(await facts());
  },
  judge(final: any, base: any, steps: any[], one: any, other?: any, skipped = -1) {
    return judge(
      unpack(final),
      unpack(base),
      steps.map((s) => ({ ...s, before: unpack(base), after: unpack(s.after) })),
      unpack(one),
      other && unpack(other),
      skipped,
    );
  },
  differ(x: any, y: any, typed: string[]) {
    return differences(unpack(x), unpack(y), typed);
  },
};
