import { applyRemoteOperations, RemoteOperationApplyStorePort } from '@sp/sync-core';
import { ActionType, Operation, OpType } from '../core/operation.types';
import { createRowlessRemoteApplyStore } from './rowless-remote-apply-store';

const op = (id: string, opType: OpType = OpType.Update): Operation => ({
  id,
  actionType: '[Task] Update Task' as ActionType,
  opType,
  entityType: 'TASK',
  entityId: 'task-1',
  payload: {},
  clientId: 'remote-client',
  vectorClock: { remoteClient: 1 },
  timestamp: 1,
  schemaVersion: 1,
});

const isFullState = (o: Operation): boolean => o.opType === OpType.SyncImport;

describe('createRowlessRemoteApplyStore', () => {
  let store: jasmine.SpyObj<RemoteOperationApplyStorePort<Operation>>;

  beforeEach(() => {
    store = jasmine.createSpyObj<RemoteOperationApplyStorePort<Operation>>('store', [
      'appendBatchSkipDuplicates',
      'mergeRemoteOpClocks',
      'markReducersCommittedAndMergeClocks',
      'markApplied',
      'markFailed',
      'clearFullStateOpsExcept',
    ]);
    store.appendBatchSkipDuplicates.and.callFake(async (ops) => ({
      seqs: ops.map((_, i) => 7 + i),
      writtenOps: ops,
      skippedCount: 0,
    }));
    store.clearFullStateOpsExcept.and.resolveTo(0);
  });

  it('applies the whole batch in order but stores only the full-state op', async () => {
    const ops = [op('a'), op('import', OpType.SyncImport), op('b')];
    const rowless = createRowlessRemoteApplyStore(store, isFullState, new Set());
    const applied: string[] = [];

    const result = await applyRemoteOperations({
      ops,
      store: rowless.store,
      isFullStateOperation: isFullState,
      applier: {
        applyOperations: async (opsToApply, options) => {
          applied.push(...opsToApply.map((o) => o.id));
          await options?.onReducersCommitted?.(opsToApply);
          return { appliedOps: opsToApply };
        },
      },
    });

    expect(applied).toEqual(['a', 'import', 'b']);
    expect(result.appliedOps.map((o) => o.id)).toEqual(['a', 'import', 'b']);
    expect(rowless.getRowlessOps().map((o) => o.id)).toEqual(['a', 'b']);
    expect(store.appendBatchSkipDuplicates).toHaveBeenCalledOnceWith([ops[1]], 'remote', {
      pendingApply: true,
    });
    // Rowless clocks wait for the durable save: no row would replay them after a crash.
    expect(store.mergeRemoteOpClocks).toHaveBeenCalledOnceWith([ops[1]]);
    expect(store.markReducersCommittedAndMergeClocks).toHaveBeenCalledOnceWith(
      [7],
      [ops[1]],
      [],
    );
    expect(store.markApplied).toHaveBeenCalledOnceWith([7]);
    expect(store.clearFullStateOpsExcept).toHaveBeenCalledOnceWith(['import']);
  });

  it('leaves out a full-state op the store skipped as a duplicate', async () => {
    store.appendBatchSkipDuplicates.and.resolveTo({
      seqs: [],
      writtenOps: [],
      skippedCount: 1,
    });
    const rowless = createRowlessRemoteApplyStore(store, isFullState, new Set());

    const result = await rowless.store.appendBatchSkipDuplicates(
      [op('import', OpType.SyncImport), op('a')],
      'remote',
      { pendingApply: true },
    );

    expect(result.writtenOps.map((o) => o.id)).toEqual(['a']);
    expect(result.skippedCount).toBe(1);
    expect(rowless.getRowlessOps().map((o) => o.id)).toEqual(['a']);
  });

  it('skips an incremental op that already has a row', async () => {
    const rowless = createRowlessRemoteApplyStore(store, isFullState, new Set(['a']));

    const result = await rowless.store.appendBatchSkipDuplicates(
      [op('a'), op('b')],
      'remote',
      { pendingApply: true },
    );

    expect(result.writtenOps.map((o) => o.id)).toEqual(['b']);
    expect(result.seqs.length).toBe(1);
    expect(result.skippedCount).toBe(1);
    expect(rowless.getRowlessOps().map((o) => o.id)).toEqual(['b']);
  });

  it('does not ask the store to reject a reducer-failed op that has no row', async () => {
    const ops = [op('a'), op('b')];
    const rowless = createRowlessRemoteApplyStore(store, isFullState, new Set());

    const result = await applyRemoteOperations({
      ops,
      store: rowless.store,
      isFullStateOperation: isFullState,
      applier: {
        applyOperations: async (opsToApply, options) => {
          const reducerFailures = [{ op: opsToApply[1], error: new Error('boom') }];
          await options?.onReducersCommitted?.([opsToApply[0]], reducerFailures);
          return { appliedOps: [opsToApply[0]], reducerFailures };
        },
      },
    });

    expect(result.reducerFailedOpIds).toEqual(['b']);
    expect(store.markReducersCommittedAndMergeClocks).toHaveBeenCalledOnceWith(
      [],
      [],
      [],
    );
    expect(store.markApplied).toHaveBeenCalledOnceWith([]);
  });
});
