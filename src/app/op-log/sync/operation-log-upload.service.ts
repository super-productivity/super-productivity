import { inject, Injectable, Injector } from '@angular/core';
import {
  planRegularOpsAfterFullStateUpload,
  planUploadLastServerSeqUpdate,
} from '@sp/sync-core';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { SupersededOperationResolverService } from './superseded-operation-resolver.service';
import { isDownloadReissuable } from './reorder-conflict.util';
import { LockService } from './lock.service';
import {
  Operation,
  OperationLogEntry,
  OpType,
  FULL_STATE_OP_TYPES,
  extractFullStateFromPayload,
  assertValidFullStatePayload,
  ActionType,
  isGenesisEntityType,
  isMultiEntityPayload,
} from '../core/operation.types';
import { OpLog } from '../../core/log';
import {
  LOCK_NAMES,
  MAX_OPS_PER_UPLOAD_REQUEST,
  DOWNLOAD_PAGE_SIZE,
  MAX_DOWNLOAD_ITERATIONS,
} from '../core/operation-log.const';
import { chunkArray } from '../../util/chunk-array';
import {
  OperationSyncCapable,
  RestorePointType,
  SyncOperation,
} from '../sync-providers/provider.interface';
import { syncOpToOperation } from './operation-sync.util';
import { OperationEncryptionService } from './operation-encryption.service';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import {
  RejectedOpInfo,
  UploadResult,
  UploadOptions,
} from '../core/types/sync-results.types';
import { isRetryableUploadError } from '@sp/sync-providers/http';
import { getSyncErrorCode, isStorageQuotaError } from './sync-error-utils';
import { StorageQuotaNoticeService } from './storage-quota-notice.service';
import {
  ClientUpdateRequiredSPError,
  DecryptNoPasswordError,
  EncryptNoPasswordError,
} from '../core/errors/sync-errors';
import { assertOpsEncryptedWhenExpected } from './assert-ops-encryption-expected';
import {
  stripLocalOnlySyncScheduleSettings,
  stripLocalOnlySyncSettingsFromAppData,
  stripLocalOnlySyncSettingsFromGlobalConfig,
} from '../../features/config/local-only-sync-settings.util';
import { isLwwUpdateActionType } from '../core/lww-update-action-types';
import { StateSnapshotService } from '../backup/state-snapshot.service';
import { isRebasedTimeDeltaReceipt } from '../persistence/acknowledge-operations.util';
import { isSyncTimeSpentOp } from './fold-sync-time-spent.util';
import { captureFileState } from '../sync-providers/file-based/captured-file-state';
import { RepairOperationService } from '../validation/repair-operation.service';
import {
  mayHealRejectedSuperSyncFullState,
  recordRejectedSuperSyncFullStateHeal,
} from './super-sync-rejected-full-state-heal';
import { getRepairSummary } from '../validation/repair-summary.util';

/**
 * Handles uploading local pending operations to remote storage.
 *
 * CURRENT ARCHITECTURE:
 * - SuperSync uses API-based sync via `_uploadPendingOpsViaApi()`
 * - File-based providers (WebDAV, Dropbox, LocalFile) also use operation log sync
 *   via `FileBasedSyncAdapterService` which creates `OperationSyncCapable` adapters
 */
@Injectable({
  providedIn: 'root',
})
export class OperationLogUploadService {
  private opLogStore = inject(OperationLogStoreService);
  private lockService = inject(LockService);
  private encryptionService = inject(OperationEncryptionService);
  private stateSnapshotService = inject(StateSnapshotService);
  private providerManager = inject(SyncProviderManager);
  private injector = inject(Injector);
  private storageQuotaNotice = inject(StorageQuotaNoticeService);

  async uploadPendingOps(
    syncProvider: OperationSyncCapable,
    options?: UploadOptions,
  ): Promise<UploadResult> {
    if (!syncProvider) {
      OpLog.warn('OperationLogUploadService: No active sync provider passed for upload.');
      return { uploadedCount: 0, piggybackedOps: [], rejectedCount: 0, rejectedOps: [] };
    }

    return this._uploadPendingOpsViaApi(syncProvider, options);
  }

