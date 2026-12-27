import { DEFECT } from '../../../../field-sync/core/defect';
import { compare, DayResult, EngineName, runDay, Seen } from './days-engine';
import { DAYS, RUN } from './days-jobs';
import { makeDay } from './days-script';
import { SyncFuzzHarness } from './sync-fuzz-harness';
import { keepKarmaAlive } from './sync-fuzz-shrink';

// A benchmark for the field sync trial.
const SHARDS = 4;
const shard = Number(/SHARD(\d)/.exec(navigator.userAgent)?.[1] ?? 0);

/** `ambiguous`: tasks changed after somebody else archived or deleted them. */
const againstIdeal = (
  seen: Seen,
  ideal: DayResult,
  kept: string[] = [],
): [string, string][] =>
  compare(seen, ideal.final['A'], new Set([...ideal.ambiguous, ...kept]), true);

/** One day on some engines, compared with the same day on a single device. */
export const runJob = async (job: (typeof DAYS)[number]): Promise<unknown[]> => {
  const out: unknown[] = [];
  const script = makeDay(job.seed, job.p, job.mode);
  keepKarmaAlive(job.seed);
  const ideal = await runDay(script, 'ideal');
  await SyncFuzzHarness.dispose();
  for (const name of job.engines) {
    const [engine, defect] = name.split('!') as [EngineName, string | undefined];
    keepKarmaAlive(job.seed);
    DEFECT.is = defect as typeof DEFECT.is;
    const row: Record<string, unknown> = {
      p: job.p,
      mode: job.mode,
      seed: job.seed,
      s: job.s,
      e: name,
      x: script.crossings.map((c) => [c.entity, ...c.kinds, Math.round(c.ageMs / 1000)]),
      acts: script.userActs,
      tracked: script.trackedMs,
    };
    try {
      const result = await runDay(script, engine);
      const names = Object.keys(result.final);
      const wrong: Record<string, [string, string][]> = {};
      for (const n of names) {
        const diff = againstIdeal(result.final[n], ideal, script.kept);
        if (diff.length) wrong[n] = diff.slice(0, 20);
      }
      const split: Record<string, [string, string][]> = {};
      for (const n of names.slice(1)) {
        const diff = compare(result.final[n], result.final[names[0]]);
        if (diff.length) split[n] = diff.slice(0, 20);
      }
      row['wrong'] = wrong;
      row['split'] = split;
      row['events'] = result.events.slice(0, 12);
      row['errors'] = result.errors.slice(0, 8);
      row['strict'] = result.strict;
      row['faults'] = result.faults;
      row['cost'] = result.cost;
      row['ms'] = result.ms;
      row['skipped'] = result.skipped.slice(0, 20);
      row['idealSkipped'] = ideal.skipped.slice(0, 20);
      row['ambiguous'] = ideal.ambiguous;
      row['base'] = result.baseItems;
    } catch (e) {
      row['error'] = String((e as Error)?.stack ?? e).slice(0, 900);
    }
    DEFECT.is = undefined;
    await SyncFuzzHarness.dispose();
    out.push(row);
  }
  return out;
};

if (typeof describe === 'function')
  describe('regular days', () => {
    afterEach(() => SyncFuzzHarness.dispose());
    it(`shard ${shard}`, async () => {
      const out: unknown[] = [];
      for (let i = shard; i < DAYS.length; i += SHARDS)
        out.push(...(await runJob(DAYS[i])));
      fail(`ZZ_RUN=${RUN} ZZ_SHARD${shard} ZZ_START${JSON.stringify(out)}ZZ_END`);
    }, 3_600_000);
  });
