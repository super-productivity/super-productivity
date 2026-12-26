import {
  isFullStateOpType,
  isGenesisEntityType,
  Operation,
  OperationLogEntry,
} from '../core/operation.types';
import { isCompactOperation } from './compact/operation-codec.service';
import { OPS_INDEXES, STORE_NAMES } from './db-keys.const';
import { OpLogDbAdapter } from './op-log-db-adapter';
import { StoredOperationLogEntry } from './operation-log-store-rows';

/**
 * Whether the log holds a synced op. Genesis ops (isGenesisEntityType) don't count —
 * they come from the local legacy migration, and counting them would trigger server
 * migration when several legacy clients join a new sync group.
 */
export const hasSyncedRow = async (adapter: OpLogDbAdapter): Promise<boolean> => {
  let foundRealSyncedOp = false;
  await adapter.iterate<StoredOperationLogEntry>(
    STORE_NAMES.OPS,
    // Pure read: readonly avoids a write lock on the hot ops store.
    { index: OPS_INDEXES.BY_SYNCED_AT, mode: 'readonly' },
    (value) => {
      const op = value.op;
      // Handle both compact format ('e') and full format ('entityType')
      const entityType = isCompactOperation(op) ? op.e : (op as Operation).entityType;
      if (!isGenesisEntityType(entityType)) {
        foundRealSyncedOp = true;
        return 'stop';
      }
      return 'continue';
    },
  );
  return foundRealSyncedOp;
};

/**
 * Whether the log still reaches back to its beginning: to the first op ever written
 * here, or to one that holds the whole state. Compaction never deletes pending ops,
 * so a log that starts later belongs to a device that has synced.
 */
export const isCompleteLog = ({ seq, op, rejectedAt }: OperationLogEntry): boolean =>
  seq === 1 ||
  isGenesisEntityType(op.entityType) ||
  (isFullStateOpType(op.opType) && rejectedAt === undefined);
