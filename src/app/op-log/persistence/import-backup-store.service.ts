import { inject, Injectable } from '@angular/core';
import { ArchiveStoreService } from './archive-store.service';
import {
  clearImportBackupTx,
  ImportBackupCaptureMeta,
  ImportBackupEntry,
  ImportBackupMeta,
  ImportBackupRef,
  listImportBackupsTx,
  loadImportBackupByIdTx,
  loadImportBackupTx,
  pruneImportBackupRingTx,
  saveImportBackupTx,
} from './import-backup-ring.util';

/** The copies on this device, made before all data is replaced (local-recovery-points.md). */
@Injectable({ providedIn: 'root' })
export class ImportBackupStoreService {
  private readonly _store = inject(ArchiveStoreService);

  saveImportBackup(
    state: unknown,
    meta?: ImportBackupCaptureMeta,
  ): Promise<ImportBackupRef> {
    return this._store.backupTx('readwrite', (tx) => saveImportBackupTx(tx, state, meta));
  }
  loadImportBackup(): Promise<ImportBackupEntry | null> {
    return this._store.backupTx('readwrite', loadImportBackupTx);
  }
  loadImportBackupById(id: string): Promise<ImportBackupEntry | null> {
    return this._store.backupTx('readonly', (tx) => loadImportBackupByIdTx(tx, id));
  }
  listImportBackups(): Promise<ImportBackupMeta[]> {
    return this._store.backupTx('readonly', listImportBackupsTx);
  }
  pruneImportBackups(keep: number, protectBackupId?: string): Promise<number> {
    return this._store.backupTx('readwrite', (tx) =>
      pruneImportBackupRingTx(tx, keep, protectBackupId),
    );
  }
  clearImportBackup(expectedBackupId?: string): Promise<void> {
    return this._store.backupTx('readwrite', (tx) =>
      clearImportBackupTx(tx, expectedBackupId),
    );
  }
}
