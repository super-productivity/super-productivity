import {
  increaseSimpleCounterCounterToday,
  setSimpleCounterCounterForDate,
  setSimpleCounterCounterToday,
  updateSimpleCounter,
} from '../../../../features/simple-counter/store/simple-counter.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, fuzzDay, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const HABIT_ID = 'h1';

type DeviceName = 'A' | 'B' | 'C';
/**
 * `countOld` is a count of a released client, which sends the total only.
 * `syncNoAnswer` uploads but never gets the response, `syncOneUpload` goes
 * offline after its first upload.
 */
type Step = [
  DeviceName,
  (
    | 'count'
    | 'takeBack'
    | 'countOld'
    | 'setTo5'
    | 'rename'
    | 'reorder'
    | 'sync'
    | 'syncNoAnswer'
    | 'syncOneUpload'
  ),
];

interface Scenario {
  name: string;
  before?: Step[];
  steps: Step[];
  expected: number;
}

/** #12925: counts of one habit that devices make before they see each other's. */
const SCENARIOS: Scenario[] = [
  {
    name: 'one count each',
    steps: [
      ['A', 'count'],
      ['B', 'count'],
    ],
    expected: 2,
  },
  {
    name: 'counts on three devices',
    steps: [
      ['A', 'count'],
      ['B', 'count'],
      ['B', 'count'],
      ['C', 'count'],
    ],
    expected: 4,
  },
  {
    name: 'a count after the first one was uploaded',
    steps: [
      ['A', 'count'],
      ['A', 'sync'],
      ['B', 'count'],
      ['A', 'count'],
    ],
    expected: 3,
  },
  {
    name: 'counts across a merge',
    steps: [
      ['A', 'count'],
      ['B', 'count'],
      ['C', 'count'],
      ['A', 'sync'],
      ['B', 'sync'],
      ['A', 'count'],
    ],
    expected: 4,
  },
  {
    name: 'a count taken back beside a count',
    before: [
      ['A', 'count'],
      ['A', 'count'],
    ],
    steps: [
      ['A', 'takeBack'],
      ['B', 'count'],
    ],
    expected: 2,
  },
  {
    name: 'a count whose upload response was lost',
    steps: [
      ['A', 'count'],
      ['A', 'syncNoAnswer'],
      ['A', 'count'],
      ['B', 'count'],
      ['B', 'sync'],
    ],
    expected: 3,
  },
  {
    name: 'a merge whose upload response was lost',
    steps: [
      ['A', 'count'],
      ['B', 'count'],
      ['B', 'sync'],
      ['A', 'syncNoAnswer'],
      ['A', 'count'],
      ['C', 'sync'],
      ['C', 'count'],
      ['C', 'sync'],
    ],
    expected: 4,
  },
  {
    name: 'counts to send again after a crossing reorder',
    steps: [
      ['A', 'count'],
      ['A', 'count'],
      ['B', 'reorder'],
      ['B', 'sync'],
      ['A', 'syncOneUpload'],
      ['C', 'count'],
      ['C', 'sync'],
    ],
    expected: 3,
  },
  // The rename survives as a row that holds only the title, so it dropped no count.
  {
    name: 'counts beside a rename on a third device',
    steps: [
      ['B', 'rename'],
      ['C', 'count'],
      ['A', 'count'],
      ['A', 'sync'],
      ['B', 'sync'],
      ['C', 'sync'],
    ],
    expected: 2,
  },
  {
    name: 'counts beside a merge and a rename on a third device',
    steps: [
      ['B', 'rename'],
      ['C', 'count'],
      ['C', 'count'],
      ['C', 'sync'],
      ['C', 'count'],
      ['C', 'count'],
      ['C', 'count'],
      ['A', 'count'],
      ['A', 'sync'],
      ['B', 'sync'],
      ['C', 'sync'],
    ],
    expected: 6,
  },
  // A row that resolved a rename or a set value by last-write-wins may have dropped
  // counts already. A count beside it is no exception to that rule, or it would
  // bring the lower total back.
  {
    name: 'a count beside the row of a rename, which wins as before',
    steps: [
      ['B', 'count'],
      ['B', 'count'],
      ['B', 'count'],
      ['B', 'sync'],
      ['A', 'rename'],
      ['A', 'count'],
      ['A', 'sync'],
      ['B', 'count'],
      ['B', 'sync'],
    ],
    expected: 4,
  },
  {
    name: 'a count beside the row of a set value, which wins as before',
    steps: [
      ['B', 'setTo5'],
      ['B', 'sync'],
      ['A', 'count'],
      ['A', 'sync'],
      ['B', 'count'],
      ['B', 'sync'],
    ],
    expected: 6,
  },
  {
    name: 'a newer value the user set, which wins as before',
    steps: [
      ['A', 'count'],
      ['B', 'setTo5'],
    ],
    expected: 5,
  },
  {
    name: 'a newer count of a released client, which wins as before',
    steps: [
      ['A', 'count'],
      ['A', 'count'],
      ['B', 'countOld'],
    ],
    expected: 1,
  },
];

