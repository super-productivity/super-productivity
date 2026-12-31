import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

type DeviceName = 'A' | 'B' | 'C';

interface Scenario {
  name: string;
  /** What A uploads without getting the response. */
  lost: Intent[];
  /** Edits of the other devices that A has not seen. */
  others: [DeviceName, Intent][];
}

/**
 * #12947: the file has A's ops although A never got the response, so A sends them
 * again. The other devices must still sync when they also have a conflict.
 */
const SCENARIOS: Scenario[] = [
  {
    name: 'a habit reorder beside a conflict of two other devices',
    lost: [['reorderHabits', 0, 1]],
    others: [
      ['B', ['editHabit', 'h1', 'title', 'from B']],
      ['C', ['editHabit', 'h1', 'title', 'from C']],
    ],
  },
  {
    name: 'a new task beside a conflict of two other devices',
    lost: [['addTask', 't9', 'T']],
    others: [
      ['B', ['renameTask', 't1', 'from B']],
      ['C', ['renameTask', 't1', 'from C']],
    ],
  },
  {
    name: 'a new task and an edit that conflicts itself',
    lost: [
      ['addTask', 't9', 'T'],
      ['renameTask', 't1', 'from A'],
    ],
    others: [['C', ['renameTask', 't1', 'from C']]],
  },
];

const ORDERS: DeviceName[][] = [
  ['A', 'B', 'C'],
  ['B', 'A', 'C'],
  ['C', 'B', 'A'],
];

const TRANSPORTS = [
  { name: 'SuperSync', options: undefined },
  { name: 'Dropbox', options: { providerId: SyncProviderId.Dropbox } },
  { name: 'WebDAV', options: { providerId: SyncProviderId.WebDAV } },
  { name: 'WebDAV split', options: { providerId: SyncProviderId.WebDAV, split: true } },
];

describe('a lost upload response beside a conflict (#12947)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  /** The upload lands, but the device only sees a failed sync. */
  const syncWithoutAnswer = async (
    harness: SyncFuzzHarness,
    device: FuzzDevice,
  ): Promise<void> => {
    const upload = device.client.uploadOps.bind(device.client);
    let uploads = 0;
    device.client.uploadOps = async (...args) => {
      await upload(...args);
      uploads++;
      throw new Error('no answer');
    };
    await harness.sync(device);
    device.client.uploadOps = upload;
    expect(uploads).toBe(1);
    expect(harness.events.map(({ kind }) => kind)).toEqual(['sync-error']);
    harness.events.length = 0;
  };

  for (const { name, lost, others } of SCENARIOS) {
    for (const { name: transport, options } of TRANSPORTS) {
      for (const order of ORDERS) {
        it(`${name} (${transport}, ${order.join(', ')})`, async () => {
          const harness = await SyncFuzzHarness.create(options);
          const devices = new Map<DeviceName, FuzzDevice>();
          for (const device of ['A', 'B', 'C'] as const) {
            devices.set(device, await harness.addDevice(device));
          }
          const syncAll = async (): Promise<void> => {
            harness.tick();
            for (const device of order) await harness.sync(devices.get(device)!);
          };
          const a = devices.get('A')!;
          await harness.as(a, async () => {
            for (const intent of SETUP_INTENTS) await executeIntent(harness, intent);
          });
          await harness.sync(a);
          await syncAll();

          for (const intent of lost) {
            harness.tick();
            await harness.as(a, () => executeIntent(harness, intent));
          }
          for (const [device, intent] of others) {
            harness.tick();
            await harness.as(devices.get(device)!, () => executeIntent(harness, intent));
          }
          await syncWithoutAnswer(harness, a);
          for (let round = 0; round < 3; round++) await syncAll();
          for (const device of devices.values()) await harness.restart(device);
          await syncAll();

          expect(harness.events).toEqual([]);
          const fresh = await harness.addDevice('N');
          await harness.sync(fresh);
          const contentOf = (device: FuzzDevice): Promise<unknown> =>
            harness.as(device, async () => {
              const { tasks, habits } = viewOf(await harness.state());
              return {
                tasks: tasks.map(({ id, title }) => ({ id, title })),
                habits: habits.map(({ id, title }) => ({ id, title })),
              };
            });
          const expected = await contentOf(a);
          for (const device of [...devices.values(), fresh]) {
            expect(await contentOf(device))
              .withContext(device.name)
              .toEqual(expected);
          }
        });
      }
    }
  }
});
