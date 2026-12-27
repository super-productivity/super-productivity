import { Injector } from '@angular/core';
import {
  DecryptNoPasswordError,
  EncryptNoPasswordError,
} from '../op-log/core/errors/sync-errors';
import { ActionType, Operation, OperationLogEntry } from '../op-log/core/operation.types';
import {
  CURRENT_SCHEMA_VERSION,
  SchemaMigrationService,
} from '../op-log/persistence/schema-migration.service';
import {
  OperationSyncCapable,
  SyncOperation,
} from '../op-log/sync-providers/provider.interface';
import { assertOpsEncryptedWhenExpected } from '../op-log/sync/assert-ops-encryption-expected';
import { OperationEncryptionService } from '../op-log/sync/operation-encryption.service';
import { OperationLogUploadService } from '../op-log/sync/operation-log-upload.service';
import { getRemoteOpBlockReason } from '../op-log/sync/remote-op-block.util';
import { StorageQuotaNoticeService } from '../op-log/sync/storage-quota-notice.service';
import { syncOpToOperation } from '../op-log/sync/operation-sync.util';

import { isReplacing, SendSnapshot } from './simple-log';

/** The most the server hands out at once. */
const PAGE = 500;

const QUOTA = 'STORAGE_QUOTA_EXCEEDED';

/** The log holds something that this version of the app does not know. */
export class NewerVersionError extends Error {}

/** Only some of the provider's methods: what the simpler log asks of a server. */
export type SimpleProvider = OperationSyncCapable & {
  /** The small addition: take these only if nothing has arrived since `seq`. */
  uploadOpsIfNothingNew?: OperationSyncCapable['uploadOps'];
};

/**
 * What the log sends and gets, as the log knows it: readable, and in the form of this
 * version of the app.
 */
export const simpleTransport = (
  provider: SimpleProvider,
  key: string | undefined,
  injector: Injector,
  serverTime: (time: number) => number,
): OperationSyncCapable => {
  const encryption = injector.get(OperationEncryptionService);
  const migration = injector.get(SchemaMigrationService);
  const uploads = injector.get(OperationLogUploadService);
  const upload = (provider.uploadOpsIfNothingNew ?? provider.uploadOps).bind(provider);

  /** A full account is no reason to give a change up. A person has to make space. */
  const noticed = <R>(request: Promise<R>): Promise<R> =>
    request.catch((e: unknown) => {
      injector.get(StorageQuotaNoticeService).handle(e);
      throw e;
    });

  const read = async (ops: SyncOperation[]): Promise<SyncOperation[]> => {
    // Something readable in an encrypted account does not come from the person's devices.
    assertOpsEncryptedWhenExpected(
      ops,
      !!provider.isEncryptionMandatory && !!(await provider.isEncryptionEnabled?.()),
    );
    if (!ops.some((op) => op.isPayloadEncrypted)) return ops;
    if (!key) throw new DecryptNoPasswordError('This account is encrypted');
    return encryption.decryptOperations(ops, key);
  };
  /** Without a password nothing leaves this device, whoever asks for it. */
  const secret = (): string => {
    if (!key) throw new EncryptNoPasswordError('Nothing is sent without encryption');
    return key;
  };
  const inThisVersion = (op: SyncOperation): SyncOperation[] =>
    [migration.migrateOperation(syncOpToOperation(op)) ?? []].flat();

  return {
    supportsOperationSync: true,
    providerMode: 'superSyncOps',
    getLastServerSeq: () => provider.getLastServerSeq(),
    setLastServerSeq: (seq) => provider.setLastServerSeq(seq),
    deleteAllData: () => provider.deleteAllData(),

    downloadOps: async (since) => {
      const page = await provider.downloadOps(since, undefined, PAGE);
      const ops = await read(page.ops.map(({ op }) => op));
      // What this version doesn't know stops the log there, not before.
      const end = ops.findIndex((op) =>
        getRemoteOpBlockReason(op as Operation, CURRENT_SCHEMA_VERSION),
      );
      if (end === 0)
        throw new NewerVersionError(
          'A newer version of the app has written to this account',
        );
      const rows = end < 0 ? page.ops : page.ops.slice(0, end);
      return {
        ...page,
        ...(end < 0 ? {} : { hasMore: true }),
        ...(page.serverTime ? { serverTime: serverTime(page.serverTime) } : {}),
        ops: rows.flatMap((row, i) =>
          inThisVersion(ops[i]).map((op) => ({ ...row, op })),
        ),
      };
    },

    uploadOps: async (ops, clientId, since) => {
      // Settings that belong to this device are left out.
      const toSend = (ops as Operation[])
        .map((op) => uploads['_entryToSyncOp']({ op } as OperationLogEntry))
        .filter((op): op is SyncOperation => !!op);
      if (!toSend.length) return { results: [], latestSeq: since ?? 0 };
      const sent = await encryption.encryptOperations(toSend, secret());
      const answer = await noticed(upload(sent, clientId, since));
      const isFull = answer.results.some((r) => r.errorCode === QUOTA);
      if (isFull) await noticed(Promise.reject(new Error(QUOTA)));
      return {
        ...answer,
        results: answer.results.map((r) =>
          r.errorCode === 'INTERNAL_ERROR'
            ? { ...r, errorCode: 'CONFLICT_CONCURRENT' }
            : r,
        ),
      };
    },

    uploadSnapshot: async (
      ...[
        state,
        clientId,
        reason,
        clock,
        version,
        ,
        opId,
        ...more
      ]: Parameters<SendSnapshot>
    ) => {
      const [, opType, why, base, ifSeq] = more;
      const send = provider.uploadSnapshot.bind(provider) as SendSnapshot;
      const upAll = send(
        await encryption.encryptPayload(state, secret()),
        clientId,
        isReplacing(why) || opType !== 'SYNC_IMPORT' ? reason : 'initial',
        clock,
        version,
        true,
        opId,
        // An import takes the place of everything that was there.
        opType === 'BACKUP_IMPORT' || isReplacing(why),
        opType,
        why,
        base,
        ifSeq,
      );
      return noticed(upAll);
    },
  } as OperationSyncCapable;
};

export const isLocalSetting = (op: Operation, injector: Injector): boolean =>
  op.actionType === ActionType.GLOBAL_CONFIG_UPDATE_SECTION &&
  !injector.get(OperationLogUploadService)['_entryToSyncOp']({ op } as OperationLogEntry);

/** Which account, which server: such a change is no work that could be lost. */
export const isAboutSync = (op: Operation): boolean =>
  op.actionType === ActionType.GLOBAL_CONFIG_UPDATE_SECTION &&
  (op.payload as { actionPayload?: { sectionKey?: string } })?.actionPayload
    ?.sectionKey === 'sync';
