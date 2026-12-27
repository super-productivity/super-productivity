import { IntentWeights } from './sync-fuzz-actions';
import { SyncFuzzHarness } from './sync-fuzz-harness';
import { FUZZ_PROFILES } from './sync-fuzz-profiles';
import { runFuzz } from './sync-fuzz-runner';
import { keepKarmaAlive } from './sync-fuzz-shrink';
import { DEFECT } from '../../../../field-sync/core/defect';

// A check for the field sync trial: the prototype on seeds it never saw.
const SHARDS = 4;
const shard = Number(/SHARD(\d)/.exec(navigator.userAgent)?.[1] ?? 0);
const TASK_LIFE: IntentWeights = [
  ['renameTask', 3],
  ['editTaskNotes', 2],
  ['track', 4],
  ['doneTask', 1],
  ['addTask', 1],
  ['deleteTask', 0.5],
  ['archiveTask', 1],
  ['restoreTask', 0.5],
];
const TASK_EDITS: IntentWeights = TASK_LIFE.slice(0, 4);
interface Job {
  kind: string;
  name: string;
  defect?: typeof DEFECT.is;
  run: () => ReturnType<typeof runFuzz>;
}
const jobs: Job[] = [];
const add = (
  cells: 'server' | 'folder',
  mix: string,
  weights: IntentWeights,
  from: number,
  n: number,
  defect?: typeof DEFECT.is,
): void => {
  for (let seed = from; seed < from + n; seed++) {
    jobs.push({
      kind: `${cells} ${mix}${defect ? ` DEFECT ${defect}` : ''}`,
      name: String(seed),
      defect,
      run: () => runFuzz({ seed, stepCount: 30, weights, cells }),
    });
  }
};
for (const cells of ['server', 'folder'] as const) {
  const n = cells === 'server' ? 1 : 0.5;
  add(cells, 'edits', TASK_EDITS, 20730000, 120 * n);
  add(cells, 'life', TASK_LIFE, 20730000, 120 * n);
  for (const mix of ['all', 'noReorder', 'replace']) {
    add(cells, mix, FUZZ_PROFILES[mix], 20740000, 40 * n);
  }
}
for (const defect of ['wholeRow', 'totalTime', 'noOrder'] as const) {
  add('server', 'life', TASK_LIFE, 20730000, 12, defect);
}

describe('cells held out', () => {
  afterEach(() => SyncFuzzHarness.dispose());
  it(`shard ${shard}`, async () => {
    const out: unknown[] = [];
    for (let i = shard; i < jobs.length; i += SHARDS) {
      keepKarmaAlive(i);
      const job = jobs[i];
      DEFECT.is = job.defect;
      try {
        const r = await job.run();
        out.push({
          k: job.kind,
          n: job.name,
          ms: Math.round(r.ms),
          steps: r.steps.length,
          s: r.cellStats,
          f: r.failures.map((f) => [
            f.signature,
            f.orderOnly ?? null,
            f.detail.slice(0, 400),
          ]),
        });
      } catch (e) {
        out.push({
          k: job.kind,
          n: job.name,
          error: String((e as Error)?.stack ?? e).slice(0, 600),
        });
      }
      DEFECT.is = undefined;
    }
    fail(`ZZ_START${JSON.stringify(out)}ZZ_END`);
  }, 3_600_000);
});