const ORDERS: DeviceName[][] = [
  ['A', 'B', 'C'],
  ['B', 'A', 'C'],
  ['C', 'B', 'A'],
];

describe('concurrent counts of a habit (#12925)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const countOf = async (harness: SyncFuzzHarness): Promise<number> =>
    viewOf(await harness.state()).habits.find(({ id }) => id === HABIT_ID)?.countOnDay[
      fuzzDay()
    ] ?? 0;

  const edit = async (harness: SyncFuzzHarness, what: Step[1]): Promise<void> => {
    const today = fuzzDay();
    if (what === 'reorder') {
      await executeIntent(harness, ['reorderHabits', 0, 1]);
      return;
    }
    if (what === 'rename') {
      return harness.dispatch(
        updateSimpleCounter({
          simpleCounter: { id: HABIT_ID, changes: { title: 'renamed' } },
        }),
      );
    }
    if (what === 'setTo5') {
      return harness.dispatch(
        setSimpleCounterCounterForDate({ id: HABIT_ID, newVal: 5, date: today }),
      );
    }
    const increaseBy = what === 'takeBack' ? -1 : 1;
    const newVal = (await countOf(harness)) + increaseBy;
    await harness.dispatch(
      increaseSimpleCounterCounterToday({ id: HABIT_ID, increaseBy, today }),
    );
    await harness.dispatch(
      setSimpleCounterCounterToday({
        id: HABIT_ID,
        newVal,
        today,
        ...(what === 'countOld' ? {} : { increaseBy }),
      }),
    );
  };

  /** A sync that loses its connection; only the error it reports is expected. */
  const syncCutOff = async (
    harness: SyncFuzzHarness,
    device: FuzzDevice,
    what: 'syncNoAnswer' | 'syncOneUpload',
  ): Promise<void> => {
    const upload = device.client.uploadOps.bind(device.client);
    let uploads = 0;
    device.client.uploadOps = async (...args) => {
      uploads++;
      if (what === 'syncOneUpload' && uploads > 1) throw new Error('offline');
      const result = await upload(...args);
      if (what === 'syncNoAnswer') throw new Error('no answer');
      return result;
    };
    await harness.sync(device);
    device.client.uploadOps = upload;
    expect(uploads).toBeGreaterThan(0);
    expect(harness.events.every(({ kind }) => kind === 'sync-error')).toBe(true);
    harness.events.length = 0;
  };

  for (const { name, before = [], steps, expected } of SCENARIOS) {
    for (const order of ORDERS) {
      for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
        it(`${name} (${providerId ?? 'SuperSync'}, ${order.join(', ')})`, async () => {
          const harness = await SyncFuzzHarness.create(providerId && { providerId });
          const devices = new Map<DeviceName, FuzzDevice>();
          for (const device of ['A', 'B', 'C'] as const) {
            devices.set(device, await harness.addDevice(device));
          }
          const syncAll = async (): Promise<void> => {
            harness.tick();
            for (const device of order) await harness.sync(devices.get(device)!);
          };
          const run = async ([device, what]: Step): Promise<void> => {
            harness.tick();
            if (what === 'sync') {
              await harness.sync(devices.get(device)!);
            } else if (what === 'syncNoAnswer' || what === 'syncOneUpload') {
              await syncCutOff(harness, devices.get(device)!, what);
            } else {
              await harness.as(devices.get(device)!, () => edit(harness, what));
            }
          };

          await harness.as(devices.get('A')!, async () => {
            for (const intent of SETUP_INTENTS) await executeIntent(harness, intent);
          });
          for (const step of before) await run(step);
          await harness.sync(devices.get('A')!);
          await syncAll();
          for (const step of steps) await run(step);
          for (let round = 0; round < 3; round++) await syncAll();
          // Further syncs write nothing: no device keeps answering the other one.
          const uploaded = harness.wire.latestSeq;
          await syncAll();
          expect(harness.wire.latestSeq).withContext('ops uploaded').toBe(uploaded);
          for (const device of devices.values()) await harness.restart(device);
          const fresh = await harness.addDevice('N');
          await harness.sync(fresh);

          const habitsOf = (device: FuzzDevice): Promise<unknown> =>
            harness.as(device, async () =>
              viewOf(await harness.state()).habits.map(({ title, countOnDay }) => ({
                title,
                countOnDay,
              })),
            );
          const habits = await habitsOf(fresh);
          for (const device of [...devices.values(), fresh]) {
            expect(await habitsOf(device))
              .withContext(device.name)
              .toEqual(habits);
            expect(await harness.as(device, () => countOf(harness)))
              .withContext(device.name)
              .toBe(expected);
          }
          expect(harness.events).toEqual([]);
        });
      }
    }
  }
});
