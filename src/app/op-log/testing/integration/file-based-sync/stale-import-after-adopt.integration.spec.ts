/**
 * A device that adopts another device's file snapshot must drop all full-state ops
 * (SYNC_IMPORT, REPAIR) of its own log, whose state the snapshot replaced:
 *
 * - Two devices move to a new folder one after the other. The first one writes its own
 *   SYNC_IMPORT there. When it then adopted the other's snapshot, that import stayed in
 *   its log and silently filtered all later ops of the other device as CONCURRENT.
 * - A device keeps a rejected REPAIR next to the one that replaced it (#11352).
 *   Dropping only the latter on adoption (#12862) made the rejected one block uploads
 *   again, so the device uploaded another REPAIR. Two such devices replaced each
 *   other's file on every sync.
 */
import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { updateGlobalConfigSection } from '../../../../features/config/store/global-config.actions';
import { StateSnapshotService } from '../../../backup/state-snapshot.service';
import { isFullStateOpType } from '../../../core/operation.types';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { OperationLogSyncService } from '../../../sync/operation-log-sync.service';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { RepairOperationService } from '../../../validation/repair-operation.service';
import { FakeSuperSyncClient } from '../sync-fuzz/fake-super-sync-server';
import { executeIntent, Intent, viewOf } from '../sync-fuzz/sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from '../sync-fuzz/sync-fuzz-harness';
import { FileTransport } from '../sync-fuzz/sync-fuzz-file-transport';

const taskIds = (h: SyncFuzzHarness, d: FuzzDevice): Promise<string[]> =>
  h.as(d, async () =>
    viewOf(await h.state())
      .tasks.map((t) => (t.title === t.id ? t.id : `${t.id}=${t.title}`))
      .sort(),
  );

describe('file-based sync: adopting a snapshot drops earlier full-state ops', () => {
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

  // An older version took a failed REPAIR upload for a rejection.
  const addRejectedRepair = (h: SyncFuzzHarness, d: FuzzDevice): Promise<void> =>
    h.as(d, async () => {
      const store = TestBed.inject(OperationLogStoreService);
      const state = await TestBed.inject(StateSnapshotService).getStateSnapshotAsync();
      await TestBed.inject(RepairOperationService).createRepairOperation(
        { ...state },
        RepairOperationService.createEmptyRepairSummary(),
        d.clientId,
      );
      await store.markRejected([(await store.getLatestFullStateOpEntry())!.op.id]);
    });

  for (const split of [false, true]) {
    it(`does not bring back a rejected REPAIR on either device (split=${split})`, async () => {
      const h = await SyncFuzzHarness.create({ split });
      const a = await h.addDevice('A');
      const b = await h.addDevice('B');
      const syncBoth = async (rounds: number): Promise<void> => {
        for (let i = 0; i < rounds; i++) {
          h.tick();
          await h.sync(a);
          h.tick();
          await h.sync(b);
        }
      };
      await h.as(a, () => executeIntent(h, ['addTask', 't1', 'T']));
      await syncBoth(2);
      for (const d of [a, b]) {
        h.tick();
        await addRejectedRepair(h, d);
        await syncBoth(2);
      }

      // B replaces the remote ("Force Overwrite"); A adopts it.
      const uploadsBefore = h.wire.rows.length;
      h.tick();
      await h.as(b, () =>
        TestBed.inject(OperationLogSyncService).forceUploadLocalState(b.client),
      );
      await syncBoth(3);
      expect(
        h.wire.rows
          .slice(uploadsBefore)
          .filter(({ op }) => isFullStateOpType(op.opType))
          .map(({ op }) => `${op.opType} ${op.clientId}`),
      ).toEqual([`SYNC_IMPORT ${b.clientId}`]);

      // Both devices work at the same time.
      h.tick();
      await h.as(a, () => executeIntent(h, ['addTask', 'a2', 'T']));
      await h.as(b, () => executeIntent(h, ['addTask', 'b2', 'T']));
      await syncBoth(2);
      expect(await taskIds(h, a)).toEqual(['a2', 'b2', 't1']);
      expect(await taskIds(h, b)).toEqual(['a2', 'b2', 't1']);
      expect(h.events).toEqual([]);
    });
  }

  // A forced upload leaves no ops in the file. A device that joined from such a file
  // counted as never synced and uploaded its later edits without the tasks it had.
  it('lets a device that only received a snapshot fill an empty SuperSync account', async () => {
    const h = await SyncFuzzHarness.create({ split: false });
    const a = await h.addDevice('A');
    const b = await h.addDevice('B');
    await h.as(a, () => executeIntent(h, ['addTask', 't1', 'T']));
    await h.as(a, () =>
      TestBed.inject(OperationLogSyncService).forceUploadLocalState(a.client),
    );
    h.tick();
    await h.sync(b);
    expect(await taskIds(h, b)).toEqual(['t1']);

    b.client = new FakeSuperSyncClient(h.server);
    await h.as(b, () => executeIntent(h, ['addTask', 'b1', 'T']));
    h.tick();
    await h.sync(b);
    const c = await h.addDevice('C');
    c.client = new FakeSuperSyncClient(h.server);
    h.tick();
    await h.sync(c);
    expect(await taskIds(h, c)).toEqual(['b1', 't1']);
    expect(h.events).toEqual([]);
  });
});
