import { DEFECT } from '../../../../field-sync/core/defect';
import { UNDECLARED } from '../../../../field-sync/core/flatten';
import { runMix } from './mix-engine';
import { runPair } from './pairs-engine';
import { PAIR_ENGINES, PAIR_RUN, PAIRS } from './pairs-jobs';
import { SyncFuzzHarness } from './sync-fuzz-harness';
import { keepKarmaAlive } from './sync-fuzz-shrink';

// A test for the field sync trial.
// They mostly wait for their own database, so there are more of them than cores.
const SHARDS = 8;
const pairShard = Number(/SHARD(\d)/.exec(navigator.userAgent)?.[1] ?? 0);

describe('two changes at the same time', () => {
  afterEach(() => SyncFuzzHarness.dispose());
  it(`shard ${pairShard}`, async () => {
    const out: unknown[] = [];
    for (let i = pairShard; i < PAIRS.length; i += SHARDS) {
      keepKarmaAlive(i);
      try {
        const setDefect = (defect?: string): void => {
          DEFECT.is = defect as typeof DEFECT.is;
        };
        const [first, second] = PAIRS[i];
        out.push(
          ...(first === 'mix'
            ? await runMix(PAIR_ENGINES, Number(second), setDefect)
            : await runPair(PAIR_ENGINES, PAIRS[i], setDefect)),
        );
      } catch (e) {
        out.push({
          pair: PAIRS[i],
          error: String((e as Error)?.stack ?? e).slice(0, 600),
        });
      }
    }
    const extra = JSON.stringify([...UNDECLARED]);
    fail(
      `ZZ_RUN=${PAIR_RUN} ZZ_SHARD${pairShard} ZZ_FIELDS${extra} ZZ_START${JSON.stringify(out)}ZZ_END`,
    );
  }, 3_600_000);
});