  private async _uploadPendingOpsViaApi(
    syncProvider: OperationSyncCapable,
    options?: UploadOptions,
  ): Promise<UploadResult> {
    OpLog.normal('OperationLogUploadService: Uploading pending operations via API...');

    const piggybackedOps: Operation[] = [];
    const rejectedOps: RejectedOpInfo[] = [];
    let uploadedCount = 0;
    let rejectedCount = 0;
    let hasMorePiggyback = false;
    let selectedPendingOps: OperationLogEntry[] = [];
    const pendingAcknowledgementSeqs: number[] = [];
    const pendingAcknowledgementOriginals = new Map<string, Operation>();
    const pendingAcknowledgementSeqSet = new Set<number>();
    const acknowledge = async (seqs: number[]): Promise<void> => {
      if (seqs.length === 0) {
        return;
      }
      if (!options?.deferAcknowledgement) {
        // #9074: local persist — a stale cycle must not mark ops synced after
        // a destructive config change. (Deferred acks are a pure in-memory
        // collect here; their persist is fenced at the caller.)
        this.providerManager.assertSyncEpochUnchanged(
          options?.fenceEpoch,
          'upload acknowledgement',
        );
        await this.opLogStore.markSynced(seqs);
        return;
      }
      for (const seq of seqs) {
        if (!pendingAcknowledgementSeqSet.has(seq)) {
          pendingAcknowledgementSeqSet.add(seq);
          pendingAcknowledgementSeqs.push(seq);
        }
      }
    };
    // Track encryption state of piggybacked operations for detecting encryption config mismatch.
    // When another client disables encryption, all piggybacked ops will be unencrypted.
    // We track this BEFORE decryption to detect the server's actual encryption state.
    let sawAnyPiggybackOps = false;
    let sawEncryptedPiggybackOp = false;
    // #8304: When this upload collects piggybacked ops for the caller to apply, the
    // last-server-seq covering them must be persisted by the caller AFTER those ops are
    // applied — not here. We surface the planned value instead of persisting it.
    let lastServerSeqToPersist: number | undefined;
    // Set when the mandatory-encryption guard skips the upload with pending ops still
    // unsynced, so the caller can report an honest not-in-sync status (not IN_SYNC).
    let encryptionRequiredKeyMissing = false;
    let blockedByRejectedFullState = false;
    // Set when a full-state op hit a retryable server error (e.g. a Postgres
    // serialization conflict). The op stays pending, but nothing reached the
    // server this round, so the caller must not report IN_SYNC.
    let fullStateUploadDeferred = false;
    let rejectedFullStateBarrierSeq: number | undefined;
    let errorAfterUploadedBatches: unknown;

    await this.lockService.request(LOCK_NAMES.UPLOAD, async () => {
      // Execute migration/recovery preparation while upload serialization is
      // held. The migration service owns its own operation-log transaction.
      if (options?.preUploadCallback) {
        // #9074: asserted after the lock wait — the callback appends a
        // migration SYNC_IMPORT locally; old-epoch state must not seed the
        // new epoch's server.
        this.providerManager.assertSyncEpochUnchanged(
          options?.fenceEpoch,
          'pre-upload migration',
        );
        await options.preUploadCallback();
      }

      await this._reseedRejectedFullState(syncProvider, options?.fenceEpoch);

      // Fix pending ops and the active-state cutoff under one operation-log
      // boundary. V2 proof also captures archives here; known split uploads keep
      // their legacy raw-state path and read archives only during compaction.
      // Task-time actions applied while waiting remain visible as in-flight deltas.
      const { pendingOps, localStateSnapshot } = await this.lockService.request(
        LOCK_NAMES.OPERATION_LOG,
        async () => {
          // #10377: a pending note or habit order (or #11139 a cross-section
          // move) that crossed an applied remote op is reissued first; one
          // whose reissue had to wait never uploads stale, which a file-based
          // provider would accept.
          let capturedPendingOps = await this.opLogStore.getUnsynced();
          if (capturedPendingOps.some(({ op }) => isDownloadReissuable(op))) {
            const { created, deferredOpIds } = await this.injector
              .get(SupersededOperationResolverService)
              .reissueCrossedPendingReorders();
            if (created > 0) capturedPendingOps = await this.opLogStore.getUnsynced();
            capturedPendingOps = capturedPendingOps.filter(
              ({ op }) => !deferredOpIds.includes(op.id),
            );
          }
          return {
            pendingOps: capturedPendingOps,
            localStateSnapshot:
              capturedPendingOps.length > 0 &&
              syncProvider.providerMode === 'fileSnapshotOps'
                ? syncProvider.requiresTaskArchiveSnapshot?.() === false
                  ? this.stateSnapshotService.getStateSnapshotForOperationLog()
                  : await this.lockService.request(LOCK_NAMES.TASK_ARCHIVE, async () => {
                      const { snapshot, taskDataUnmodified } =
                        await this.stateSnapshotService.getStateSnapshotWithArchiveIntegrity();
                      return captureFileState(snapshot, taskDataUnmodified);
                    })
                : undefined,
          };
        },
      );
      selectedPendingOps = pendingOps;

      const { rejectedFullState, latestActiveFullState, isBlocking } =
        await this._getRejectedFullStateBarrier();
      if (rejectedFullState && isBlocking) {
        blockedByRejectedFullState = true;
        OpLog.warn(
          `OperationLogUploadService: Upload remains blocked because rejected ` +
            `${rejectedFullState.op.opType} ${rejectedFullState.op.id} has not been ` +
            'superseded by a newer full-state operation.',
        );
        return;
      }

      if (pendingOps.length === 0) {
        OpLog.normal('OperationLogUploadService: No pending operations to upload.');
        return;
      }

      // Get the clientId from the first operation
      const clientId = pendingOps[0].op.clientId;
      // Use let so we can update between chunks to avoid duplicate piggybacked ops
      let lastKnownServerSeq = await syncProvider.getLastServerSeq();
      // Track highest received sequence across ALL chunks to prevent regression
      let highestReceivedSeq = lastKnownServerSeq;
      // #8304: Becomes true once any chunk collects piggybacked ops the caller must
      // apply. From that point on we stop persisting lastServerSeq in-loop (and never
      // regress) — the caller persists the final value after processing those ops.
      let deferSeqPersistToCaller = false;

      // Get encryption key (optional - file-based adapters handle encryption internally)
      const encryptKey = syncProvider.getEncryptKey
        ? await syncProvider.getEncryptKey()
        : undefined;
      const isEncryptionEnabled = !!encryptKey;

      // GHSA-9v8x-68pf-p5x7: providers that mandate E2E encryption (SuperSync)
      // must NEVER transmit plaintext ops. While no usable key is configured yet
      // — e.g. first-time setup, before the user has chosen a password — abort the
      // upload entirely and leave every pending op unsynced. Downloads still run
      // (merge-first), and the encryption-enable flow performs the first, encrypted
      // upload. Without this guard the initial setup sync pushes all local ops to
      // the server in cleartext, breaking the E2EE promise even if later deleted.
      if (syncProvider.isEncryptionMandatory && !encryptKey) {
        // We got past the empty-ops check above, so there ARE pending ops we are
        // refusing to upload. Flag it so the caller reports an honest not-in-sync
        // status instead of IN_SYNC (which a plain uploadedCount:0 would look like).
        encryptionRequiredKeyMissing = true;
        // Expected during the pre-encryption setup window (fires on every
        // auto-sync until a key is set), so log at normal level, not warn.
        OpLog.normal(
          'OperationLogUploadService: Encryption is mandatory for this provider but ' +
            'no key is configured yet — skipping upload until encryption setup completes.',
        );
        return;
      }

      // GHSA-9544-hjjr-fg8h: file-based providers encrypt inside the adapter and
      // hide the key from this service (no getEncryptKey), so the SuperSync guard
      // above cannot see their missing key. Ask the adapter directly whether
      // encryption is enabled for this provider but the key is gone (silently
      // dropped credentials) and fail CLOSED before either upload loop. Throwing
      // (rather than returning) both leaves the pending ops unsynced for retry —
      // never permanently rejected via the snapshot path's markRejected — and
      // routes to the enter-password recovery dialog in SyncWrapperService. Unlike
      // the mandatory-encryption case above this is never an expected steady
      // state, so it warrants an error, not a silent skip.
      if (
        syncProvider.isEncryptionKeyMissing &&
        (await syncProvider.isEncryptionKeyMissing())
      ) {
        throw new EncryptNoPasswordError(
          'File-based sync: encryption is enabled for this provider but the ' +
            'encryption key is missing — refusing to upload until it is restored.',
        );
      }

      // Genesis ops (MIGRATION / RECOVERY) replay as a no-op on every other
      // client, so API-based providers never upload them (acknowledged below once
      // this round's full-state ops are settled). File-based providers keep
      // uploading them: there the ops upload is what writes the state snapshot,
      // which a genesis-only client must still do. (#9921)
      const isGenesisToSkip = (entry: OperationLogEntry): boolean =>
        syncProvider.providerMode !== 'fileSnapshotOps' &&
        isGenesisEntityType(entry.op.entityType);
      const uploadableOps = pendingOps.filter((entry) => !isGenesisToSkip(entry));

      // Separate full-state operations (backup imports, repairs) from regular ops
      // Full-state ops are uploaded via snapshot endpoint for better efficiency
      const fullStateOps = uploadableOps.filter((entry) =>
        FULL_STATE_OP_TYPES.has(entry.op.opType as OpType),
      );
      let regularOps = uploadableOps.filter(
        (entry) => !FULL_STATE_OP_TYPES.has(entry.op.opType as OpType),
      );

      if (rejectedFullState) {
        if (
          latestActiveFullState?.source === 'local' &&
          !latestActiveFullState.syncedAt
        ) {
          // A pending recovery snapshot is allowed to try, but it does not
          // release the durable barrier until the server actually accepts it.
          blockedByRejectedFullState = true;
          rejectedFullStateBarrierSeq = rejectedFullState.seq;
        }
      }

      // Upload full-state operations via snapshot endpoint
      let fullStateOpUploaded = false;
      let fullStateUploadBlocked = false;
      // Local append order (seq), not op id: UUIDv7 ids follow the wall clock and
      // can order a post-snapshot op BEFORE the full-state op after a clock
      // rollback, which would mark it synced without ever uploading it.
      let lastUploadedFullStateOpSeq: number | undefined;
      let droppedFullStateOnExists = false;
      // BACKUP_IMPORT is an explicit restore and intentionally wipes remote
      // history. SYNC_IMPORT only does so when explicitly requested. REPAIR
      // must never wipe first: the server validates its base sequence so a
      // concurrent remote edit is rejected instead of destroyed.
      const isCleanSlateFullStateOp = (entry: OperationLogEntry): boolean | undefined =>
        entry.op.opType === OpType.BackupImport
          ? true
          : entry.op.opType === OpType.SyncImport
            ? entry.op.syncImportReason === 'FORCE_UPLOAD' || options?.isCleanSlate
            : false;
      // A clean-slate op replaces everything on the server with a state that
      // already contains each full-state op appended before it. Sending those
      // first let a refusal that is not about them (a full account) block the
      // very upload that frees it, so they are skipped and marked synced with it.
      const latestCleanSlateSeq = Math.max(
        -1,
        ...fullStateOps.filter(isCleanSlateFullStateOp).map((entry) => entry.seq),
      );
      const supersededFullStateSeqs = fullStateOps
        .filter((entry) => entry.seq < latestCleanSlateSeq)
        .map((entry) => entry.seq);
      if (supersededFullStateSeqs.length > 0) {
        OpLog.normal(
          `OperationLogUploadService: ${supersededFullStateSeqs.length} pending full-state ` +
            'op(s) superseded by a clean-slate op; uploading only the latter.',
        );
      }
      for (const entry of fullStateOps) {
        if (entry.seq < latestCleanSlateSeq) {
          continue;
        }
        const isCleanSlateForOp = isCleanSlateFullStateOp(entry);
        const result = await this._uploadFullStateOpAsSnapshot(
          syncProvider,
          entry,
          encryptKey,
          isCleanSlateForOp,
        );
        if (result.accepted) {
          await acknowledge(
            entry.seq === latestCleanSlateSeq
              ? [...supersededFullStateSeqs, entry.seq]
              : [entry.seq],
          );
          uploadedCount++;
          if (result.serverSeq !== undefined) {
            await syncProvider.setLastServerSeq(result.serverSeq);
            lastKnownServerSeq = result.serverSeq;
            highestReceivedSeq = Math.max(highestReceivedSeq, result.serverSeq);
          }
          // Track that a full-state op was uploaded - regular ops appended before it
          // are already included in its frozen snapshot payload
          fullStateOpUploaded = true;
          lastUploadedFullStateOpSeq = entry.seq;
          if (
            rejectedFullStateBarrierSeq !== undefined &&
            entry.seq > rejectedFullStateBarrierSeq
          ) {
            blockedByRejectedFullState = false;
            rejectedFullStateBarrierSeq = undefined;
          }
        } else {
          // Special handling for SYNC_IMPORT_EXISTS: another client already uploaded
          // a SYNC_IMPORT. We should delete our local SYNC_IMPORT and let the normal
          // download flow bring in the remote data. Our local ops will then be
          // uploaded as regular operations.
          if (result.errorCode === 'SYNC_IMPORT_EXISTS') {
            OpLog.normal(
              `OperationLogUploadService: Server already has SYNC_IMPORT from another client. ` +
                `Deleting local SYNC_IMPORT and proceeding with normal sync flow.`,
            );
            await this.opLogStore.deleteOpsWhere(
              (logEntry) => logEntry.op.id === entry.op.id,
            );
            droppedFullStateOnExists = true;
            // Don't count as rejected - this is expected behavior when joining existing group
            continue;
          }

          // Only permanently reject if the server explicitly rejected the operation
          // (e.g., validation error, conflict). Network errors should be retried.
          if (isRetryableUploadError(result.error)) {
            OpLog.normal(
              `OperationLogUploadService: Full-state op ${entry.op.id} failed due to network error, will retry: ${result.error}`,
            );
            // Don't mark as rejected - leave as unsynced for retry
            fullStateUploadDeferred = true;
          } else {
            // Keep the op pending until OperationLogSyncService has processed
            // piggybacked ops and the central rejection handler has classified
            // it. Marking it here made the handler skip the entry entirely,
            // hiding the permanent rejection from the UI.
            rejectedOps.push({
              opId: entry.op.id,
              error: result.error,
              ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
            });
            rejectedCount++;
            OpLog.warn(
              `OperationLogUploadService: Full-state op ${entry.op.id} rejected: ${result.error}`,
            );
          }
          // Regular operations after this baseline may refer to state that the
          // server never received. Keep them pending until the full-state failure
          // is retried or surfaced and resolved.
          fullStateUploadBlocked = true;
          break;
        }
      }

      if (fullStateUploadBlocked) {
        return;
      }

      // Settle the skipped genesis ops (see isGenesisToSkip) only now: while the
      // upload was still blocked above, or when this client's own SYNC_IMPORT was
      // just dropped in favour of a remote one, the pending genesis op is what
      // makes the incoming-import gate prompt on the next cycle instead of
      // silently replacing this client's state. (#9921)
      const genesisSeqs = pendingOps.filter(isGenesisToSkip).map((entry) => entry.seq);
      if (genesisSeqs.length > 0 && droppedFullStateOnExists) {
        OpLog.normal(
          'OperationLogUploadService: Keeping genesis op(s) pending — the local SYNC_IMPORT ' +
            'was superseded by a remote one.',
        );
      } else if (genesisSeqs.length > 0) {
        OpLog.normal(
          `OperationLogUploadService: Marking ${genesisSeqs.length} genesis op(s) synced ` +
            'without uploading them (no receiver on any other client).',
        );
        await acknowledge(genesisSeqs);
      }

      // Skip regular ops processing if none exist
      if (regularOps.length === 0) {
        return;
      }

      if (fullStateOpUploaded && lastUploadedFullStateOpSeq !== undefined) {
        const { opsIncludedInSnapshot, opsAfterSnapshot } =
          planRegularOpsAfterFullStateUpload({
            regularOps,
            lastUploadedFullStateOpSeq,
          });

        if (opsIncludedInSnapshot.length > 0) {
          const seqs = opsIncludedInSnapshot.map((entry) => entry.seq);
          await acknowledge(seqs);
          uploadedCount += seqs.length;
          OpLog.normal(
            `OperationLogUploadService: Marked ${seqs.length} regular ops as synced ` +
              `(already included in full-state snapshot)`,
          );
        }

        if (opsAfterSnapshot.length === 0) {
          return;
        }

        // Continue with uploading ops created after the snapshot
        OpLog.normal(
          `OperationLogUploadService: ${opsAfterSnapshot.length} regular ops were created ` +
            `after the snapshot and still need uploading.`,
        );
        regularOps = opsAfterSnapshot;
      }

      // Convert to SyncOperation format. Local-only operations remain in the
      // local op-log for replay, but are acknowledged locally instead of uploaded.
      let syncOps: SyncOperation[] = [];
      const uploadEntries: OperationLogEntry[] = [];
      const localOnlySeqs: number[] = [];
      for (const entry of regularOps) {
        const syncOp = this._entryToSyncOp(entry);
        if (syncOp === null) {
          localOnlySeqs.push(entry.seq);
        } else {
          syncOps.push(syncOp);
          uploadEntries.push(entry);
        }
      }
      if (localOnlySeqs.length > 0) {
        await acknowledge(localOnlySeqs);
        uploadedCount += localOnlySeqs.length;
        OpLog.normal(
          `OperationLogUploadService: Marked ${localOnlySeqs.length} local-only op(s) as synced without upload`,
        );
      }
      if (syncOps.length === 0) {
        return;
      }

      // Encrypt payloads if E2E encryption is enabled
      if (isEncryptionEnabled && encryptKey) {
        OpLog.normal('OperationLogUploadService: Encrypting operation payloads...');
        syncOps = await this.encryptionService.encryptOperations(syncOps, encryptKey);
      }

      // Upload in batches to avoid 413 Payload Too Large errors
      // A file upload embeds one full snapshot. Keep its atomically captured op
      // set in one request so a partial chunk failure cannot publish state that
      // already contains operations left for a later retry.
      const chunks =
        syncProvider.providerMode === 'fileSnapshotOps'
          ? [syncOps]
          : chunkArray(syncOps, MAX_OPS_PER_UPLOAD_REQUEST);
      const correspondingEntries =
        syncProvider.providerMode === 'fileSnapshotOps'
          ? [uploadEntries]
          : chunkArray(uploadEntries, MAX_OPS_PER_UPLOAD_REQUEST);

      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const entries = correspondingEntries[i];

        OpLog.normal(
          `OperationLogUploadService: Uploading batch of ${chunk.length} ops via API`,
        );

        let response;
        try {
          response = await syncProvider.uploadOps(
            chunk,
            clientId,
            lastKnownServerSeq,
            localStateSnapshot,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Unknown error';
          OpLog.error(`OperationLogUploadService: Upload failed: ${message}`);
          this.storageQuotaNotice.handle(err);
          if (i > 0 && options?.deferAcknowledgement) {
            // #13077: hand the earlier batches to the caller, or the next sync
            // sends them again and a large upload never gets past a rate limit.
            this.providerManager.assertSyncEpochUnchanged(
              options.fenceEpoch,
              'interrupted upload',
            );
            errorAfterUploadedBatches = err;
            break;
          }
          throw err; // Re-throw to propagate the error
        }

        const ambiguousDeltas = entries.filter(
          ({ op }) =>
            syncProvider.providerMode === 'superSyncOps' &&
            isSyncTimeSpentOp(op) &&
            response.results.some(
              (result) => result.opId === op.id && result.errorCode === 'INVALID_OP_ID',
            ),
        );
        if (ambiguousDeltas.length > 0) {
          // Conflict resolution can rebase a pending delta after a lost upload
          // response. Recover only a matching authenticated server receipt;
          // an id collision or different content must keep the normal error.
          const originals = new Map<string, Operation>();
          let sinceSeq = 0;
          for (let page = 0; page < MAX_DOWNLOAD_ITERATIONS; page++) {
            const receipt = await syncProvider.downloadOps(
              sinceSeq,
              undefined,
              DOWNLOAD_PAGE_SIZE,
            );
            const matches = receipt.ops
              .map(({ op }) => op)
              .filter((op) => ambiguousDeltas.some((entry) => entry.op.id === op.id));
            assertOpsEncryptedWhenExpected(matches, isEncryptionEnabled);
            const decoded = encryptKey
              ? await this.encryptionService.decryptOperations(matches, encryptKey)
              : matches;
            decoded.forEach((op) => originals.set(op.id, syncOpToOperation(op)));
            if (!receipt.hasMore || originals.size === ambiguousDeltas.length) break;
            const nextSeq = receipt.ops.at(-1)?.serverSeq;
            if (nextSeq === undefined || nextSeq <= sinceSeq)
              throw new Error('Non-progressing time delta receipt lookup');
            sinceSeq = nextSeq;
            if (page === MAX_DOWNLOAD_ITERATIONS - 1)
              throw new Error('Time delta receipt lookup exceeded the download limit');
          }
          const recovered = ambiguousDeltas.filter(({ op }) => {
            const original = originals.get(op.id);
            return original && isRebasedTimeDeltaReceipt(op, original);
          });
          if (recovered.length > 0) {
            if (options?.deferAcknowledgement) {
              for (const { op } of recovered)
                pendingAcknowledgementOriginals.set(op.id, originals.get(op.id)!);
            } else {
              await this.lockService.request(LOCK_NAMES.OPERATION_LOG, async () => {
                this.providerManager.assertSyncEpochUnchanged(
                  options?.fenceEpoch,
                  'time delta receipt',
                );
                await this.opLogStore.markSynced(
                  recovered.map(({ seq }) => seq),
                  originals,
                );
              });
            }
            const recoveredIds = new Set(recovered.map(({ op }) => op.id));
            response.results = response.results.map((result) =>
              recoveredIds.has(result.opId) ? { ...result, accepted: true } : result,
            );
          }
        }

        // Mark successfully accepted ops as synced
        const entrySeqByOpId = new Map(entries.map((entry) => [entry.op.id, entry.seq]));
        const acceptedSeqs = response.results
          .filter((r) => r.accepted)
          .map((r) => entrySeqByOpId.get(r.opId))
          .filter((seq): seq is number => seq !== undefined);

        if (acceptedSeqs.length > 0) {
          await acknowledge(acceptedSeqs);
          uploadedCount += acceptedSeqs.length;
        }

        // Collect piggybacked new ops from other clients
        // SKIP if skipPiggybackProcessing is set - used for force upload scenarios
        // where piggybacked ops may be encrypted with a different key (e.g., after password change)
        if (options?.skipPiggybackProcessing) {
          if (response.newOps && response.newOps.length > 0) {
            OpLog.normal(
              `OperationLogUploadService: Skipping ${response.newOps.length} piggybacked ops (skipPiggybackProcessing=true)`,
            );
          }
        } else if (response.newOps && response.newOps.length > 0) {
          OpLog.normal(
            `OperationLogUploadService: Received ${response.newOps.length} piggybacked ops` +
              (response.hasMorePiggyback ? ' (more available on server)' : ''),
          );
          let piggybackSyncOps = response.newOps.map((serverOp) => serverOp.op);

          // Fail closed on a plaintext piggybacked op when encryption is mandatory
          // (same reasoning as the download path, GHSA-8pxh-mgc7-gp3g). A keyless
          // mandatory-encryption upload already returned early above, so reaching
          // here implies a usable key — `isEncryptionEnabled` (=!!encryptKey) holds.
          assertOpsEncryptedWhenExpected(
            piggybackSyncOps,
            !!syncProvider.isEncryptionMandatory && isEncryptionEnabled,
          );

          // Track encryption state BEFORE decryption to detect server's actual state.
          // This is critical for detecting when another client disables encryption.
          sawAnyPiggybackOps = true;
          const hasEncryptedOps = piggybackSyncOps.some((op) => op.isPayloadEncrypted);
          if (hasEncryptedOps) {
            sawEncryptedPiggybackOp = true;
          }

          // Decrypt piggybacked ops if any are encrypted
          if (hasEncryptedOps) {
            if (!encryptKey) {
              // Match download service behavior: throw error to trigger password dialog
              OpLog.error(
                'OperationLogUploadService: Received encrypted piggybacked operations but no encryption key is configured.',
              );
              throw new DecryptNoPasswordError(
                'Encrypted data received but no encryption password is configured',
              );
            }

            // Deliberately NOT wrapped with the download path's diagnostic
            // logging: a piggyback decrypt failure throws before the seq
            // persist below, so the next sync cycle re-fetches the same ops
            // through the download path, which writes the exported-Logs
            // diagnosis there. One log site, same ops.
            piggybackSyncOps = await this.encryptionService.decryptOperations(
              piggybackSyncOps,
              encryptKey,
            );
          }

          const ops = piggybackSyncOps.map((op) => syncOpToOperation(op));
          piggybackedOps.push(...ops);
          // These ops are returned to the caller for processRemoteOps; defer the seq
          // persist so it cannot advance past ops that are not yet applied. (#8304)
          deferSeqPersistToCaller = true;
        }

        // Update last known server seq
        // When hasMorePiggyback is true, use the max piggybacked op's serverSeq
        // so subsequent download will fetch remaining ops
        const serverSeqPlan = planUploadLastServerSeqUpdate({
          currentHighestReceivedSeq: highestReceivedSeq,
          responseLatestSeq: response.latestSeq,
          hasMorePiggyback: response.hasMorePiggyback,
          piggybackServerSeqs: response.newOps?.map((op) => op.serverSeq) ?? [],
        });
        highestReceivedSeq = serverSeqPlan.highestReceivedSeq;
        hasMorePiggyback = hasMorePiggyback || serverSeqPlan.hasMorePiggyback;
        if (serverSeqPlan.reason === 'has-more-with-piggyback') {
          OpLog.normal(
            `OperationLogUploadService: hasMorePiggyback=true, setting lastServerSeq to ${serverSeqPlan.seqToStore} instead of ${response.latestSeq}`,
          );
        } else if (serverSeqPlan.reason === 'has-more-empty') {
          OpLog.warn(
            `OperationLogUploadService: hasMorePiggyback=true but no ops received, keeping lastServerSeq at ${serverSeqPlan.seqToStore}`,
          );
        }
        lastKnownServerSeq = serverSeqPlan.seqToStore;
        if (deferSeqPersistToCaller) {
          // #8304: Hand the value to the caller; it persists after applying the
          // piggybacked ops (mirrors the download path's "persist AFTER ops stored").
          lastServerSeqToPersist = serverSeqPlan.seqToStore;
        } else {
          await syncProvider.setLastServerSeq(serverSeqPlan.seqToStore);
        }

        // Collect rejected operations - DO NOT mark as rejected here!
        // The sync service must process piggybacked ops FIRST to allow proper conflict detection.
        // If we mark rejected before processing piggybacked ops, the local ops won't be in the
        // pending list, conflict detection won't find them, and user's changes are silently lost.
        const rejected = response.results.filter((r) => !r.accepted);
        if (rejected.length > 0) {
          for (const r of rejected) {
            rejectedOps.push({
              opId: r.opId,
              error: r.error,
              errorCode: r.errorCode,
              existingClock: r.existingClock,
            });
          }
          rejectedCount += rejected.length;

          OpLog.normal(
            `OperationLogUploadService: ${rejected.length} ops were rejected by server (will be handled after piggybacked ops)`,
            rejected.map((r) => ({ opId: r.opId, error: r.error })),
          );
        }
      }

      OpLog.normal(
        `OperationLogUploadService: Uploaded ${uploadedCount} ops via API` +
          (rejectedCount > 0 ? `, ${rejectedCount} rejected` : '.'),
      );
    });

    // Note: We no longer show the rejection warning here since rejections
    // may be resolved via conflict dialog. The sync service handles this.

    // Determine if piggybacked ops have only unencrypted data.
    // This is true when we received piggybacked ops AND none of them were encrypted.
    // This indicates another client disabled encryption.
    const piggybackHasOnlyUnencryptedData =
      sawAnyPiggybackOps && !sawEncryptedPiggybackOp;

    return {
      uploadedCount,
      piggybackedOps,
      rejectedCount,
      rejectedOps,
      ...(errorAfterUploadedBatches !== undefined ? { errorAfterUploadedBatches } : {}),
      ...(hasMorePiggyback ? { hasMorePiggyback: true } : {}),
      ...(piggybackHasOnlyUnencryptedData ? { piggybackHasOnlyUnencryptedData } : {}),
      ...(lastServerSeqToPersist !== undefined ? { lastServerSeqToPersist } : {}),
      ...(encryptionRequiredKeyMissing ? { encryptionRequiredKeyMissing: true } : {}),
      ...(blockedByRejectedFullState ? { blockedByRejectedFullState: true } : {}),
      ...(fullStateUploadDeferred ? { fullStateUploadDeferred: true } : {}),
      ...(options?.deferAcknowledgement
        ? {
            selectedPendingOps,
            pendingAcknowledgementSeqs,
            ...(pendingAcknowledgementOriginals.size > 0
              ? { pendingAcknowledgementOriginals }
              : {}),
          }
        : {}),
    };
  }

