import { TestBed } from '@angular/core/testing';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { RepairOperationService } from '../../../validation/repair-operation.service';
import { RepairSyncContextService } from '../../../validation/repair-sync-context.service';
import { StateSnapshotService } from '../../../backup/state-snapshot.service';
import { ProjectState } from '../../../../features/project/project.model';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const EMPTY_SUMMARY = {
  entityStateFixed: 0,
  orphanedEntitiesRestored: 0,
  invalidReferencesRemoved: 0,
  relationshipsFixed: 0,
  structureRepaired: 0,
  typeErrorsFixed: 0,
};

/**
 * #12203: a device with unsynced work skips (defers) an incoming causal REPAIR
 * because it is supposed to have every op the repair was built from (#9773).
 * Once the server has pruned that prefix, the REPAIR is the only copy of those
 * ops: skipping it silently drops the remote edit and moves the cursor past it.
 */
describe('#12203 deferred causal REPAIR over a pruned prefix', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  const setup = async (): Promise<{
    harness: SyncFuzzHarness;
    a: FuzzDevice;
    b: FuzzDevice;
    run: (device: FuzzDevice, intent: Intent) => Promise<unknown>;
  }> => {
    const harness = await SyncFuzzHarness.create();
    const a = await harness.addDevice('A');
    const b = await harness.addDevice('B');
    const run = (device: FuzzDevice, intent: Intent): Promise<unknown> =>
      harness.as(device, () => executeIntent(harness, intent));
    for (const intent of SETUP_INTENTS) await run(a, intent);
    await harness.sync(a);
    await harness.sync(b);
    return { harness, a, b, run };
  };

  /** B renames t1, then publishes a causal REPAIR built at the rename's seq. */
  const remoteRenameThenRepair = async (
    harness: SyncFuzzHarness,
    b: FuzzDevice,
    run: (device: FuzzDevice, intent: Intent) => Promise<unknown>,
  ): Promise<void> => {
    await run(b, ['renameTask', 't1', 'Remote after retention']);
    await harness.sync(b);
    const base = harness.server.latestSeq;
    await harness.as(b, async () => {
      const state =
        await TestBed.inject(StateSnapshotService).getStateSnapshotForOperationLogAsync();
      await TestBed.inject(RepairSyncContextService).runWithBaseServerSeq(base, () =>
        TestBed.inject(RepairOperationService).createRepairOperation(
          state as unknown as Record<string, unknown>,
          EMPTY_SUMMARY,
          b.clientId,
        ),
      );
    });
    await harness.sync(b);
    const repair = harness.server.rows.at(-1);
    expect(repair?.op.opType).toBe('REPAIR');
    expect(repair?.op.repairBaseServerSeq).toBe(base);
  };

  const t1TitleOn = async (harness: SyncFuzzHarness, d: FuzzDevice): Promise<string> =>
    viewOf(await harness.as(d, () => harness.state())).tasks.find((t) => t.id === 't1')
      ?.title ?? '';

  const unsyncedOn = (harness: SyncFuzzHarness, d: FuzzDevice): Promise<number> =>
    harness.as(
      d,
      async () => (await TestBed.inject(OperationLogStoreService).getUnsynced()).length,
    );

  it('does not silently skip the remote edit when the prefix is pruned', async () => {
    const { harness, a, b, run } = await setup();
    // A goes offline with pending work.
    await run(a, ['addProject', 'offline']);
    await remoteRenameThenRepair(harness, b, run);

    // Retention removes every op before the REPAIR.
    const repairSeq = harness.server.latestSeq;
    harness.server.rows.splice(
      0,
      harness.server.rows.findIndex((row) => row.serverSeq === repairSeq),
    );

    await harness.sync(a);

    // Either the rename arrives or the user is asked; never a silent skip.
    const asked = harness.events.some(
      (e) => e.device === 'A' && e.detail.includes('DialogSyncImportConflictComponent'),
    );
    expect(asked).withContext('A was asked about the incoming REPAIR').toBeTrue();
    // The offline work is still pending, and the cursor did not pass the REPAIR.
    expect(await unsyncedOn(harness, a)).toBeGreaterThan(0);
    expect(await harness.as(a, () => a.client.getLastServerSeq())).toBeLessThan(
      repairSeq,
    );

    harness.importDialogAnswer = 'USE_REMOTE';
    await harness.sync(a);
    expect(await t1TitleOn(harness, a)).toBe('Remote after retention');
  }, 60_000);

  it('still defers the REPAIR without a dialog when the prefix is retained', async () => {
    const { harness, a, b, run } = await setup();
    await run(a, ['addProject', 'offline']);
    await remoteRenameThenRepair(harness, b, run);

    await harness.sync(a);
    await harness.sync(a);

    expect(harness.events).toEqual([]);
    expect(await t1TitleOn(harness, a)).toBe('Remote after retention');
    const projects = (await harness.as(a, () => harness.state()))[
      'projects'
    ] as ProjectState;
    expect(projects.ids.filter((id) => id === 'offline').length).toBe(1);
    expect(await unsyncedOn(harness, a)).toBe(0);
  }, 60_000);
});
