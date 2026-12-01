import { TestBed } from '@angular/core/testing';
import type { RemoteOperationApplyStorePort } from '@sp/sync-core';
import { ActionType, Operation, OpType } from '../core/operation.types';
import { OperationLogSnapshotService } from '../persistence/operation-log-snapshot.service';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import {
  ROWLESS_CATCH_UP_MIN_OPS,
  RowlessCatchUpService,
} from './rowless-catch-up.service';

const ops = (count: number): Operation[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `op-${i}`,
    actionType: '[Task] Update Task' as ActionType,
    opType: OpType.Update,
    entityType: 'TASK',
    entityId: 'task-1',
    payload: {},
    clientId: 'remote-client',
    vectorClock: { remoteClient: i + 1 },
    timestamp: 1,
    schemaVersion: 1,
  }));

describe('RowlessCatchUpService', () => {
  let service: RowlessCatchUpService;
  let opLogStore: jasmine.SpyObj<OperationLogStoreService>;
  let snapshotService: jasmine.SpyObj<OperationLogSnapshotService>;
  const batch = ops(ROWLESS_CATCH_UP_MIN_OPS);

  const appendAll =
    (outcome: { failedOp?: unknown } = {}) =>
    async (
      store: RemoteOperationApplyStorePort<Operation>,
    ): Promise<{ failedOp?: unknown }> => {
      await store.appendBatchSkipDuplicates(batch, 'remote', { pendingApply: true });
      return outcome;
    };

  // Rows go in pending and are marked applied after the clock merge, the
  // order an ordinary remote apply uses: a crash in between replays them.
  const expectRowsMarkedApplied = (): void => {
    expect(opLogStore.appendBatchSkipDuplicates.calls.mostRecent().args).toEqual([
      batch,
      'remote',
      { pendingApply: true },
    ]);
    expect(opLogStore.markApplied).toHaveBeenCalledOnceWith(batch.map((_, i) => i + 1));
  };

  beforeEach(() => {
    opLogStore = jasmine.createSpyObj<OperationLogStoreService>('opLogStore', [
      'appendBatchSkipDuplicates',
      'getPendingRemoteOps',
      'getAppliedOpIds',
      'mergeRemoteOpClocks',
      'markApplied',
    ]);
    opLogStore.getAppliedOpIds.and.resolveTo(new Set());
    opLogStore.appendBatchSkipDuplicates.and.callFake(async (written) => ({
      seqs: written.map((_, i) => i + 1),
      writtenOps: written,
      skippedCount: 0,
    }));
    opLogStore.getPendingRemoteOps.and.resolveTo([]);
    snapshotService = jasmine.createSpyObj<OperationLogSnapshotService>('snapshot', [
      'saveCurrentStateAsSnapshotInLock',
    ]);
    snapshotService.saveCurrentStateAsSnapshotInLock.and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [
        RowlessCatchUpService,
        { provide: OperationLogStoreService, useValue: opLogStore },
        { provide: OperationLogSnapshotService, useValue: snapshotService },
      ],
    });
    service = TestBed.inject(RowlessCatchUpService);
  });

  it('uses the ordinary store when the caller does not allow it', async () => {
    await service.apply(batch, appendAll(), false);

    expect(opLogStore.appendBatchSkipDuplicates).toHaveBeenCalledOnceWith(
      batch,
      'remote',
      { pendingApply: true },
    );
    expect(snapshotService.saveCurrentStateAsSnapshotInLock).not.toHaveBeenCalled();
  });

  it('uses the ordinary store for a batch below the size threshold', async () => {
    const small = batch.slice(1);

    await service.apply(
      small,
      async (store) => {
        await store.appendBatchSkipDuplicates(small, 'remote', { pendingApply: true });
        return {};
      },
      true,
    );

    expect(opLogStore.appendBatchSkipDuplicates).toHaveBeenCalledOnceWith(
      small,
      'remote',
      { pendingApply: true },
    );
    expect(snapshotService.saveCurrentStateAsSnapshotInLock).not.toHaveBeenCalled();
  });

  it('uses the ordinary store when a full-state op is not first in the batch', async () => {
    const mixed = [...batch];
    mixed[1] = { ...mixed[1], opType: OpType.SyncImport };

    await service.apply(
      mixed,
      async (store) => {
        await store.appendBatchSkipDuplicates(mixed, 'remote', { pendingApply: true });
        return {};
      },
      true,
    );

    expect(opLogStore.appendBatchSkipDuplicates).toHaveBeenCalledOnceWith(
      mixed,
      'remote',
      { pendingApply: true },
    );
    expect(snapshotService.saveCurrentStateAsSnapshotInLock).not.toHaveBeenCalled();
  });

  const rejectOneOp = async (
    store: RemoteOperationApplyStorePort<Operation>,
  ): Promise<{ reducerFailures: unknown[] }> => {
    await store.appendBatchSkipDuplicates(batch, 'remote', { pendingApply: true });
    return { reducerFailures: [{ op: batch[3] }] };
  };

  it('keeps an op a reducer rejected out of the state but in the ledger', async () => {
    await service.apply(batch, rejectOneOp, true);

    // Like a rejected row: never applied, never downloaded again.
    expect(snapshotService.saveCurrentStateAsSnapshotInLock).toHaveBeenCalledOnceWith(
      batch,
    );
    expect(opLogStore.appendBatchSkipDuplicates).toHaveBeenCalledTimes(1);
  });

  it('writes the rows as pending when a reducer rejected an op and the save is skipped', async () => {
    snapshotService.saveCurrentStateAsSnapshotInLock.and.resolveTo(false);

    await service.apply(batch, rejectOneOp, true);

    // Pending rows let startup replay quarantine the rejected op as usual.
    expect(opLogStore.appendBatchSkipDuplicates.calls.mostRecent().args).toEqual([
      batch,
      'remote',
      { pendingApply: true },
    ]);
  });

  it('saves one state cache listing the ops and writes no rows for them', async () => {
    await service.apply(batch, appendAll(), true);

    expect(snapshotService.saveCurrentStateAsSnapshotInLock).toHaveBeenCalledOnceWith(
      batch,
    );
    expect(opLogStore.appendBatchSkipDuplicates).toHaveBeenCalledOnceWith([], 'remote', {
      pendingApply: true,
    });
    // The state cache save merges the clocks in its own transaction.
    expect(opLogStore.mergeRemoteOpClocks).not.toHaveBeenCalled();
  });

  // Rows first: a crash in between leaves rows that replay, never a clock
  // ahead of the saved state.
  it('merges the clocks after writing the fallback rows, then marks them applied', async () => {
    snapshotService.saveCurrentStateAsSnapshotInLock.and.resolveTo(false);
    const calls: string[] = [];
    opLogStore.appendBatchSkipDuplicates.and.callFake(async (written) => {
      calls.push(`rows:${written.length}`);
      return { seqs: written.map((_, i) => i + 1), writtenOps: written, skippedCount: 0 };
    });
    opLogStore.mergeRemoteOpClocks.and.callFake(async (merged) => {
      calls.push(`clocks:${merged.length}`);
    });
    opLogStore.markApplied.and.callFake(async (seqs) => {
      calls.push(`applied:${seqs.length}`);
    });

    await service.apply(batch, appendAll(), true);

    expect(calls).toEqual([
      'rows:0',
      `rows:${batch.length}`,
      `clocks:${batch.length}`,
      `applied:${batch.length}`,
    ]);
  });

  it('writes the rows as applied when the state cache save is skipped', async () => {
    snapshotService.saveCurrentStateAsSnapshotInLock.and.resolveTo(false);

    await service.apply(batch, appendAll(), true);

    expectRowsMarkedApplied();
  });

  it('writes the rows as applied when the state cache save throws', async () => {
    snapshotService.saveCurrentStateAsSnapshotInLock.and.rejectWith(new Error('quota'));

    await service.apply(batch, appendAll(), true);

    expectRowsMarkedApplied();
  });

  it('keeps the rows while earlier remote ops are still pending', async () => {
    opLogStore.getPendingRemoteOps.and.resolveTo([{ seq: 1 }] as never);

    await service.apply(batch, appendAll(), true);

    expect(snapshotService.saveCurrentStateAsSnapshotInLock).not.toHaveBeenCalled();
    expectRowsMarkedApplied();
  });

  it('writes the rows as pending when an op failed to apply', async () => {
    await service.apply(batch, appendAll({ failedOp: { op: batch[3] } }), true);

    expect(snapshotService.saveCurrentStateAsSnapshotInLock).not.toHaveBeenCalled();
    expect(opLogStore.markApplied).not.toHaveBeenCalled();
    expect(opLogStore.appendBatchSkipDuplicates.calls.mostRecent().args).toEqual([
      batch,
      'remote',
      { pendingApply: true },
    ]);
  });

  it('writes the rows as pending and rethrows when the apply throws', async () => {
    const applyError = new Error('apply failed');

    await expectAsync(
      service.apply(
        batch,
        async (store) => {
          await store.appendBatchSkipDuplicates(batch, 'remote', { pendingApply: true });
          throw applyError;
        },
        true,
      ),
    ).toBeRejectedWith(applyError);

    expect(snapshotService.saveCurrentStateAsSnapshotInLock).not.toHaveBeenCalled();
    // Deferred local actions drain after the throw and need the remote clocks.
    expect(opLogStore.mergeRemoteOpClocks).toHaveBeenCalledOnceWith(batch);
    expect(opLogStore.markApplied).not.toHaveBeenCalled();
    expect(opLogStore.appendBatchSkipDuplicates.calls.mostRecent().args).toEqual([
      batch,
      'remote',
      { pendingApply: true },
    ]);
  });
});
