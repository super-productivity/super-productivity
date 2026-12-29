import { Provider } from '@angular/core';
import { MetaReducer } from '@ngrx/store';
import { EncryptionPasswordChangeService } from '../imex/sync/encryption-password-change.service';
import { SnapshotUploadService } from '../imex/sync/snapshot-upload.service';
import { OperationLogHydratorService } from '../op-log/persistence/operation-log-hydrator.service';
import { OperationLogSyncService } from '../op-log/sync/operation-log-sync.service';
import { OperationLogCompactionService } from '../op-log/persistence/operation-log-compaction.service';
import { OperationLogStoreService } from '../op-log/persistence/operation-log-store.service';
import { SuperSyncStatusService } from '../op-log/sync/super-sync-status.service';
import {
  FieldSyncCompactionService,
  FieldSyncOpLogStoreService,
  FieldSyncStatusService,
} from './field-sync-op-log-store.service';
import { OperationLogDownloadService } from '../op-log/sync/operation-log-download.service';
import { FileBasedSyncAdapterService } from '../op-log/sync-providers/file-based/file-based-sync-adapter.service';
import { FieldSyncFileAdapterService } from './field-sync-file-adapter.service';
import { FieldSyncDownloadService } from './field-sync-download.service';
import { FieldSyncHydratorService } from './field-sync-hydrator.service';
import { FieldSyncOpLogSyncService } from './field-sync-op-log-sync.service';
import {
  FieldSyncPasswordChangeService,
  FieldSyncSnapshotUploadService,
} from './field-sync-password.services';
import { fieldSyncMetaReducer } from './field-sync-state';

/** Replaces `field-sync.providers.ts` in the trial build. */
export const FIELD_SYNC_PROVIDERS: Provider[] = [
  { provide: OperationLogStoreService, useExisting: FieldSyncOpLogStoreService },
  { provide: OperationLogCompactionService, useExisting: FieldSyncCompactionService },
  { provide: SuperSyncStatusService, useExisting: FieldSyncStatusService },
  { provide: OperationLogHydratorService, useExisting: FieldSyncHydratorService },
  { provide: OperationLogDownloadService, useExisting: FieldSyncDownloadService },
  { provide: OperationLogSyncService, useExisting: FieldSyncOpLogSyncService },
  { provide: FileBasedSyncAdapterService, useExisting: FieldSyncFileAdapterService },
  { provide: SnapshotUploadService, useExisting: FieldSyncSnapshotUploadService },
  {
    provide: EncryptionPasswordChangeService,
    useExisting: FieldSyncPasswordChangeService,
  },
];
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = [fieldSyncMetaReducer];
