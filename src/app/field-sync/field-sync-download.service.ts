import { Injectable } from '@angular/core';
import {
  OperationLogDownloadService,
  UndecryptableRemoteOps,
} from '../op-log/sync/operation-log-download.service';

/**
 * Only remembers that this device could not read what is on the server, which the dialogs
 * ask before they replace it (#9256). Nothing is downloaded here.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncDownloadService extends OperationLogDownloadService {
  private _unreadable: UndecryptableRemoteOps | null = null;

  noteUnreadable(opCount: number): void {
    this._unreadable = { opCount };
  }
  override getUndecryptableRemoteOps(): UndecryptableRemoteOps | null {
    return this._unreadable;
  }
  override clearUndecryptableRemoteOps(): void {
    this._unreadable = null;
  }
}
