/**
 * Regression: adopting a file snapshot must retire this device's own older
 * full-state baseline (SYNC_IMPORT / FORCE_UPLOAD).
 *
 * Two already-synced devices are moved to a new folder/provider one after the
 * other. The device that first lands on the empty target writes its own
 * SYNC_IMPORT; when it later adopts the other device's snapshot, that stale
 * import used to stay in the log. Its minimal, locally-built vector clock then
 * made every later op from the other device look CONCURRENT, so clean-slate
 * import filtering silently dropped them — permanently, with both devices
 * reporting "in sync".
 *
 * Fixed in OperationLogStoreService.commitFileSnapshotBaseline (via
 * settleSupersededLocalOpsInTx): superseded full-state baselines are retired
 * inside the same tail-checked transaction that writes the adopted snapshot,
 * keeping the snapshot's own ops and any pending unsynced-local or rejected op.
 *
 * Without the fix the USE_LOCAL cases fail (device B keeps a stale title and is
 * missing A's later task); with it all cases converge.
 */
import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { updateGlobalConfigSection } from '../../../../features/config/store/global-config.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, Intent, viewOf } from '../sync-fuzz/sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from '../sync-fuzz/sync-fuzz-harness';
import { FileTransport } from '../sync-fuzz/sync-fuzz-file-transport';

const taskIds = (h: SyncFuzzHarness, d: FuzzDevice): Promise<string[]> =>
  h.as(d, async () =>
    viewOf(await h.state())
      .tasks.map((t) => (t.title === t.id ? t.id : `${t.id}=${t.title}`))
      .sort(),
  );

describe('file-based sync: adopting a snapshot retires a stale own import', () => {
  beforeAll(() => {
    jasmine.DEFAULT_TIMEOUT_INTERVAL = 60_000;
  });
  afterEach(() => SyncFuzzHarness.dispose());

  const saveSyncDialog = (
    h: SyncFuzzHarness,
    d: FuzzDevice,
    p: SyncProviderId,
  ): Promise<unknown> =>
    h.as(d, () =>
      h.dispatch(
        updateGlobalConfigSection({
          sectionKey: 'sync',
          sectionCfg: { isEnabled: true, syncProvider: p, syncInterval: 300000 },
        }),
      ),
    );

  const scenario = async (o: {
    split: boolean;
    to: SyncProviderId;
    aWorks: boolean;
    answer: 'USE_LOCAL' | 'USE_REMOTE';
  }): Promise<void> => {
    const h = await SyncFuzzHarness.create({
      split: o.split,
      providerId: SyncProviderId.WebDAV,
    });
    const run = (d: FuzzDevice, i: Intent): Promise<unknown> =>
      h.as(d, () => executeIntent(h, i));
    const a = await h.addDevice('A');
    const b = await h.addDevice('B');

    // Both devices are in sync on the original target.
    await run(a, ['addTask', 't1', 'T']);
    await h.sync(a);
    h.tick();
    await h.sync(b);
    await run(b, ['addTask', 't2', 'T']);
    await h.sync(b);
    h.tick();
    await h.sync(a);
    expect(await taskIds(h, a)).toEqual(await taskIds(h, b));

    // B moves to the new (empty) target first and writes its own import, then A
    // moves and resolves the local-data conflict.
    const second = new FileTransport({ split: o.split, providerId: o.to });
    h.tick();
    await saveSyncDialog(h, b, o.to);
    b.client = second.createClient(TestBed.inject(EnvironmentInjector));
    await h.sync(b);

    h.tick();
    if (o.aWorks) await run(a, ['addTask', 'a1', 'T']);
    await saveSyncDialog(h, a, o.to);
    a.client = second.createClient(TestBed.inject(EnvironmentInjector));
    h.stopDialogAnswer = o.answer;
    h.importDialogAnswer = o.answer;
    await h.sync(a);
    h.stopDialogAnswer = undefined;
    h.importDialogAnswer = undefined;

    // B adopts A's snapshot.
    h.tick();
    await h.sync(b);

    // Ordinary work continues on A after both devices share the new target.
    h.tick();
    await run(a, ['addTask', 'a2', 'T']);
    await run(a, ['renameTask', 't1', 'new-title']);
    for (let i = 0; i < 3; i++) {
      h.tick();
      await h.sync(a);
      await h.sync(b);
    }

    // B must receive A's later edits; its own stale import must not filter them.
    expect(await taskIds(h, b)).toEqual(await taskIds(h, a));
  };

  for (const split of [false, true]) {
    for (const to of [SyncProviderId.WebDAV, SyncProviderId.Dropbox]) {
      for (const aWorks of [false, true]) {
        for (const answer of ['USE_LOCAL', 'USE_REMOTE'] as const) {
          it(`converges after both devices move (split=${split}, to=${to}, aWorks=${aWorks}, ${answer})`, () =>
            scenario({ split, to, aWorks, answer }));
        }
      }
    }
  }
});
