import { ActionType, Operation, OpType } from '../core/operation.types';
import { encodeOperation } from './compact/operation-codec.service';
import { FULL_STATE_OPS_META_KEY, STORE_NAMES } from './db-keys.const';
import { FullStateOpRef } from './full-state-ops-meta';
import { OpLogTx } from './op-log-db-adapter';
import { getOpId, StoredOperationLogEntry } from './operation-log-store-rows';
import { settleSupersededLocalOpsInTx } from './settle-superseded-local-ops.util';

const fullStateOp = (id: string): Operation => ({
  id,
  clientId: 'c',
  entityType: 'TASK',
  entityId: 'e',
  actionType: ActionType.TASK_SHARED_UPDATE,
  opType: OpType.SyncImport,
  timestamp: 1,
  schemaVersion: 1,
  vectorClock: { c: 1 },
  payload: { note: id },
});

const entry = (
  seq: number,
  id: string,
  over: Partial<StoredOperationLogEntry> = {},
): StoredOperationLogEntry => ({
  seq,
  source: 'local',
  op: encodeOperation(fullStateOp(id)),
  appliedAt: 1,
  ...over,
});

/** Minimal in-memory OpLogTx over the OPS + META stores the retirement touches. */
const makeTx = (
  entries: StoredOperationLogEntry[],
): {
  tx: OpLogTx;
  opsBySeq: Map<number, StoredOperationLogEntry>;
  readMetaRefs: () => FullStateOpRef[];
} => {
  const opsBySeq = new Map(entries.map((e) => [e.seq, e]));
  const refs: FullStateOpRef[] = entries.map((e) => ({
    opId: getOpId(e.op),
    seq: e.seq,
  }));
  const metaStore = new Map<string, unknown>([[FULL_STATE_OPS_META_KEY, { refs }]]);
  const tx = {
    get: async (store: string, key: unknown) =>
      store === STORE_NAMES.META
        ? metaStore.get(key as string)
        : opsBySeq.get(key as number),
    put: async (store: string, value: unknown, key?: unknown) => {
      if (store === STORE_NAMES.META) {
        metaStore.set(key as string, value);
      } else {
        opsBySeq.set(
          (value as StoredOperationLogEntry).seq,
          value as StoredOperationLogEntry,
        );
      }
    },
    delete: async (store: string, key: unknown) => {
      if (store === STORE_NAMES.OPS) opsBySeq.delete(key as number);
    },
    getFromIndex: async () => undefined,
  } as unknown as OpLogTx;
  return {
    tx,
    opsBySeq,
    readMetaRefs: () =>
      (metaStore.get(FULL_STATE_OPS_META_KEY) as { refs: FullStateOpRef[] }).refs,
  };
};

describe('settleSupersededLocalOpsInTx — full-state baseline retirement', () => {
  it('retires superseded synced-local and remote baselines, keeps the rest', async () => {
    const entries = [
      entry(1, 'own-synced-import', { syncedAt: 5 }), // own, uploaded -> retire
      entry(2, 'remote-import', { source: 'remote', syncedAt: 10 }), // remote -> retire
      entry(3, 'pending-local'), // unsynced local (Keep local / Force) -> keep
      entry(4, 'rejected-import', { rejectedAt: 7 }), // rejected barrier -> keep
      entry(5, 'adopted-snapshot-import', { source: 'remote', syncedAt: 11 }), // adopted -> keep
    ];
    const { tx, opsBySeq, readMetaRefs } = makeTx(entries);

    await settleSupersededLocalOpsInTx(tx, {
      rejectedAt: 99,
      // The adopted snapshot's own full-state op is excluded from retirement.
      snapshotBaselineOps: [fullStateOp('adopted-snapshot-import')],
    });

    expect([...opsBySeq.keys()].sort()).toEqual([3, 4, 5]);
    expect(
      readMetaRefs()
        .map((r) => r.opId)
        .sort(),
    ).toEqual(['adopted-snapshot-import', 'pending-local', 'rejected-import']);
  });

  it('keeps a pending unsynced-local overwrite even when it is the latest baseline', async () => {
    const entries = [
      entry(1, 'own-synced-import', { syncedAt: 5 }), // retire
      entry(2, 'pending-force-upload'), // latest, unsynced local -> keep
    ];
    const { tx, opsBySeq } = makeTx(entries);

    // No snapshot full-state op (common adopt case): exclude set is empty.
    await settleSupersededLocalOpsInTx(tx, { rejectedAt: 99, snapshotBaselineOps: [] });

    expect([...opsBySeq.keys()]).toEqual([2]);
  });

  it('does not touch full-state ops when snapshotBaselineOps is not provided', async () => {
    const entries = [entry(1, 'own-synced-import', { syncedAt: 5 })];
    const { tx, opsBySeq } = makeTx(entries);

    await settleSupersededLocalOpsInTx(tx, { rejectedAt: 99 });

    expect([...opsBySeq.keys()]).toEqual([1]);
  });
});
