import { Injectable } from '@angular/core';
import { md5 } from 'hash-wasm';
import { RemoteFileNotFoundAPIError } from '../../op-log/core/errors/sync-errors';
import { EncryptAndCompressCfg } from '../../op-log/core/types/sync.types';
import { FileBasedSyncAdapterService } from '../../op-log/sync-providers/file-based/file-based-sync-adapter.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import {
  FileSyncProvider,
  OperationSyncCapable,
} from '../../op-log/sync-providers/provider.interface';
import { Row } from '../core/kernel';
import { FieldSyncFileAdapterService } from '../field-sync-file-adapter.service';
import { FieldFiles, MAIN_FILE } from '../field-sync-files';

/** What both engines can do with a folder that moves, beside their own sync. */
export interface MovingFiles {
  /** The new files, for a device that is not on the new sync itself. */
  openNew(allRows: () => ReadonlyMap<string, Row>): FieldFiles;
  hasNew(): Promise<boolean>;
  /** Changes when anybody writes the old files. They are only read. */
  hashOfOld(): Promise<string>;
}
export const movingFilesOf = (provider: object): MovingFiles | undefined =>
  'openNew' in provider ? (provider as unknown as MovingFiles) : undefined;

/** The main files of today's sync: one for v2, the other for v3. */
const OLD_FILES = ['sync-data.json', 'sync-ops.json'];

const movingFiles = (
  provider: FileSyncProvider<SyncProviderId>,
  { isEncrypt }: EncryptAndCompressCfg,
  key: string | undefined,
): MovingFiles => {
  const read = async (name: string): Promise<string> => {
    try {
      return (await provider.downloadFile(name)).dataStr;
    } catch (e) {
      if (!(e instanceof RemoteFileNotFoundAPIError)) throw e;
      return '';
    }
  };
  return {
    openNew: (allRows) =>
      new FieldFiles({ provider, isEncrypt, key, allRows: async () => allRows() }),
    hasNew: async () => !!(await read(MAIN_FILE)),
    hashOfOld: async () => md5((await Promise.all(OLD_FILES.map(read))).join('\n')),
  };
};

@Injectable({ providedIn: 'root' })
export class MovingFileAdapterService extends FileBasedSyncAdapterService {
  override createAdapter(
    ...args: Parameters<FileBasedSyncAdapterService['createAdapter']>
  ): OperationSyncCapable<'fileSnapshotOps'> {
    return Object.assign(super.createAdapter(...args), movingFiles(...args));
  }
}

@Injectable({ providedIn: 'root' })
export class MovedFileAdapterService extends FieldSyncFileAdapterService {
  override createAdapter(
    ...args: Parameters<FieldSyncFileAdapterService['createAdapter']>
  ): ReturnType<FieldSyncFileAdapterService['createAdapter']> {
    return Object.assign(super.createAdapter(...args), movingFiles(...args));
  }
}
