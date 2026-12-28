import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import { TaskSharedActions } from '../../../../../../root-store/meta/task-shared.actions';
import { OperationLogStoreService } from '../../../../../persistence/operation-log-store.service';
import { compare, DayResult, EngineName, runDay } from '../../days-engine';
import { DAYS, RUN } from '../../days-jobs';
import { Player } from '../../days-player';
import { makeDay, REPEATS } from '../../days-script';
import { SyncFuzzHarness } from '../../sync-fuzz-harness';
import { keepKarmaAlive } from '../../sync-fuzz-shrink';
import { makeRealDay } from './clash-real-days';
import { makeScene } from './clash-scenes';

// Plays days and keeps what the server would have stored with today's sync. See clash-play.ts.
const SHARDS = 4;
const THREE = [...REPEATS];
const shard = Number(/SHARD(\d)/.exec(navigator.userAgent)?.[1] ?? 0);

/** One stored row, without its content. Times in seconds since the simulated midnight. */
type LogRow = [
  dev: string,
  action: string,
  opType: string,
  type: string,
  ids: string[],
  made: number,
  arrived: number,
  clock: Record<string, number>,
];
/** One change that a device made itself: its number, and whether the device gave it up. */
type OwnRow = [n: number, isGivenUp: number, action: string, type: string, ids: string[]];

/**
 * Copies of repeating tasks as `_getTaskFromRepeatCfg` builds them: with empty notes, or with the
 * unticked list of the series. The player leaves the notes out. `created` is noon on every device, in
 * the app too (`getRepeatScanDates`); a name that ends with `+own` gives every device its own.
 */
const list = Array.from({ length: 10 }, (_, i) => `- [ ] line ${i + 1}`).join('\n');
let variant = '';
interface Runs {
  _run(...actions: Action[]): Promise<void>;
}
const playerRuns = Player.prototype as unknown as Runs;
const plainRun = playerRuns._run;
playerRuns._run = function (this: Runs, ...actions): Promise<void> {
  const asApp = actions.map((action) => {
    if (action.type !== TaskSharedActions.addTask.type) return action;
    const add = action as ReturnType<typeof TaskSharedActions.addTask>;
    if (!add.task.repeatCfgId || variant === 'old') return action;
    const notes = variant === 'list' && add.task.repeatCfgId === 'rMail' ? list : '';
    const own = variant === 'own' ? { created: Date.now() } : {};
    return { ...add, task: { ...add.task, notes, ...own } };
  });
  return plainRun.apply(this, asApp);
};

const kindsOf = (result: DayResult, ideal: DayResult, kept: string[] = []): string[] => {
  const names = Object.keys(result.final);
  const free = new Set([...ideal.ambiguous, ...kept]);
  const diffs = [
    ...names.flatMap((n) => compare(result.final[n], ideal.final['A'], free, true)),
    ...names.slice(1).flatMap((n) => compare(result.final[n], result.final[names[0]])),
  ];
  return [...new Set(diffs.map(([kind, what]) => `${kind}: ${what}`.slice(0, 90)))]
    .filter((k) => !/^(order|session|list sortedToday)/.test(k))
    .slice(0, 12);
};

if (typeof describe === 'function')
  describe('days for the clash report', () => {
    afterEach(() => SyncFuzzHarness.dispose());
    it(`shard ${shard}`, async () => {
      const out: unknown[] = [];
      let harness: SyncFuzzHarness | undefined;
      const create = SyncFuzzHarness.create;
      SyncFuzzHarness.create = async (...args) => (harness = await create(...args));
      for (let i = shard; i < DAYS.length; i += SHARDS) {
        const job = DAYS[i];
        const isWithout = /^scene-\w+plain-|^real-no/.test(job.p);
        REPEATS.splice(0, REPEATS.length, ...(isWithout ? [] : THREE));
        if (job.p.includes('nightmany'))
          REPEATS.push(...Array.from({ length: 7 }, (_, r) => `rMore${r}`));
        const [name, wanted = ''] = job.p.split('+');
        variant = wanted;
        const script = job.p.startsWith('scene-')
          ? makeScene(name, job.seed)
          : job.p.startsWith('real-')
            ? makeRealDay(name, job.seed)
            : makeDay(job.seed, name, job.mode);
        keepKarmaAlive(job.seed);
        const ideal = await runDay(script, 'ideal');
        for (const engine of job.engines) {
          keepKarmaAlive(job.seed);
          const day: Record<string, unknown> = { p: job.p, seed: job.seed, e: engine };
          try {
            const result = await runDay(script, engine as EngineName);
            day['wrong'] = kindsOf(result, ideal, script.kept);
            // What stays different between the devices, whatever is right.
            const names = Object.keys(result.final);
            day['split'] = names
              .slice(1)
              .flatMap((n) =>
                compare(result.final[n], result.final[names[0]]).map(
                  ([kind, what]) => `${n}${names[0]} ${kind}: ${what}`,
                ),
              )
              .filter((k) => !/ (order|session|list sortedToday)/.test(k))
              .slice(0, 20);
            day['events'] = result.events.slice(0, 6);
            if (engine === 'today server') {
              const base = result.baseItems;
              const { rows } = harness!.server;
              const start = rows[base]?.receivedAt ?? 0;
              const midnight = new Date(start).setHours(0, 0, 0, 0);
              const t = (time: number): number => Math.round((time - midnight) / 1000);
              day['base'] = rows
                .slice(0, base)
                .map((r) => [r.op.clientId, r.op.vectorClock]);
              day['rows'] = rows
                .slice(base)
                .map(
                  (r): LogRow => [
                    r.op.clientId,
                    r.op.actionType,
                    r.op.opType,
                    r.op.entityType,
                    r.op.entityIds?.length ? r.op.entityIds : [r.op.entityId ?? ''],
                    t(r.clientTimestamp),
                    t(r.receivedAt),
                    r.op.vectorClock,
                  ],
                );
              const own: Record<string, OwnRow[]> = {};
              for (const device of harness!.devices) {
                const all = await harness!.as(device, () =>
                  TestBed.inject(OperationLogStoreService).getOpsAfterSeq(0),
                );
                own[device.clientId] = all
                  .filter((e) => e.op.clientId === device.clientId)
                  .map(({ op, rejectedAt }) => [
                    op.vectorClock[op.clientId],
                    rejectedAt ? 1 : 0,
                    op.actionType,
                    op.entityType,
                    op.entityIds?.length ? op.entityIds : [op.entityId ?? ''],
                  ]);
              }
              day['own'] = own;
            }
          } catch (e) {
            day['error'] = String((e as Error)?.stack ?? e).slice(0, 600);
          }
          await SyncFuzzHarness.dispose();
          out.push(day);
        }
      }
      SyncFuzzHarness.create = create;
      fail(`ZZ_RUN=${RUN} ZZ_SHARD${shard} ZZ_START${JSON.stringify(out)}ZZ_END`);
    }, 3_600_000);
  });
