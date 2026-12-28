// Operation log primitives — the generic, app-agnostic core of the sync engine.
export {
  OpType,
  isMultiEntityPayload,
  isLwwUpdatePayload,
  extractActionPayload,
  extractEntityFromPayload,
  extractUpdateChanges,
} from './operation.types';
export type {
  VectorClock,
  Operation,
  OperationLogEntry,
  EntityConflict,
  ConflictResult,
  EntityChange,
  MultiEntityPayload,
  LwwUpdateMode,
  LwwUpdatePayload,
} from './operation.types';

// Vector-clock algorithms — single source of truth for client/server parity.
export {
  compareVectorClocks,
  mergeVectorClocks,
  limitVectorClockSize,
  MAX_VECTOR_CLOCK_SIZE,
} from './vector-clock';
export { VectorClockComparison } from './vector-clock';

// Full-state import clean-slate vector-clock decisions.
export { classifyOpAgainstSyncImport } from './sync-import-filter';

// Host-configured sync file prefix helpers.
export { createSyncFilePrefixHelpers } from './sync-file-prefix';
export type {
  SyncFileHeadShape,
  SyncFilePrefixInvalidPrefixDetails,
  SyncFilePrefixParams,
  SyncFilePrefixParamsOutput,
} from './sync-file-prefix';

// Gzip compression helpers.
export {
  compressWithGzip,
  compressWithGzipToString,
  decompressGzipFromString,
} from './compression';

// Encryption primitives — Argon2id KDF + AES-GCM, Web Crypto with @noble fallback.
// See packages/sync-core/src/encryption.ts for the wire-format contract and
// the legacy-KDF warning side-channel.
export {
  encrypt,
  decrypt,
  encryptBatch,
  decryptBatch,
  decryptBatchSettled,
  deriveKeyFromPassword,
  clearSessionKeyCache,
  DecryptFailedError,
  getSessionKeyCacheStats,
  setSessionKeyStore,
  getArgon2Params,
  isCryptoSubtleAvailable,
  setArgon2ParamsForTesting,
  setLegacyKdfWarningHandler,
} from './encryption';
export type {
  DerivedKey,
  DecryptSettledItem,
  SessionKeyStore,
  StoredSessionKeys,
} from './encryption';

// Agent task capture: open captures the SuperSync server sealed to the
// user's key. Wire format in encryption/capture-open.ts.
export {
  captureKeyFingerprint,
  CaptureOpenError,
  generateCaptureKeyPair,
  openCapture,
} from './encryption/capture-open';
export type { CaptureKeyPair, CaptureOpenErrorCode } from './encryption/capture-open';

// Structural ciphertext-transport classifier — used by the SuperSync server's
// encrypted-only ingress gate (E2EE_REQUIRED). Shape check only, never proof.
export {
  isEncryptedPayloadTransportShape,
  MIN_ENCRYPTED_PAYLOAD_TRANSPORT_BYTES,
} from './encryption/transport-shape';

// Generic error helpers.
export { extractErrorMessage } from './error.util';
export { WebCryptoNotAvailableError } from './web-crypto-error';

// Full-state operation classification helper. Hosts supply their own op strings.
export { createFullStateOpTypeHelpers } from './full-state-op-types';
export type { FullStateOpTypeHelpers } from './full-state-op-types';

// LWW (Last-Writer-Wins) update action-type helpers — factory parameterized by
// the host application's entity-type list, so the lib stays domain-agnostic.
export { createLwwUpdateActionTypeHelpers } from './lww-update-action-types';
export type { LwwUpdateActionTypeHelpers } from './lww-update-action-types';

// Apply-operation result and option types.
export type {
  ApplyOperationsResult,
  ApplyOperationsOptions,
  OperationApplyFailure,
} from './apply.types';

// Generic operation replay coordinator.
export { replayOperationBatch } from './replay-coordinator';

// Remote operation application coordinator.
export { applyRemoteOperations } from './remote-apply';
export type {
  ApplyRemoteOperationsOptions,
  RemoteOperationApplyStorePort,
} from './remote-apply';

// Upload planning helpers.
export {
  planRegularOpsAfterFullStateUpload,
  planUploadLastServerSeqUpdate,
} from './upload-planning';

// Download planning helpers.
export {
  planDownloadFullStateUpload,
  planDownloadGapReset,
  planDownloadedDataEncryptionState,
  planSnapshotHydration,
} from './download-planning';

// Port contracts for app-side orchestration adapters.
export type {
  ActionDispatchPort,
  ArchiveSideEffectPort,
  DeferredLocalActionsPort,
  OperationApplyPort,
  ReducerCommitAwareOperationApplyPort,
  RemoteApplyWindowPort,
  SyncActionLike,
} from './ports';

// Conflict-resolution helpers.
export {
  convertLocalDeleteRemoteUpdatesToLww,
  deepEqual,
  isIdenticalConflict,
  partitionLwwResolutions,
  planLwwConflictResolutions,
} from './conflict-resolution';
export type {
  EntityConflictLike,
  LwwConflictResolutionPlan,
  LwwConflictResolutionReason,
  LwwResolvedConflict,
} from './conflict-resolution';

// Entity-frontier and clock-corruption helpers (per-entity vector-clock domain).
export { adjustForClockCorruption, buildEntityFrontier } from './entity-frontier';

// Entity-registry contracts.
export {
  getEntityConfig,
  getPayloadKey,
  isAdapterEntity,
  isSingletonEntity,
  isMapEntity,
  isArrayEntity,
  isVirtualEntity,
  getAllPayloadKeys,
} from './entity-registry.types';
export type {
  EntityStoragePattern,
  BaseEntity,
  EntityDictionary,
  EntityConfig,
  EntityRegistry,
} from './entity-registry.types';

// Privacy-aware logger port.
export { NOOP_SYNC_LOGGER, toSyncLogError } from './sync-logger';
export type { SyncLogError, SyncLogMeta, SyncLogger } from './sync-logger';

// Entity key encoding helpers.
export { toEntityKey } from './entity-key.util';

// Assistants that read and change tasks through the SuperSync server: the locked
// copy, the locked requests, and the lock on both.
export {
  assistantKeyId,
  isSameValue,
  lockForAssistant,
  neutralizeAutoloadMedia,
  neutralizeTitle,
  newAssistantKey,
  newUnpackBudget,
  pickFilled,
  printOfEntry,
  unlockForAssistant,
} from './assistant/assistant-mailbox';
export type {
  AssistantCopy,
  AssistantEntry,
  AssistantLists,
  AssistantRequest,
  AssistantResult,
  AssistantTask,
  UnpackBudget,
} from './assistant/assistant-mailbox';
