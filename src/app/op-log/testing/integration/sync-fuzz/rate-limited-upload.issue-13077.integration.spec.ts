import { MAX_OPS_PER_UPLOAD_REQUEST } from '../../../core/operation-log.const';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/** Three requests' worth of new tasks, as after an import. */
const IMPORTED_TASKS: Intent[] = Array.from(
  { length: 3 * MAX_OPS_PER_UPLOAD_REQUEST },
  (_, i) => ['addTask', `imported${i}`, 'T'],
);

/**
 * #13077: an import of several thousand tasks needs more upload requests than
 * the server allows per minute. Each sync has to keep what the server took
 * before the limit, or every later sync sends the same first requests again and
 * none of them gets past the limit.
 */
describe('an upload that the server cuts short with a rate limit (#13077)', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const setUp = async (): Promise<{
    harness: SyncFuzzHarness;
    a: FuzzDevice;
    b: FuzzDevice;
  }> => {
    const harness = await SyncFuzzHarness.create();
    const a = await harness.addDevice('A');
    const b = await harness.addDevice('B');
    await harness.as(a, async () => {
      for (const intent of SETUP_INTENTS) await executeIntent(harness, intent);
    });
    for (const device of [a, b, a]) await harness.sync(device);
    return { harness, a, b };
  };

  const edit = async (
    harness: SyncFuzzHarness,
    device: FuzzDevice,
    intents: Intent[],
  ): Promise<void> => {
    harness.tick();
    await harness.as(device, async () => {
      for (const intent of intents) await executeIntent(harness, intent);
    });
  };

  /** One sync in a minute in which the server takes a single upload request. */
  const syncWithinLimit = async (
    harness: SyncFuzzHarness,
    device: FuzzDevice,
  ): Promise<{ sent: string[]; events: string[] }> => {
    const upload = device.client.uploadOps;
    let sent: string[] = [];
    device.client.uploadOps = async (...args) => {
      if (sent.length > 0) {
        throw new Error('SuperSync API error: 429 Too Many Requests');
      }
      sent = args[0].map(({ id }) => id);
      return upload.apply(device.client, args);
    };
    await harness.sync(device);
    device.client.uploadOps = upload;
    return { sent, events: harness.events.splice(0).map(({ kind }) => kind) };
  };

  const contentOf = (harness: SyncFuzzHarness, device: FuzzDevice): Promise<unknown> =>
    harness.as(device, async () =>
      viewOf(await harness.state())
        .tasks.map(({ id, title }) => `${id}: ${title}`)
        .sort(),
    );

  it('goes on with the next operations instead of sending the same ones again', async () => {
    const { harness, a, b } = await setUp();
    await edit(harness, a, IMPORTED_TASKS);

    const first = await syncWithinLimit(harness, a);
    const second = await syncWithinLimit(harness, a);
    const third = await syncWithinLimit(harness, a);

    // The sync that hit the limit still reports it.
    expect([first, second, third].map(({ events }) => events)).toEqual([
      ['sync-error'],
      ['sync-error'],
      [],
    ]);
    const sent = [first, second, third].flatMap((round) => round.sent);
    expect(new Set(sent).size).toBe(sent.length);

    await harness.sync(b);
    expect(harness.events).toEqual([]);
    expect(await contentOf(harness, b)).toEqual(await contentOf(harness, a));
  });

  const RENAME_FROM_A: Intent = ['renameTask', 't1', 'from A'];
  const RENAME_FROM_B: Intent = ['renameTask', 't1', 'from B'];
  const CONFLICTS: { name: string; fromA: Intent[] }[] = [
    { name: 'before the limit', fromA: [RENAME_FROM_A, ...IMPORTED_TASKS] },
    { name: 'after the limit', fromA: [...IMPORTED_TASKS, RENAME_FROM_A] },
  ];
  for (const { name, fromA } of CONFLICTS) {
    for (const isALater of [true, false]) {
      it(`settles a conflict ${name}, ${isALater ? 'A' : 'B'} edited last`, async () => {
        const { harness, a, b } = await setUp();
        const edits: [FuzzDevice, Intent[]][] = [
          [b, [RENAME_FROM_B]],
          [a, fromA],
        ];
        for (const [device, intents] of isALater ? edits : edits.reverse()) {
          await edit(harness, device, intents);
        }

        // As if B's edit reached the server between A's download and A's upload:
        // A learns of it from the answer to its upload.
        await harness.sync(b);
        const download = a.client.downloadOps;
        a.client.downloadOps = async (...args) => {
          a.client.downloadOps = download;
          const answer = await download.apply(a.client, args);
          return { ...answer, ops: [], latestSeq: args[0] };
        };

        for (let round = 0; round < 4; round++) await syncWithinLimit(harness, a);
        for (const device of [b, a, b]) await harness.sync(device);

        expect(harness.events).toEqual([]);
        const expected = await contentOf(harness, a);
        expect(expected).toContain(`t1: from ${isALater ? 'A' : 'B'}`);
        expect(await contentOf(harness, b)).toEqual(expected);
      });
    }
  }
});