  private _entryToSyncOp(entry: OperationLogEntry): SyncOperation | null {
    const payload = this._sanitizeRegularOpPayloadForUpload(entry.op);
    if (payload === null) {
      return null;
    }

    return {
      id: entry.op.id,
      clientId: entry.op.clientId,
      actionType: entry.op.actionType,
      opType: entry.op.opType,
      entityType: entry.op.entityType,
      entityId: entry.op.entityId,
      entityIds: entry.op.entityIds,
      payload,
      vectorClock: entry.op.vectorClock,
      timestamp: entry.op.timestamp,
      schemaVersion: entry.op.schemaVersion,
      ...(entry.op.syncImportReason
        ? { syncImportReason: entry.op.syncImportReason }
        : {}),
      ...(entry.op.repairBaseServerSeq !== undefined
        ? { repairBaseServerSeq: entry.op.repairBaseServerSeq }
        : {}),
    };
  }

  private _sanitizeRegularOpPayloadForUpload(op: Operation): unknown | null {
    if (
      op.actionType === ActionType.TASK_SHARED_DELETE_MULTIPLE &&
      isMultiEntityPayload(op.payload)
    ) {
      const actionPayload = { ...op.payload.actionPayload };
      delete actionPayload['tasks'];
      return {
        ...op.payload,
        actionPayload,
      };
    }

    if (
      op.entityType === 'GLOBAL_CONFIG' &&
      isLwwUpdateActionType(op.actionType) &&
      typeof op.payload === 'object' &&
      op.payload !== null
    ) {
      if (isMultiEntityPayload(op.payload)) {
        return {
          ...op.payload,
          actionPayload: stripLocalOnlySyncSettingsFromGlobalConfig(
            op.payload.actionPayload,
          ),
        };
      }
      return stripLocalOnlySyncSettingsFromGlobalConfig(
        op.payload as Record<string, unknown>,
      );
    }

    if (
      op.actionType !== ActionType.GLOBAL_CONFIG_UPDATE_SECTION ||
      typeof op.payload !== 'object' ||
      op.payload === null ||
      !('actionPayload' in op.payload)
    ) {
      return op.payload;
    }

    const multiEntityPayload = op.payload as {
      actionPayload?: Record<string, unknown>;
      entityChanges?: unknown;
    };
    const actionPayload = multiEntityPayload.actionPayload;
    if (
      !actionPayload ||
      actionPayload['sectionKey'] !== 'sync' ||
      typeof actionPayload['sectionCfg'] !== 'object' ||
      actionPayload['sectionCfg'] === null
    ) {
      return op.payload;
    }

    const sectionCfg = stripLocalOnlySyncScheduleSettings(
      actionPayload['sectionCfg'] as Record<string, unknown>,
    );
    if (Object.keys(sectionCfg).length === 0) {
      // GLOBAL_CONFIG_UPDATE_SECTION replays from actionPayload; entityChanges are empty.
      return null;
    }

    return {
      ...multiEntityPayload,
      actionPayload: {
        ...actionPayload,
        sectionCfg,
      },
    };
  }

