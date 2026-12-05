import { TestBed } from '@angular/core/testing';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { RepairOperationService } from '../../../validation/repair-operation.service';
import { RepairSyncContextService } from '../../../validation/repair-sync-context.service';
import { StateSnapshotService } from '../../../backup/state-snapshot.service';
import { OperationLogSyncService } from '../../../sync/operation-log-sync.service';
import { SyncSessionValidationService } from '../../../sync/sync-session-validation.service';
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

  /** B records a causal REPAIR of its current state, built at `base`. */
  const createRepairOn = (
    harness: SyncFuzzHarness,
    b: FuzzDevice,
    base: number,
  ): Promise<unknown> =>
    harness.as(b, async () => {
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

  /** B renames t1, then publishes a causal REPAIR built at the rename's seq. */
  const remoteRenameThenRepair = async (
    harness: SyncFuzzHarness,
    b: FuzzDevice,
    run: (device: FuzzDevice, intent: Intent) => Promise<unknown>,
  ): Promise<void> => {
    await run(b, ['renameTask', 't1', 'Remote after retention']);
    await harness.sync(b);
    const base = harness.server.latestSeq;
    await createRepairOn(harness, b, base);
    await harness.sync(b);
    const repair = harness.server.rows.at(-1);
    expect(repair?.op.opType).toBe('REPAIR');
    expect(repair?.op.repairBaseServerSeq).toBe(base);
  };

  /**
   * B builds a REPAIR, but another upload lands first, so the server rejects it
   * as stale and B rebuilds it. The rebuilt REPAIR's counter skips the rejected
   * one, which no device ever receives.
   */
  const staleRepairRebuiltAfter = async (
    harness: SyncFuzzHarness,
    b: FuzzDevice,
    uploadFirst: () => Promise<void>,
  ): Promise<void> => {
    const staleBase = harness.server.latestSeq;
    await createRepairOn(harness, b, staleBase);
    await uploadFirst();
    await harness.sync(b);
    const repair = harness.server.rows.at(-1);
    expect(repair?.op.opType).toBe('REPAIR');
    expect(repair?.op.repairBaseServerSeq).toBeGreaterThan(staleBase);
    // B had no op before; the rejected REPAIR spent counter 1.
    expect(repair?.op.vectorClock[b.clientId]).toBe(2);
  };

  /** Retention removes every op before `seq`. */
  const pruneBefore = (harness: SyncFuzzHarness, seq: number): void => {
    harness.server.rows.splice(
      0,
      harness.server.rows.findIndex((row) => row.serverSeq === seq),
    );
  };

  const askedOn = (harness: SyncFuzzHarness, device: string): boolean =>
    harness.events.some(
      (e) =>
        e.device === device && e.detail.includes('DialogSyncImportConflictComponent'),
    );

  const t1TitleOn = async (harness: SyncFuzzHarness, d: FuzzDevice): Promise<string> =>
    viewOf(await harness.as(d, () => harness.state())).tasks.find((t) => t.id === 't1')
      ?.title ?? '';

  const offlineProjectsOn = async (
    harness: SyncFuzzHarness,
    d: FuzzDevice,
  ): Promise<number> =>
    ((await harness.as(d, () => harness.state()))['projects'] as ProjectState).ids.filter(
      (id) => id === 'offline',
    ).length;

  const unsyncedOn = (harness: SyncFuzzHarness, d: FuzzDevice): Promise<number> =>
    harness.as(
      d,
      async () => (await TestBed.inject(OperationLogStoreService).getUnsynced()).length,
    );

  /** A was asked, and cancelling kept its offline work pending. */
  const expectAskedKeepingWork = async (
    harness: SyncFuzzHarness,
    a: FuzzDevice,
  ): Promise<void> => {
    expect(askedOn(harness, 'A'))
      .withContext('A was asked about the incoming REPAIR')
      .toBeTrue();
    expect(await offlineProjectsOn(harness, a)).toBe(1);
    expect(await unsyncedOn(harness, a)).toBeGreaterThan(0);
  };

  it('does not silently skip the remote edit when the prefix is pruned', async () => {
    const { harness, a, b, run } = await setup();
    // A goes offline with pending work.
    await run(a, ['addProject', 'offline']);
    await remoteRenameThenRepair(harness, b, run);

    const repairSeq = harness.server.latestSeq;
    pruneBefore(harness, repairSeq);

    await harness.sync(a);

    // Either the rename arrives or the user is asked; never a silent skip.
    // Cancelling keeps the cursor below the REPAIR.
    await expectAskedKeepingWork(harness, a);
    expect(await harness.as(a, () => a.client.getLastServerSeq())).toBeLessThan(
      repairSeq,
    );

    // Taking the server's data brings the rename and discards the offline work
    // the dialog listed; nothing merges the two (#12203 follow-up).
    harness.importDialogAnswer = 'USE_REMOTE';
    await harness.sync(a);
    expect(await t1TitleOn(harness, a)).toBe('Remote after retention');
    expect(await offlineProjectsOn(harness, a)).toBe(0);
  }, 60_000);

  it('still defers the REPAIR without a dialog when the prefix is retained', async () => {
    const { harness, a, b, run } = await setup();
    await run(a, ['addProject', 'offline']);
    await remoteRenameThenRepair(harness, b, run);

    await harness.sync(a);
    await harness.sync(a);

    expect(harness.events).toEqual([]);
    expect(await t1TitleOn(harness, a)).toBe('Remote after retention');
    expect(await offlineProjectsOn(harness, a)).toBe(1);
    expect(await unsyncedOn(harness, a)).toBe(0);
  }, 60_000);

  it('asks when the REPAIR carries an edit its author never uploaded', async () => {
    const { harness, a, b, run } = await setup();
    await run(a, ['addProject', 'offline']);
    // B's rename is still pending when B builds its REPAIR, so B's upload
    // counts it as part of the snapshot and never sends it on its own.
    await run(b, ['renameTask', 't1', 'Folded into REPAIR']);
    await createRepairOn(harness, b, harness.server.latestSeq);
    await harness.sync(b);
    expect(
      harness.server.rows
        .filter((row) => row.op.clientId === b.clientId)
        .map((row) => row.op.opType),
    ).toEqual(['REPAIR']);

    await harness.sync(a);

    await expectAskedKeepingWork(harness, a);
    harness.importDialogAnswer = 'USE_REMOTE';
    await harness.sync(a);
    expect(await t1TitleOn(harness, a)).toBe('Folded into REPAIR');
  }, 60_000);

  // Known cost of the case above: a counter spent on a rejected stale REPAIR
  // looks like a folded edit, so a rebuilt REPAIR asks where skipping was safe.
  it('asks after a REPAIR rebuilt because this device made it stale', async () => {
    const { harness, a, b, run } = await setup();
    await staleRepairRebuiltAfter(harness, b, async () => {
      await run(a, ['renameTask', 't1', 'From A']);
      await harness.sync(a);
    });
    await run(a, ['addProject', 'offline']);

    await harness.sync(a);

    await expectAskedKeepingWork(harness, a);
  }, 60_000);

  it('asks after a REPAIR rebuilt because another device made it stale', async () => {
    const { harness, a, b, run } = await setup();
    const c = await harness.addDevice('C');
    await harness.sync(c);
    await run(a, ['addProject', 'offline']);
    await staleRepairRebuiltAfter(harness, b, async () => {
      await run(c, ['renameTask', 't1', 'From C']);
      await harness.sync(c);
    });

    await harness.sync(a);

    await expectAskedKeepingWork(harness, a);
  }, 60_000);

  // Same cost: a deferred REPAIR never reaches A's clock, so the author's next
  // REPAIR looks like it carries an op A never saw.
  it('asks for the next REPAIR from an author whose last one it deferred', async () => {
    const { harness, a, b, run } = await setup();
    await run(a, ['addProject', 'offline']);
    await remoteRenameThenRepair(harness, b, run);
    await harness.sync(a);
    expect(harness.events).withContext('the first REPAIR is deferred').toEqual([]);

    await run(a, ['addProject', 'offline2']);
    await harness.sync(b);
    await createRepairOn(harness, b, harness.server.latestSeq);
    await harness.sync(b);

    await harness.sync(a);

    await expectAskedKeepingWork(harness, a);
  }, 60_000);

  it('keeps both sides of an overlapping edit until the user picks one', async () => {
    const { harness, a, b, run } = await setup();
    await run(a, ['renameTask', 't1', 'Offline on A']);
    await remoteRenameThenRepair(harness, b, run);
    const repairSeq = harness.server.latestSeq;
    pruneBefore(harness, repairSeq);

    await harness.sync(a);

    expect(askedOn(harness, 'A')).toBeTrue();
    expect(await t1TitleOn(harness, a)).toBe('Offline on A');
    expect(await unsyncedOn(harness, a)).toBeGreaterThan(0);
    expect(await harness.as(a, () => a.client.getLastServerSeq())).toBeLessThan(
      repairSeq,
    );

    harness.importDialogAnswer = 'USE_REMOTE';
    await harness.sync(a);
    expect(await t1TitleOn(harness, a)).toBe('Remote after retention');
  }, 60_000);

  // The download runs first, so the upload's piggyback only meets the REPAIR
  // when it lands between the two.
  it('asks when the REPAIR arrives on the upload piggyback', async () => {
    const { harness, a, b, run } = await setup();
    await run(a, ['addProject', 'offline']);
    await remoteRenameThenRepair(harness, b, run);
    const repairSeq = harness.server.latestSeq;
    pruneBefore(harness, repairSeq);

    const up = await harness.as(a, () =>
      TestBed.inject(SyncSessionValidationService).withSession(() =>
        TestBed.inject(OperationLogSyncService).uploadPendingOps(a.client, {
          isNeverSynced: false,
        }),
      ),
    );

    expect(up.kind).toBe('cancelled');
    expect(askedOn(harness, 'A')).toBeTrue();
    expect(await harness.as(a, () => a.client.getLastServerSeq())).toBeLessThan(
      repairSeq,
    );

    // The server took A's project, but A still counts it as pending, so the
    // next sync asks again rather than skipping the REPAIR.
    await harness.sync(a);
    await expectAskedKeepingWork(harness, a);

    // Taking the server's data keeps both: A's project is on the server after
    // the REPAIR, so the dialog listed it as lost needlessly.
    harness.importDialogAnswer = 'USE_REMOTE';
    await harness.sync(a);
    await harness.sync(b);
    expect(await t1TitleOn(harness, a)).toBe('Remote after retention');
    expect(await offlineProjectsOn(harness, a)).toBe(1);
    expect(await unsyncedOn(harness, a)).toBe(0);
    expect(await offlineProjectsOn(harness, b)).toBe(1);
  }, 60_000);
});
