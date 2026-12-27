import { EnvironmentProviders, Provider } from '@angular/core';
import { MetaReducer } from '@ngrx/store';
import { BENCH_PROVIDERS } from '../field-sync/bench/bench.providers';
import { FieldSyncDownloadService } from '../field-sync/field-sync-download.service';
import { showsNewsMetaReducer } from '../field-sync/field-sync-state';
import { EncryptionPasswordChangeService } from '../imex/sync/encryption-password-change.service';
import { SnapshotUploadService } from '../imex/sync/snapshot-upload.service';
import { OperationLogCompactionService } from '../op-log/persistence/operation-log-compaction.service';
import { OperationLogStoreService } from '../op-log/persistence/operation-log-store.service';
import { OperationLogDownloadService } from '../op-log/sync/operation-log-download.service';
import { OperationLogSyncService } from '../op-log/sync/operation-log-sync.service';
import {
  SimpleCompactionService,
  SimpleOpLogStoreService,
} from './simple-op-log-store.service';
import { SimpleOpLogSyncService } from './simple-op-log-sync.service';
import {
  SimplePasswordChangeService,
  SimpleSnapshotUploadService,
} from './simple-password.services';

/** Replaces `field-sync.providers.ts` in the trial build of the simpler log, and only there. */
export const FIELD_SYNC_PROVIDERS: (Provider | EnvironmentProviders)[] = [
  { provide: OperationLogStoreService, useExisting: SimpleOpLogStoreService },
  { provide: OperationLogCompactionService, useExisting: SimpleCompactionService },
  { provide: OperationLogDownloadService, useExisting: FieldSyncDownloadService },
  { provide: OperationLogSyncService, useExisting: SimpleOpLogSyncService },
  { provide: SnapshotUploadService, useExisting: SimpleSnapshotUploadService },
  { provide: EncryptionPasswordChangeService, useExisting: SimplePasswordChangeService },
  ...BENCH_PROVIDERS,
];
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = [showsNewsMetaReducer];
