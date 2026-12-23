import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { STORE_NAMES } from './db-keys.const';

export type ArchiveStoreName =
  | typeof STORE_NAMES.ARCHIVE_YOUNG
  | typeof STORE_NAMES.ARCHIVE_OLD;

/**
 * `written$` emits the name of an archive store after a write to it was committed.
 *
 * The database adapter sends it, below every service that writes an archive
 * (finishing a day, sync, imports, cleanup, migration), so whoever keeps archive
 * data in memory cannot miss a write and no writer has to remember to announce.
 *
 * Emits synchronously, before the writer continues and often while it still holds
 * the TASK_ARCHIVE lock: a listener must not wait for that lock.
 */
@Injectable({ providedIn: 'root' })
export class ArchiveWriteNotifierService {
  readonly written$ = new Subject<ArchiveStoreName>();
}