  /**
   * Uploads a full-state operation (backup import, repair, sync import) via
   * the snapshot endpoint instead of the ops endpoint. This is more efficient
   * for large payloads as the snapshot endpoint is designed for full state uploads.
   *
   * @param syncProvider - The sync provider to upload to
   * @param entry - The operation log entry containing the full state
   * @param encryptKey - Optional encryption key for E2E encryption
   * @param isCleanSlate - If true, server deletes all data before accepting the snapshot
   */
  private async _uploadFullStateOpAsSnapshot(
    syncProvider: OperationSyncCapable,
    entry: OperationLogEntry,
    encryptKey: string | undefined,
    isCleanSlate?: boolean,
  ): Promise<{
    accepted: boolean;
    serverSeq?: number;
    error?: string;
    errorCode?: string;
  }> {
    const op = entry.op;
    OpLog.normal(
      `OperationLogUploadService: Uploading ${op.opType} operation via snapshot endpoint`,
    );

    const repairBaseServerSeq =
      op.opType === OpType.Repair &&
      typeof op.payload === 'object' &&
      op.payload !== null &&
      'repairBaseServerSeq' in op.payload &&
      typeof op.payload.repairBaseServerSeq === 'number'
        ? op.payload.repairBaseServerSeq
        : undefined;

    if (
      op.opType === OpType.Repair &&
      syncProvider.providerMode === 'superSyncOps' &&
      syncProvider.supportsCausalRepairSnapshots?.() !== true
    ) {
      return {
        accepted: false,
        error: 'Server does not advertise causal REPAIR snapshot support',
        errorCode: 'REPAIR_CAUSALITY_UNSUPPORTED',
      };
    }

    // Extract state from payload, handling both wrapped and unwrapped formats.
    // Uses shared utility to ensure consistent handling across the codebase.
    let state: unknown = stripLocalOnlySyncSettingsFromAppData(
      extractFullStateFromPayload(op.payload),
    );

    // Validate the payload structure before uploading to catch bugs early.
    // This throws if the payload is malformed (e.g., missing expected keys).
    assertValidFullStatePayload(
      state,
      'OperationLogUploadService._uploadFullStateOpAsSnapshot',
    );

    const isPayloadEncrypted = !!encryptKey;

    // If encryption is enabled, encrypt the state
    if (encryptKey) {
      OpLog.normal('OperationLogUploadService: Encrypting snapshot payload...');
      state = await this.encryptionService.encryptPayload(state, encryptKey);
    }

    // Map operation type to snapshot reason
    const reason = this._opTypeToSnapshotReason(op.opType as OpType);

    try {
      const response = await syncProvider.uploadSnapshot(
        state,
        op.clientId,
        reason,
        op.vectorClock,
        op.schemaVersion,
        isPayloadEncrypted,
        op.id, // CRITICAL: Pass op.id to prevent ID mismatch bugs
        isCleanSlate,
        op.opType as RestorePointType,
        op.syncImportReason,
        repairBaseServerSeq,
      );
      return response;
    } catch (err) {
      // The server refused this app version, not this op: turning the error into
      // a result would classify the full-state op as rejected. Re-throw, as for
      // a missing encryption key, so it stays pending until the app is updated.
      if (err instanceof ClientUpdateRequiredSPError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : 'Unknown error';
      OpLog.error(`OperationLogUploadService: Snapshot upload failed: ${message}`);
      this.storageQuotaNotice.handle(err);
      // #11344/#11352: a file-based remote is plain storage. It cannot judge a
      // snapshot: the adapter returns its only verdict (REPAIR_STALE) as a
      // result. A thrown error (auth, permission, a network message the
      // retryable patterns miss, a target switch) says nothing about the op.
      // Classifying it as rejected made the snapshot a permanent upload barrier,
      // so re-throw: the op stays pending and the error reaches the user.
      const isRetryable = isRetryableUploadError(err instanceof Error ? err : message);
      if (syncProvider.providerMode === 'fileSnapshotOps' && !isRetryable) {
        throw err;
      }

      // A full account is not a verdict on this op either. As a rejection it
      // let the sync end IN_SYNC with nothing uploaded; re-thrown, as on the
      // regular-op path, the sync reports the error and the op stays pending.
      if (isStorageQuotaError(err)) {
        throw err;
      }

      const errorCode = getSyncErrorCode(err) ?? this._getLegacyErrorCode(message);

      // SuperSync judges a snapshot in the reply body (`accepted: false`), with
      // a structured errorCode on a non-2xx reply, or with a bare HTTP 400
      // (validation, decompression). Any other thrown error (rejected token, a
      // proxy's 404/413/52x, an HTML or malformed body, missing credentials)
      // says nothing about the op, and a rejected full-state op blocks every
      // later upload for good. Re-throw so the op stays pending and the error
      // reaches the user. A 400 stays a rejection: it is deterministic for this
      // op, and a pending op would also block a newer full-state op (Force
      // Upload) queued behind it.
      if (errorCode === undefined && !isRetryable && !/^HTTP 400\b/.test(message)) {
        throw err;
      }

      return { accepted: false, error: message, errorCode };
    }
  }

  /**
   * The newest rejected local full-state op blocks uploads until a newer
   * full-state op (higher local seq) supersedes it.
   */
  private async _getRejectedFullStateBarrier(): Promise<{
    rejectedFullState?: OperationLogEntry;
    latestActiveFullState?: OperationLogEntry;
    isBlocking: boolean;
  }> {
    const rejectedFullState = await this.opLogStore.getLatestRejectedFullStateOpEntry();
    if (!rejectedFullState) {
      return { isBlocking: false };
    }
    const latestActiveFullState = await this.opLogStore.getLatestFullStateOpEntry();
    return {
      rejectedFullState,
      latestActiveFullState,
      isBlocking:
        !latestActiveFullState || latestActiveFullState.seq <= rejectedFullState.seq,
    };
  }

  /**
   * #11352: a file-based remote is plain storage and never rejects a full-state
   * op on its merits (its only verdict, REPAIR_STALE, is rebased, not kept as a
   * rejection). A rejection found here is a misclassified upload error from an
   * older version (#11344), and without a newer full-state op it blocks every
   * later upload for good. Replace it with a REPAIR of the current state, which
   * includes every later local change and every remote op applied since. The
   * adapter writes a REPAIR only on the remote rev this client last downloaded
   * and applied, so a remote that moved on is not overwritten: it answers
   * REPAIR_STALE and the shared rebase path downloads first.
   * A rejected BACKUP_IMPORT or SYNC_IMPORT becomes a REPAIR too: its result is
   * already in the local state, but receivers replay concurrent work on top
   * instead of dropping it, since the import never reached them as one.
   *
   * #11671: SuperSync can reject a snapshot on its merits, but versions before
   * v20.1.0 also marked unrelated upload failures as rejections. It heals the
   * same way, once per device (see super-sync-rejected-full-state-heal.ts), and
   * only on a server that checks a REPAIR's base sequence, so a REPAIR built on
   * a stale cursor is answered REPAIR_STALE instead of overwriting newer data.
   */
  private async _reseedRejectedFullState(
    syncProvider: OperationSyncCapable,
    fenceEpoch: number | undefined,
  ): Promise<void> {
    const { rejectedFullState, isBlocking } = await this._getRejectedFullStateBarrier();
    if (!rejectedFullState || !isBlocking) {
      return;
    }
    const isSuperSync = syncProvider.providerMode === 'superSyncOps';
    if (isSuperSync && syncProvider.supportsCausalRepairSnapshots?.() !== true) {
      OpLog.warn(
        'OperationLogUploadService: Not healing the rejected full-state op; ' +
          'the server has not confirmed causal REPAIR support in this sync.',
      );
      return;
    }
    if (isSuperSync && !mayHealRejectedSuperSyncFullState(rejectedFullState.op.id)) {
      return;
    }
    const lastServerSeq = await syncProvider.getLastServerSeq();
    // On a first connect, ServerMigrationService (run just before) owns this op:
    // it seeds again, or the user declined to overwrite a non-empty remote (#11344).
    if (
      lastServerSeq === 0 &&
      rejectedFullState.op.syncImportReason === 'SERVER_MIGRATION'
    ) {
      return;
    }
    this.providerManager.assertSyncEpochUnchanged(
      fenceEpoch,
      'rejected full-state reseed',
    );
    OpLog.warn(
      `OperationLogUploadService: Rejected ${rejectedFullState.op.opType} ` +
        `${rejectedFullState.op.id} blocks uploads; replacing it with a ` +
        'REPAIR of the current state.',
    );
    await this.injector.get(RepairOperationService).rebaseStaleRepair({
      staleRepairOpId: rejectedFullState.op.id,
      repairSummary:
        getRepairSummary(rejectedFullState.op.payload) ??
        RepairOperationService.createEmptyRepairSummary(),
      clientId: rejectedFullState.op.clientId,
      repairBaseServerSeq: lastServerSeq,
    });
    if (isSuperSync) {
      recordRejectedSuperSyncFullStateHeal(rejectedFullState.op.id);
    }
  }

  private _getLegacyErrorCode(message: string): string | undefined {
    if (message.includes('SYNC_IMPORT_EXISTS')) {
      return 'SYNC_IMPORT_EXISTS';
    }
    return undefined;
  }

  /**
   * Maps an OpType to the snapshot reason expected by the server.
   */
  private _opTypeToSnapshotReason(opType: OpType): 'initial' | 'recovery' | 'migration' {
    switch (opType) {
      case OpType.SyncImport:
        return 'initial';
      case OpType.BackupImport:
        return 'recovery';
      case OpType.Repair:
        return 'recovery';
      default:
        return 'recovery';
    }
  }
}
